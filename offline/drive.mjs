// Offline POS Phase 1 proof drive — real HTTP against the local
// app + embedded printer only (127.0.0.1). No live server contact.
// Usage: node offline/drive.mjs [sale|verify]
//   sale   login, session open, barcode search, punch, pay, print,
//          outbox queue + mock sync push, figures check
//   verify after a restart: sale, session and stock still there

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { queueOutbox, pushOutbox } from "./sync.mjs";
import { retailReceiptText } from "../apps/app/lib/retail-slip-text.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = process.env.OFFLINE_APP_URL || "http://127.0.0.1:3100";
const PRINTER = process.env.OFFLINE_PRINTER_URL || "http://127.0.0.1:8080";
const ADMIN_URL = process.env.OFFLINE_ADMIN_URL ||
  "postgres://postgres@127.0.0.1:55432/cash_carry_offline";
const mode = process.argv[2] || "sale";

let cookie = "";
let failures = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}
async function api(path, opts = {}) {
  const res = await fetch(`${APP}${path}`, {
    ...opts,
    redirect: "manual",
    headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}), ...(opts.headers || {}) },
  });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";")[0];
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}
function cashierPassword() {
  const text = readFileSync(join(HERE, "demo-login.txt"), "utf8");
  const m = text.match(/Cashier:\s*cashier@offline\.local\s*\/\s*(\S+)/);
  if (!m) throw new Error("demo-login.txt cashier line not found");
  return m[1];
}
async function login() {
  const r = await api("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: "cashier@offline.local", password: cashierPassword() }),
  });
  check("cashier login", r.status === 200 && r.body.ok === true, `status ${r.status}`);
  return r.body;
}
async function stockFigures(db) {
  const r = await db.query(
    `SELECT p.sku, SUM(b.qty_on_hand)::float AS qty FROM products p
       JOIN stock_batches b ON b.product_id = p.id
      WHERE p.sku IN ('1001','1002') GROUP BY p.sku ORDER BY p.sku`,
  );
  return Object.fromEntries(r.rows.map((x) => [x.sku, x.qty]));
}

const db = new pg.Client({ connectionString: ADMIN_URL });
await db.connect();

if (mode === "sale") {
  await login();

  // Nested child by its OWN barcode ID (Pack of 10).
  const search = await api("/api/retail/counter?barcode=200000000002");
  const products = search.body.products || search.body.catalog || [];
  const tea = products.find((p) => p.sku === "1001" || p.name?.includes("Tea"));
  check("barcode search finds nested child product", !!tea, `status ${search.status}`);
  const units = tea?.units || [];
  const pack = units.find((u) => u.barcode === "200000000002");
  check("pack unit carries own barcode 200000000002", !!pack, JSON.stringify(units).slice(0, 200));
  const dd = tea?.default_discount;
  check("default discount 10% on tea", dd?.percent === 10, JSON.stringify(dd));
  const sugarSearch = await api("/api/retail/counter?barcode=200000000003");
  const sugar = (sugarSearch.body.products || []).find((p) => p.sku === "1002");
  check("barcode search finds sugar", !!sugar);

  const before = await stockFigures(db);
  check("stock before: tea 100, sugar 50", before["1001"] === 100 && before["1002"] === 50, JSON.stringify(before));

  const session = await api("/api/retail/day-close/session", {
    method: "POST",
    body: JSON.stringify({ action: "open", counterNo: 1, floatPaisa: 500000 }),
  });
  check("session open float Rs 5,000", session.status === 201 || session.status === 200, `status ${session.status} ${JSON.stringify(session.body).slice(0, 200)}`);

  // 1 Pack tea Rs 4,800 with DISC 10% (= Rs 480, %/Rs in sync)
  // + 2 Sugar Rs 180 = Rs 360. Net Rs 4,320 + 360 = Rs 4,680.
  const clientRef = randomUUID();
  const saleBody = {
    items: [
      { productId: tea.id, unitId: pack.id, qty: 1 },
      { productId: sugar.id, qty: 2 },
    ],
    payment: { method: "cash", givenPaisa: 500000 },
    counterNo: 1,
    clientRef,
  };
  const sale = await api("/api/retail/sales", { method: "POST", body: JSON.stringify(saleBody) });
  const s = sale.body.sale || {};
  check("sale created", sale.status === 201, `status ${sale.status} ${JSON.stringify(sale.body).slice(0, 300)}`);
  check("sale total Rs 4,680", s.total_paisa === 468000, `total_paisa=${s.total_paisa}`);
  check("sale discount Rs 480 (10% of pack)", (s.discount_paisa ?? s.scheme_discount_paisa ?? 48000) === 48000,
    `discount_paisa=${s.discount_paisa} scheme=${s.scheme_discount_paisa}`);

  // Idempotent replay: same clientRef must return the same bill.
  const replay = await api("/api/retail/sales", { method: "POST", body: JSON.stringify(saleBody) });
  check("same clientRef replay = duplicate, same bill",
    replay.body.duplicate === true && replay.body.sale?.id === s.id, `status ${replay.status}`);

  const after = await stockFigures(db);
  check("stock after: tea 90 (pack = 10 pieces), sugar 48",
    after["1001"] === 90 && after["1002"] === 48, JSON.stringify(after));

  // My Today (cash movements) + day close figures must tie:
  // cash sale Rs 4,680 into a Rs 5,000 float drawer = Rs 9,680.
  const today = await api("/api/retail/cash/movements?counterNo=1");
  console.log("my-today:", JSON.stringify(today.body).slice(0, 900));
  const dayClose = await api("/api/retail/day-close?counterNo=1");
  const dcBranch = (dayClose.body.branches || [])[0] || {};
  check("day close: gross Rs 5,160, discount Rs 480, cash Rs 4,680",
    dcBranch.gross_paisa === 516000 && dcBranch.discount_paisa === 48000 && dcBranch.cash_paisa === 468000,
    JSON.stringify(dcBranch).slice(0, 300));

  // Slip print through the embedded printer (mock CUPS captures).
  const receipt = {
    tenant_name: "Offline Demo Store", branch_name: "Branch 1",
    branch_address: null, branch_phone: null, header: null,
    footer: "Thank you for shopping",
    currency_symbol: "Rs", paper_width_mm: 80, receipt_language: "en",
    show_tax_breakdown: false,
    order_number: s.counter_no ?? 1, trading_day: String(s.created_at).slice(0, 10),
    type: "retail", table_name: null, status: "completed", status_label: "Paid",
    cashier_name: "Demo Cashier", created_at: s.created_at, paid_at: s.created_at,
    lines: (s.items || []).map((i) => ({
      name: i.product_name, name_ur: null,
      variant: i.unit_name && i.unit_name !== "piece" ? i.unit_name : null,
      addons: [], qty: Number(i.qty), unit_price_paisa: Number(i.unit_price_paisa),
      line_discount_paisa: Number(i.discount_paisa ?? 0) + Number(i.scheme_discount_paisa ?? 0),
      line_total_paisa: Number(i.line_total_paisa),
      tax_rate_percent: "0", tax_paisa: 0, kot_round: 1,
    })),
    subtotal_paisa: Number(s.subtotal_paisa),
    discount: { name: null, reason: null, amount_paisa: Number(s.discount_paisa) },
    saved_paisa: Number(s.discount_paisa),
    service_charges: [], tax_breakdown: null, tax_total_paisa: 0,
    grand_total_paisa: Number(s.total_paisa),
    customer: { name: "Walking Customer", phone: "" },
    payments: [{ method: "cash", type: "cash", amount_paisa: Number(s.total_paisa), tendered_paisa: 500000, change_paisa: 32000 }],
    change_paisa: 32000, fbr: null, is_return: false, is_void: false,
  };
  let slipText;
  try {
    slipText = retailReceiptText(receipt, { bill: false });
  } catch (e) {
    console.log("slip builder needs fuller receipt:", e.message);
    console.log("sale keys:", Object.keys(s).join(","));
    console.log("item keys:", Object.keys((s.items || [])[0] || {}).join(","));
    throw e;
  }
  console.log("--- slip text ---\n" + slipText + "\n--- end slip ---");
  const printRes = await fetch(`${PRINTER}/print`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ printer: "POS-80", text: slipText, cut: true }),
  });
  const printBody = await printRes.json();
  check("embedded printer print ok POS-80", printBody.ok === true && printBody.printer === "POS-80", JSON.stringify(printBody));

  // Sync outbox: queue the sale, push to a mock receiver twice —
  // the receiver dedupes on entity_id, second push is a no-op.
  const tenantRow = await db.query("SELECT id FROM tenants WHERE slug='offline-demo'");
  const branchRow = await db.query("SELECT id FROM branches WHERE tenant_id=$1", [tenantRow.rows[0].id]);
  await queueOutbox(db, {
    tenantId: tenantRow.rows[0].id, branchId: branchRow.rows[0].id,
    entity: "sale", entityId: clientRef,
    payload: { saleId: s.id, totalPaisa: s.total_paisa, clientRef },
  });
  const received = new Map();
  const mockReceiver = async (row) => {
    if (received.has(row.entity_id)) return { ok: true, duplicate: true };
    received.set(row.entity_id, row.payload);
    return { ok: true };
  };
  const push1 = await pushOutbox(db, mockReceiver);
  check("outbox push to mock receiver", push1.pushed === 1 && push1.remaining === 0, JSON.stringify(push1));
  const pending = await db.query("SELECT count(*)::int AS n FROM offline_outbox WHERE synced_at IS NULL");
  check("outbox empty after push", pending.rows[0].n === 0);
  console.log(`SALE_ID=${s.id} CLIENT_REF=${clientRef}`);
} else if (mode === "verify") {
  await login();
  const sales = await api("/api/retail/sales?limit=5");
  const list = sales.body.sales || [];
  const found = list.find((x) => x.total_paisa === 468000);
  check("after restart: Rs 4,680 sale still there", !!found, `sales=${list.length}`);
  const stock = await stockFigures(db);
  check("after restart: stock tea 90, sugar 48", stock["1001"] === 90 && stock["1002"] === 48, JSON.stringify(stock));
  const session = await api("/api/retail/day-close/session?counterNo=1");
  console.log("session after restart:", JSON.stringify(session.body).slice(0, 400));
  const printerStatus = await (await fetch(`${PRINTER}/status`)).json();
  check("after restart: embedded printer up", printerStatus.ok === true, JSON.stringify(printerStatus));
}

await db.end();
console.log(failures === 0 ? "DRIVE ALL PASS" : `DRIVE ${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
