// Phase 9 (Accounting + FBR, M13) HTTP tests against STAGING.
//
// Fixture: a dedicated per-run branch of tenant A, FBR in TEST mode
// from the start (so every paid order is invoiced), GST 18%, a fixed
// Rs 17 service charge, recipes on both items (COGS is real), cash /
// card / khata-credit payment methods, rider fee Rs 50.
//
//   O1  zinger+lassi, staff 12%     -> PAID cash 60200 (the 602 case)
//   O2  lassi x2                    -> PAID card
//   O3  zinger, customer C1         -> PAID by khata credit method
//   O3b no customer + credit pay    -> 400 CUSTOMER_REQUIRED, then voided
//   O4  delivery zinger (C2)        -> PAID cash, rider A delivers, settled
//   O5  delivery zinger (C2)        -> PAID cash, rider B delivers, UNSETTLED
//
// Then: day posting == canonical figures (asserted against the API's
// own responses, the journal, Daily Sales and — in phase9-sql.sql —
// raw SQL), repost 409, PIN reversal + repost; expenses journal on
// write and correct by reversal; P&L identities (gross == Daily
// gross, net == journal arithmetic); khata balances; month-close
// blockers (open session, unposted day, unsettled rider, open stock
// count) cleared one by one; close; PERIOD_CLOSED refusals; FBR live
// mode without credentials (sale completes, status 'failed', retry in
// test mode succeeds, same number); an offline-synced sale invoiced at
// sync; FBR register tax == Tax Collected; tenant B isolation + B's
// own FBR sequence starting at 1.
//
// Usage: node phase9-http.mjs <path-to-combined-test-users.txt>
// Env:   APP_BASE (default http://app_staging:3000)

import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

const APP_BASE = process.env.APP_BASE || "http://app_staging:3000";
const file = process.argv[2];
if (!file) {
  console.error("usage: node phase9-http.mjs <combined-test-users.txt>");
  process.exit(2);
}
const cfg = {};
for (const line of readFileSync(file, "utf8").split("\n")) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) cfg[m[1]] = m[2];
}
const BRANCH_ID = cfg.P9_BRANCH_ID;
const PW = (name) => cfg[name + "_PASS" + "WORD"];
const A = { email: cfg.A_EMAIL, password: PW("A"), pin: cfg.A_PIN };
const B = { email: cfg.B_EMAIL, password: PW("B") };
const RIDER_A = { email: cfg.P9_RIDERA_EMAIL, password: PW("P9_RIDERA"), id: cfg.P9_RIDERA_ID };
const RIDER_B = { email: cfg.P9_RIDERB_EMAIL, password: PW("P9_RIDERB"), id: cfg.P9_RIDERB_ID };
if (!BRANCH_ID || !RIDER_A.id || !RIDER_B.id) {
  console.log("FAIL  0. combined users file is missing P9 fixture ids");
  process.exit(1);
}

const TS = Date.now().toString(36);
let failures = 0;
function report(ok, label, evidence) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label} — ${evidence}`);
  if (!ok) failures++;
}
function cookieFrom(res) {
  const set = res.headers.get("set-cookie") || "";
  const m = set.match(/asantech_session=([^;]+)/);
  return m ? `asantech_session=${m[1]}` : null;
}
async function login(email, password) {
  const res = await fetch(`${APP_BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  return cookieFrom(res);
}
async function call(cookie, method, path, body) {
  const res = await fetch(`${APP_BASE}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}
function tradingDay(offsetDays = 0) {
  const shifted = new Date(Date.now() - 4 * 3600 * 1000 + offsetDays * 86400 * 1000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(shifted);
}
const TODAY = tradingDay(0);
const MONTH = TODAY.slice(0, 7);

const cookieA = await login(A.email, A.password);
const cookieB = await login(B.email, B.password);
const cookieRA = await login(RIDER_A.email, RIDER_A.password);
const cookieRB = await login(RIDER_B.email, RIDER_B.password);
if (!cookieA || !cookieB || !cookieRA || !cookieRB) {
  console.log("FAIL  0. could not log in staging users (A / B / riders)");
  process.exit(1);
}

// ---- setup ---------------------------------------------------------------------
await call(cookieA, "PUT", "/api/settings/general", {
  roundingRule: "nearest_rupee", deliveryFeePaisa: 15000, riderFeePaisa: 5000,
});
{
  const existing = await call(cookieA, "GET", "/api/settings/service-charges");
  for (const c of existing.data?.serviceCharges ?? []) {
    await call(cookieA, "DELETE", `/api/settings/service-charges/${c.id}`);
  }
}
const gst = await call(cookieA, "POST", "/api/settings/tax-profiles", {
  name: `P9 GST ${TS}`, ratePercent: 18, isDefault: true,
});
const gstId = gst.data?.taxProfile?.id;
const cat = await call(cookieA, "POST", "/api/menu/categories", { name: `P9 Food ${TS}` });
const catId = cat.data?.category?.id;
const zinger = await call(cookieA, "POST", "/api/menu/items", {
  name: `P9 Zinger ${TS}`, price: "380", categoryId: catId, taxProfileId: gstId,
});
const lassi = await call(cookieA, "POST", "/api/menu/items", {
  name: `P9 Lassi ${TS}`, price: "180", categoryId: catId, taxProfileId: gstId,
});
const zingerId = zinger.data?.item?.id;
const lassiId = lassi.data?.item?.id;
await call(cookieA, "POST", "/api/settings/service-charges", {
  name: `P9 Service ${TS}`, type: "fixed", valuePaisa: 1700, appliesTo: "all",
});
const cash = await call(cookieA, "POST", "/api/settings/payment-methods", { name: `P9 Cash ${TS}`, type: "cash" });
const card = await call(cookieA, "POST", "/api/settings/payment-methods", { name: `P9 Card ${TS}`, type: "card" });
const credit = await call(cookieA, "POST", "/api/settings/payment-methods", {
  name: `P9 Khata ${TS}`, type: "other", isCredit: true,
});
const cashId = cash.data?.paymentMethod?.id;
const cardId = card.data?.paymentMethod?.id;
const creditId = credit.data?.paymentMethod?.id;
const reason = await call(cookieA, "POST", "/api/menu/discount-reasons", { name: `P9 Reason ${TS}` });
const reasonId = reason.data?.reason?.id;
const staffRule = await call(cookieA, "POST", "/api/menu/discount-rules", {
  name: `P9 Staff Meal ${TS}`, type: "percent", valuePercent: 12, requiresApproval: false, reasonId,
});
const staffRuleId = staffRule.data?.rule?.id;

// Ingredients + recipes so COGS is a real number:
//   Zinger = 1 bun (Rs 10) + 150g chicken (2p/g)  -> 1300 paisa
//   Lassi  = 200ml milk (1p/ml)                   ->  200 paisa
async function addIngredient(name, unit, costPerUnitPaisa) {
  const r = await call(cookieA, "POST", "/api/inventory/ingredients", {
    name: `P9 ${name} ${TS}`, unit, costPerUnitPaisa, reorderLevel: 0,
  });
  return r.data?.ingredient;
}
const bun = await addIngredient("Bun", "pcs", 1000);
const chicken = await addIngredient("Chicken", "kg", 2);
const milk = await addIngredient("Milk", "l", 1);
async function purchase(ingredientId, qtyDelta) {
  return call(cookieA, "POST", "/api/inventory/movements", {
    branchId: BRANCH_ID, ingredientId, kind: "purchase", qtyDelta, note: "P9 opening stock",
  });
}
await purchase(bun.id, 50);
await purchase(chicken.id, 20000);
await purchase(milk.id, 20000);
await call(cookieA, "PUT", "/api/inventory/recipes", {
  itemId: zingerId, variantId: null,
  lines: [{ ingredientId: bun.id, qtyPerUnit: 1 }, { ingredientId: chicken.id, qtyPerUnit: 150 }],
});
await call(cookieA, "PUT", "/api/inventory/recipes", {
  itemId: lassiId, variantId: null,
  lines: [{ ingredientId: milk.id, qtyPerUnit: 200 }],
});

// Customers (unique phones per run — khata balances must start at 0).
const phoneC1 = `0300${String(Date.now()).slice(-7)}1`;
const phoneC2 = `0300${String(Date.now()).slice(-7)}2`;
const c1 = await call(cookieA, "POST", "/api/customers", { name: `P9 Khata Customer ${TS}`, phone: phoneC1 });
const c2 = await call(cookieA, "POST", "/api/customers", {
  name: `P9 Delivery Customer ${TS}`, phone: phoneC2, address: `P9 Street ${TS}, Test Town`,
});
const C1_ID = c1.data?.customer?.id;
const C2_ID = c2.data?.customer?.id;

// FBR: enabling without a POS ID must be refused (Guarantee #11)…
const fbrNoPos = await call(cookieA, "PUT", "/api/settings/fbr", {
  branchId: BRANCH_ID, enabled: true, mode: "test", posId: null, ntn: "1234567-8",
});
report(fbrNoPos.status === 400 && fbrNoPos.data?.code === "POS_ID_REQUIRED",
  "1. FBR enable without POS ID refused (POS_ID_REQUIRED) — no hollow 'enabled'",
  `status=${fbrNoPos.status} code=${fbrNoPos.data?.code}`);
// …then enabled properly, TEST mode, dummy NTN.
const fbrOn = await call(cookieA, "PUT", "/api/settings/fbr", {
  branchId: BRANCH_ID, enabled: true, mode: "test", posId: "P9POS", ntn: "1234567-8", strn: "01-2345678-001-90",
});
const chart = await call(cookieA, "GET", "/api/accounting/accounts");
const codes = (chart.data?.accounts ?? []).map((a) => a.code);
const setupOk = Boolean(gstId && catId && zingerId && lassiId && cashId && cardId && creditId &&
  staffRuleId && bun?.id && C1_ID && C2_ID) &&
  fbrOn.status === 200 && fbrOn.data?.fbr?.enabled === true && fbrOn.data?.fbr?.mode === "test" &&
  ["1000", "1010", "1100", "1200", "2000", "4000", "4030", "5100", "5200"].every((c) => codes.includes(c));
report(setupOk, "2. setup: GST/items/recipes/methods (cash, card, khata-credit), FBR test mode on, chart seeded",
  `fbr=${fbrOn.status} chartCodes=${codes.length} creditFlag=${credit.data?.paymentMethod?.is_credit}`);
if (!setupOk) process.exit(1);

// Unauthenticated -> 401 on the new surface.
{
  const paths = [
    "/api/accounting/accounts", "/api/accounting/journal", "/api/accounting/pl?month=" + MONTH,
    "/api/accounting/expenses", "/api/accounting/periods",
    `/api/settings/fbr?branchId=${BRANCH_ID}`, "/api/reports/fbr-sales",
    `/api/customers/${C1_ID}/khata`,
  ];
  const statuses = [];
  for (const p of paths) statuses.push((await call(null, "GET", p)).status);
  report(statuses.every((s) => s === 401), "3. unauthenticated Phase 9 endpoints are all 401", statuses.join(","));
}

// ---- the fixture sales -----------------------------------------------------------
const s1 = await call(cookieA, "POST", "/api/till/sessions", { branchId: BRANCH_ID, openingFloatPaisa: 50000 });
const S1 = s1.data?.session?.id;
report(s1.status === 201 && Boolean(S1), "4. session opened in the fixture branch", `status=${s1.status}`);
if (!S1) process.exit(1);

async function makeOrder(body) {
  return call(cookieA, "POST", "/api/till/orders", {
    branchId: BRANCH_ID, tillSessionId: S1, type: "takeaway", ...body,
  });
}
async function pay(orderId, payments) {
  return call(cookieA, "POST", `/api/till/orders/${orderId}/pay`, { payments });
}
const payWith = (methodId) => (orderId, amount) =>
  pay(orderId, [{ paymentMethodId: methodId, amountPaisa: amount, tenderedPaisa: amount }]);
const cashPay = payWith(cashId);
const cardPay = payWith(cardId);
const creditPay = payWith(creditId);

// The expectation ledger, accumulated from the API's own responses.
const L = {
  orders: 0, subtotal: 0, discount: 0, service: 0, delivery: 0, tax: 0, gross: 0,
  cash: 0, card: 0, credit: 0, cogs: 0,
};
function book(order, bucket, cogs) {
  L.orders += 1;
  L.subtotal += order.subtotal_paisa;
  L.discount += order.discount_total_paisa;
  L.service += order.service_total_paisa;
  L.delivery += order.delivery_fee_paisa ?? 0;
  L.tax += order.tax_total_paisa;
  L.gross += order.grand_total_paisa;
  L[bucket] += order.grand_total_paisa;
  L.cogs += cogs;
}

// O1 — the Rs 602 acceptance sale, cash. First FBR invoice of the branch.
let O1_ID;
{
  const r = await makeOrder({
    lines: [{ itemId: zingerId, qty: 1 }, { itemId: lassiId, qty: 1 }],
    discountRuleId: staffRuleId, expectedTotalPaisa: 60200,
  });
  O1_ID = r.data?.order?.id;
  const p = await pay(O1_ID, [{ paymentMethodId: cashId, amountPaisa: 60200, tenderedPaisa: 100000 }]);
  const o = p.data?.order;
  book(r.data.order, "cash", 1500);
  report(p.status === 200 && o?.status === "paid" &&
    o?.fbr_invoice_no === "P9POS-000001" && o?.fbr_status === "test",
    "5. O1 paid 60200 cash; FBR invoice P9POS-000001 in TEST mode on the order",
    `pay=${p.status} invoice=${o?.fbr_invoice_no} fbr=${o?.fbr_status}`);
  const receipt = await call(cookieA, "GET", `/api/till/orders/${O1_ID}/receipt`);
  const rc = receipt.data?.receipt;
  let payloadOk = false;
  try {
    const payload = JSON.parse(rc?.fbr?.payload ?? "{}");
    payloadOk = payload.invoice_no === "P9POS-000001" && payload.total_paisa === 60200 &&
      payload.tax_paisa === 9200 && payload.pos_id === "P9POS" && payload.ntn === "1234567-8";
  } catch { payloadOk = false; }
  report(rc?.fbr?.invoice_no === "P9POS-000001" && typeof rc?.fbr?.qr_svg === "string" &&
    rc.fbr.qr_svg.includes("<svg") && payloadOk,
    "6. receipt carries the FBR number + a rendered QR (SVG) whose payload holds number/total/tax/NTN",
    `invoice=${rc?.fbr?.invoice_no} svg=${String(rc?.fbr?.qr_svg ?? "").slice(0, 30)} payloadOk=${payloadOk}`);
}

// O2 — lassi x2, card. Second invoice, consecutive.
let O2_ID;
{
  const r = await makeOrder({ lines: [{ itemId: lassiId, qty: 2 }] });
  O2_ID = r.data?.order?.id;
  const grand = r.data?.order?.grand_total_paisa;
  const p = await cardPay(O2_ID, grand);
  book(r.data.order, "card", 400);
  report(p.status === 200 && p.data?.order?.fbr_invoice_no === "P9POS-000002",
    "7. O2 paid by card; FBR sequence is consecutive (…000002)",
    `invoice=${p.data?.order?.fbr_invoice_no} grand=${grand}`);
}

// O3b — credit payment with NO customer: refused before anything books.
{
  const r = await makeOrder({ lines: [{ itemId: lassiId, qty: 1 }] });
  const oid = r.data?.order?.id;
  const grand = r.data?.order?.grand_total_paisa;
  const p = await creditPay(oid, grand);
  report(p.status === 400 && p.data?.code === "CUSTOMER_REQUIRED",
    "8. khata-credit payment without a customer -> 400 CUSTOMER_REQUIRED",
    `status=${p.status} code=${p.data?.code}`);
  const v = await call(cookieA, "POST", `/api/till/orders/${oid}/void`, {
    kind: "void", reasonId, approvalPin: A.pin,
  });
  report(v.status === 200, "9. the refused order is voided (reason + PIN)", `status=${v.status}`);
}

// O3 — zinger for C1, paid on khata: the due lands on C1's ledger.
let O3_GRAND = 0;
{
  const r = await makeOrder({ lines: [{ itemId: zingerId, qty: 1 }], customerId: C1_ID });
  const oid = r.data?.order?.id;
  O3_GRAND = r.data?.order?.grand_total_paisa;
  const p = await creditPay(oid, O3_GRAND);
  book(r.data.order, "credit", 1300);
  const khata = await call(cookieA, "GET", `/api/customers/${C1_ID}/khata`);
  const due = (khata.data?.entries ?? []).find((e) => e.order_id === oid);
  report(p.status === 200 && khata.data?.balance_paisa === O3_GRAND &&
    due?.kind === "due" && due?.amount_paisa === O3_GRAND && due?.order_number === r.data?.order?.order_number,
    "10. O3 paid on khata -> due entry == paid amount, linked to the order; C1 balance == grand total",
    `balance=${khata.data?.balance_paisa} expected=${O3_GRAND}`);
}

// O4 + O5 — deliveries: rider A settles, rider B does not.
async function deliveryOrder(riderCookie, riderId) {
  const r = await makeOrder({
    type: "delivery", customerId: C2_ID, lines: [{ itemId: zingerId, qty: 1 }],
  });
  const o = r.data?.order;
  const p = await cashPay(o.id, o.grand_total_paisa);
  book(o, "cash", 1300);
  const assign = await call(cookieA, "POST", `/api/delivery/orders/${o.id}/assign`, { riderUserId: riderId });
  const assignmentId = assign.data?.order?.delivery_assignment?.id;
  const pickup = await call(riderCookie, "POST", `/api/rider/assignments/${assignmentId}/transition`, { action: "picked_up" });
  const delivered = await call(riderCookie, "POST", `/api/rider/assignments/${assignmentId}/transition`, { action: "delivered" });
  return { order: o, payStatus: p.status, assignmentId, deliveredStatus: delivered.status, pickupStatus: pickup.status };
}
const dA = await deliveryOrder(cookieRA, RIDER_A.id);
report(dA.payStatus === 200 && dA.deliveredStatus === 200,
  "11. O4 delivery paid cash, rider A picked up + delivered", `pay=${dA.payStatus} delivered=${dA.deliveredStatus}`);
const settleA = await call(cookieA, "POST", "/api/delivery/settlements", {
  branchId: BRANCH_ID, riderUserId: RIDER_A.id, supervisorPin: A.pin,
});
report(settleA.status === 201 && settleA.data?.settlement?.fees_earned_paisa === 5000,
  "12. rider A's day settled — fees Rs 50 (5000 paisa) on the snapshot",
  `status=${settleA.status} fees=${settleA.data?.settlement?.fees_earned_paisa}`);
const dB = await deliveryOrder(cookieRB, RIDER_B.id);
report(dB.payStatus === 200 && dB.deliveredStatus === 200,
  "13. O5 delivery paid cash, rider B delivered — deliberately left UNSETTLED (month-close blocker)",
  `pay=${dB.payStatus} delivered=${dB.deliveredStatus}`);

console.log(`RESULT LEDGER=${JSON.stringify(L)}`);
console.log(`RESULT O1_ID=${O1_ID}`);
console.log(`RESULT C1_ID=${C1_ID}`);
console.log(`RESULT TODAY=${TODAY}`);
console.log(`RESULT MONTH=${MONTH}`);
console.log(`RESULT O3_GRAND=${O3_GRAND}`);

// ---- day posting -------------------------------------------------------------------
const post1 = await call(cookieA, "GET", `/api/accounting/post-day?branchId=${BRANCH_ID}&tradingDay=${TODAY}`);
{
  const f = post1.data?.figures;
  const match = f && f.orders === L.orders && f.subtotal_paisa === L.subtotal &&
    f.discount_paisa === L.discount && f.service_paisa === L.service &&
    f.delivery_paisa === L.delivery && f.tax_paisa === L.tax && f.gross_paisa === L.gross &&
    f.cash_paisa === L.cash && f.card_paisa === L.card && f.credit_paisa === L.credit &&
    f.cogs_paisa === L.cogs && f.rider_fees_paisa === 5000 && post1.data?.posted === false;
  report(Boolean(match), "14. day figures (pre-posting) == the fixture ledger exactly, incl. COGS and rider A's fees",
    JSON.stringify(f));
}
const posted = await call(cookieA, "POST", "/api/accounting/post-day", { branchId: BRANCH_ID, tradingDay: TODAY });
const ENTRY1 = posted.data?.entry?.id;
report(posted.status === 201 && Boolean(ENTRY1) && posted.data?.entry?.source === "sale_day",
  "15. day posted — one sale_day journal entry", `status=${posted.status} entry=${ENTRY1}`);
const repost = await call(cookieA, "POST", "/api/accounting/post-day", { branchId: BRANCH_ID, tradingDay: TODAY });
report(repost.status === 409 && repost.data?.code === "ALREADY_POSTED",
  "16. repost -> 409 ALREADY_POSTED", `status=${repost.status} code=${repost.data?.code}`);

{
  const journal = await call(cookieA, "GET", `/api/accounting/journal?branchId=${BRANCH_ID}&source=sale_day`);
  const entry = (journal.data?.entries ?? []).find((e) => e.id === ENTRY1);
  const line = (code, side) => entry?.lines?.find((l) => l.account_code === code)?.[side] ?? 0;
  const ok = entry &&
    line("1000", "debit_paisa") === L.cash && line("1010", "debit_paisa") === L.card &&
    line("1100", "debit_paisa") === L.credit && line("4030", "debit_paisa") === L.discount &&
    line("5100", "debit_paisa") === L.cogs && line("5200", "debit_paisa") === 5000 &&
    line("4000", "credit_paisa") === L.subtotal && line("2000", "credit_paisa") === L.tax &&
    line("4010", "credit_paisa") === L.delivery && line("4020", "credit_paisa") === L.service &&
    line("1200", "credit_paisa") === L.cogs && line("2030", "credit_paisa") === 5000;
  report(Boolean(ok), "17. the posting's journal lines carry every bucket (cash/card/khata/discount/COGS/fees x sales/service/delivery/tax/inventory/payable)",
    entry ? entry.lines.map((l) => `${l.account_code}:${l.debit_paisa}/${l.credit_paisa}`).join(" ") : "entry missing");
}

// P&L vs Daily Sales — the identity.
const daily = await call(cookieA, "GET", `/api/reports/daily-sales?branchId=${BRANCH_ID}&from=${TODAY}&to=${TODAY}`);
const dailyGross = daily.data?.days?.[0]?.totals?.gross_paisa;
const pl1 = await call(cookieA, "GET", `/api/accounting/pl?month=${MONTH}&branchId=${BRANCH_ID}`);
{
  const pl = pl1.data?.pl;
  const expectedNet = L.subtotal + L.service + L.delivery - L.discount - L.cogs - 5000;
  report(pl?.gross_sales_paisa === dailyGross && dailyGross === L.gross &&
    pl?.net_sales_paisa === L.subtotal + L.service + L.delivery - L.discount &&
    pl?.tax_collected_paisa === L.tax && pl?.cogs_paisa === L.cogs &&
    pl?.rider_fees_paisa === 5000 && pl?.net_profit_paisa === expectedNet,
    "18. P&L: gross == Daily Sales gross == ledger; net == net sales − COGS − rider fees",
    `plGross=${pl?.gross_sales_paisa} dailyGross=${dailyGross} net=${pl?.net_profit_paisa} expectedNet=${expectedNet}`);
}

// Reversal: wrong PIN 401, right PIN mirrors, repost works.
const revWrong = await call(cookieA, "POST", `/api/accounting/journal/${ENTRY1}/reverse`, { pin: "0000" });
report(revWrong.status === 401, "19. reverse posting with wrong PIN -> 401", `status=${revWrong.status}`);
const rev = await call(cookieA, "POST", `/api/accounting/journal/${ENTRY1}/reverse`, { pin: A.pin });
report(rev.status === 200 && rev.data?.reversal?.source === "reversal" && rev.data?.reversal?.reverses_entry_id === ENTRY1,
  "20. reversal written (mirror entry, original untouched)", `status=${rev.status}`);
const postState = await call(cookieA, "GET", `/api/accounting/post-day?branchId=${BRANCH_ID}&tradingDay=${TODAY}`);
report(postState.data?.posted === false, "21. after reversal the day reads unposted again", `posted=${postState.data?.posted}`);
const posted2 = await call(cookieA, "POST", "/api/accounting/post-day", { branchId: BRANCH_ID, tradingDay: TODAY });
const ENTRY2 = posted2.data?.entry?.id;
report(posted2.status === 201 && Boolean(ENTRY2) && ENTRY2 !== ENTRY1,
  "22. repost after reversal succeeds (a NEW entry; history keeps both)", `status=${posted2.status}`);
console.log(`RESULT ENTRY2_ID=${ENTRY2}`);

// ---- expenses ----------------------------------------------------------------------
const cats = await call(cookieA, "GET", "/api/accounting/categories");
const rentCat = (cats.data?.categories ?? []).find((c) => c.name === "Rent");
const suppliesCat = (cats.data?.categories ?? []).find((c) => c.name === "Supplies");
report(Boolean(rentCat) && rentCat?.account_code === "5010",
  "23. expense categories seeded, mapped to expense accounts (Rent -> 5010)",
  `rent=${rentCat?.id} code=${rentCat?.account_code}`);

const exp1 = await call(cookieA, "POST", "/api/accounting/expenses", {
  branchId: BRANCH_ID, categoryId: rentCat.id, amountPaisa: 250000, expenseDate: TODAY, note: "P9 shop rent",
});
const EXP1_ID = exp1.data?.expense?.id;
report(exp1.status === 201 && Boolean(EXP1_ID), "24. expense posted (Rs 2,500 rent)", `status=${exp1.status}`);
{
  const j = await call(cookieA, "GET", `/api/accounting/journal?branchId=${BRANCH_ID}&source=expense`);
  const entry = (j.data?.entries ?? []).find((e) => e.source_ref === EXP1_ID);
  const dr = entry?.lines?.find((l) => l.account_code === "5010");
  const cr = entry?.lines?.find((l) => l.account_code === "1000");
  report(dr?.debit_paisa === 250000 && cr?.credit_paisa === 250000,
    "25. the expense journaled immediately: Dr 5010 Rent 250000 / Cr 1000 Cash 250000",
    `dr=${dr?.debit_paisa} cr=${cr?.credit_paisa}`);
}
const exp1Edit = await call(cookieA, "PUT", `/api/accounting/expenses/${EXP1_ID}`, { amountPaisa: 300000 });
report(exp1Edit.status === 200 && exp1Edit.data?.expense?.amount_paisa === 300000,
  "26. expense amount edited -> 300000 (old entry reversed + new posted behind the scenes)",
  `status=${exp1Edit.status}`);
{
  const j = await call(cookieA, "GET", `/api/accounting/journal?branchId=${BRANCH_ID}`);
  const mine = (j.data?.entries ?? []).filter((e) => e.source_ref === EXP1_ID);
  const active = mine.filter((e) => !e.is_reversed && e.source !== "reversal");
  const activeDr = active[0]?.lines?.find((l) => l.account_code === "5010");
  report(mine.length === 3 && active.length === 1 && activeDr?.debit_paisa === 300000,
    "27. journal shows original(reversed) + reversal + new entry; the ACTIVE expense entry is 300000",
    `entries=${mine.length} active=${active.length} activeDr=${activeDr?.debit_paisa}`);
}
const exp2 = await call(cookieA, "POST", "/api/accounting/expenses", {
  branchId: BRANCH_ID, categoryId: suppliesCat.id, amountPaisa: 40000, expenseDate: TODAY, note: "P9 supplies",
});
const EXP2_ID = exp2.data?.expense?.id;
const exp2Del = await call(cookieA, "DELETE", `/api/accounting/expenses/${EXP2_ID}`);
report(exp2Del.status === 200, "28. second expense created then deleted (void)", `delete=${exp2Del.status}`);
{
  const pl = (await call(cookieA, "GET", `/api/accounting/pl?month=${MONTH}&branchId=${BRANCH_ID}`)).data?.pl;
  const netExpected = L.subtotal + L.service + L.delivery - L.discount - L.cogs - 5000 - 300000;
  report(pl?.expenses_total_paisa === 300000 &&
    (pl?.expenses ?? []).find((c) => c.code === "5010")?.amount_paisa === 300000 &&
    pl?.net_profit_paisa === netExpected,
    "29. P&L after expenses: total == 300000 (voided one contributes 0), net profit exact",
    `expenses=${pl?.expenses_total_paisa} net=${pl?.net_profit_paisa} expected=${netExpected}`);
}

// ---- khata manual entries ------------------------------------------------------------
{
  const before = (await call(cookieA, "GET", `/api/customers/${C1_ID}/khata`)).data;
  const due = await call(cookieA, "POST", `/api/customers/${C1_ID}/khata`, {
    kind: "due", amountPaisa: 50000, note: "P9 manual due",
  });
  const afterDue = (await call(cookieA, "GET", `/api/customers/${C1_ID}/khata`)).data;
  const wasooli = await call(cookieA, "POST", `/api/customers/${C1_ID}/khata`, {
    kind: "payment", amountPaisa: 20000, note: "P9 wasooli",
  });
  const after = (await call(cookieA, "GET", `/api/customers/${C1_ID}/khata`)).data;
  const sumDue = (after?.entries ?? []).filter((e) => e.kind === "due").reduce((s, e) => s + e.amount_paisa, 0);
  const sumPay = (after?.entries ?? []).filter((e) => e.kind === "payment").reduce((s, e) => s + e.amount_paisa, 0);
  const last = after?.entries?.[after.entries.length - 1];
  report(before?.balance_paisa === O3_GRAND && due.status === 201 &&
    afterDue?.balance_paisa === O3_GRAND + 50000 && wasooli.status === 201 &&
    after?.balance_paisa === O3_GRAND + 30000 &&
    sumDue - sumPay === after?.balance_paisa && last?.running_balance_paisa === after?.balance_paisa,
    "30. khata: order due + manual due 50000 − wasooli 20000 == balance; statement Σ == balance; running balances consistent",
    `before=${before?.balance_paisa} after=${after?.balance_paisa} sumDue=${sumDue} sumPay=${sumPay}`);
  const list = await call(cookieA, "GET", `/api/customers?q=${phoneC1}`);
  const row = (list.data?.customers ?? [])[0];
  report(row?.khata_balance_paisa === O3_GRAND + 30000,
    "31. the Customers list shows the same khata balance",
    `listBalance=${row?.khata_balance_paisa}`);
}
console.log(`RESULT C1_BALANCE=${O3_GRAND + 30000}`);

// ---- month close ---------------------------------------------------------------------
// Open a stock count on the fixture branch (the third blocker kind).
const count = await call(cookieA, "POST", "/api/inventory/counts", { branchId: BRANCH_ID });
const COUNT_ID = count.data?.count?.id;
report(count.status === 201 && Boolean(COUNT_ID), "32. stock count opened on the fixture branch (blocker fixture)",
  `status=${count.status}`);

async function blockers() {
  const r = await call(cookieA, "GET", `/api/accounting/periods/blockers?month=${MONTH}&branchId=${BRANCH_ID}`);
  return (r.data?.blockers ?? []).map((b) => b.kind);
}
{
  const kinds = await blockers();
  const ok = kinds.includes("open_session") && kinds.includes("unsettled_rider_day") &&
    kinds.includes("open_stock_count") && !kinds.includes("unposted_day");
  report(ok, "33. blockers before clearing: open session + unsettled rider day + open stock count; the posted day is NOT a blocker",
    kinds.join(","));
  const attempt = await call(cookieA, "POST", "/api/accounting/periods/close", {
    month: MONTH, branchId: BRANCH_ID, pin: A.pin,
  });
  report(attempt.status === 409 && attempt.data?.code === "CLOSE_BLOCKED" &&
    (attempt.data?.blockers ?? []).length >= 3,
    "34. close with blockers -> 409 CLOSE_BLOCKED listing them", `status=${attempt.status} n=${(attempt.data?.blockers ?? []).length}`);
}
// The unposted-day blocker: reverse the posting, watch it appear, repost.
{
  const rv = await call(cookieA, "POST", `/api/accounting/journal/${ENTRY2}/reverse`, { pin: A.pin });
  const kinds = await blockers();
  const ok = rv.status === 200 && kinds.includes("unposted_day");
  report(ok, "35. reverse the day posting -> 'unposted_day' blocker appears", kinds.join(","));
}
const posted3 = await call(cookieA, "POST", "/api/accounting/post-day", { branchId: BRANCH_ID, tradingDay: TODAY });
let ACTIVE_ENTRY = posted3.data?.entry?.id;
report(posted3.status === 201 && Boolean(ACTIVE_ENTRY), "36. reposted for the blocker test", `status=${posted3.status}`);

// Clear the remaining blockers: settle rider B, then REVERSE + REPOST so
// the day's posting carries BOTH riders' fees (the posting is the record
// of the day; settling after posting is corrected by reversal, never edit).
{
  const settleB = await call(cookieA, "POST", "/api/delivery/settlements", {
    branchId: BRANCH_ID, riderUserId: RIDER_B.id, supervisorPin: A.pin,
  });
  const rv = await call(cookieA, "POST", `/api/accounting/journal/${ACTIVE_ENTRY}/reverse`, { pin: A.pin });
  const repost = await call(cookieA, "POST", "/api/accounting/post-day", { branchId: BRANCH_ID, tradingDay: TODAY });
  ACTIVE_ENTRY = repost.data?.entry?.id;
  const kinds = await blockers();
  report(settleB.status === 201 && rv.status === 200 && repost.status === 201 &&
    repost.data?.figures?.rider_fees_paisa === 10000 &&
    !kinds.includes("unsettled_rider_day") && !kinds.includes("unposted_day"),
    "37. rider B settled; day reversed + reposted with BOTH riders' fees (10000); rider/day blockers gone",
    `settle=${settleB.status} fees=${repost.data?.figures?.rider_fees_paisa} blockers=${kinds.join(",")}`);
}
{
  const closeCount = await call(cookieA, "POST", `/api/inventory/counts/${COUNT_ID}/close`, {});
  const closeSession = await call(cookieA, "POST", `/api/till/sessions/${S1}/close`, { blindCountPaisa: 0 });
  const kinds = await blockers();
  report(closeCount.status === 200 && closeSession.status === 200 && kinds.length === 0,
    "38. stock count closed + till session closed -> NO blockers remain",
    `count=${closeCount.status} session=${closeSession.status} blockers=[${kinds.join(",")}]`);
}
const plFinal = (await call(cookieA, "GET", `/api/accounting/pl?month=${MONTH}&branchId=${BRANCH_ID}`)).data?.pl;
const closeWrong = await call(cookieA, "POST", "/api/accounting/periods/close", {
  month: MONTH, branchId: BRANCH_ID, pin: "0000",
});
report(closeWrong.status === 401, "39. month close with wrong PIN -> 401", `status=${closeWrong.status}`);
const closed = await call(cookieA, "POST", "/api/accounting/periods/close", {
  month: MONTH, branchId: BRANCH_ID, pin: A.pin,
});
report(closed.status === 201 && closed.data?.period?.snapshot?.net_profit_paisa === plFinal?.net_profit_paisa,
  "40. month closed; the frozen P&L snapshot == the live P&L at close time",
  `status=${closed.status} snapshotNet=${closed.data?.period?.snapshot?.net_profit_paisa} liveNet=${plFinal?.net_profit_paisa}`);
console.log(`RESULT ACTIVE_ENTRY=${ACTIVE_ENTRY}`);
console.log(`RESULT SNAPSHOT_NET=${plFinal?.net_profit_paisa}`);
{
  const periods = await call(cookieA, "GET", "/api/accounting/periods");
  const mine = (periods.data?.periods ?? []).find((p) => p.period === MONTH && p.branch_id === BRANCH_ID);
  report(Boolean(mine), "41. the closed period is listed for the fixture branch", `found=${Boolean(mine)}`);
}
const backdated = await call(cookieA, "POST", "/api/accounting/expenses", {
  branchId: BRANCH_ID, categoryId: rentCat.id, amountPaisa: 1000, expenseDate: TODAY, note: "P9 backdated",
});
report(backdated.status === 409 && backdated.data?.code === "PERIOD_CLOSED",
  "42. expense into the closed month -> 409 PERIOD_CLOSED", `status=${backdated.status} code=${backdated.data?.code}`);
const revClosed = await call(cookieA, "POST", `/api/accounting/journal/${ACTIVE_ENTRY}/reverse`, { pin: A.pin });
report(revClosed.status === 409 && revClosed.data?.code === "PERIOD_CLOSED",
  "43. reversing the closed month's day posting -> 409 PERIOD_CLOSED (books are sealed)",
  `status=${revClosed.status} code=${revClosed.data?.code}`);

// ---- FBR failure + retry ---------------------------------------------------------------
const s2 = await call(cookieA, "POST", "/api/till/sessions", { branchId: BRANCH_ID, openingFloatPaisa: 0 });
const S2 = s2.data?.session?.id;
report(s2.status === 201 && Boolean(S2), "44. second session opened (post-close sales still work at the till)",
  `status=${s2.status}`);
await call(cookieA, "PUT", "/api/settings/fbr", {
  branchId: BRANCH_ID, enabled: true, mode: "live", posId: "P9POS", apiUrl: null,
});
let O6_ID, O6_INVOICE;
{
  const r = await call(cookieA, "POST", "/api/till/orders", {
    branchId: BRANCH_ID, tillSessionId: S2, type: "takeaway", lines: [{ itemId: lassiId, qty: 1 }],
  });
  O6_ID = r.data?.order?.id;
  const grand = r.data?.order?.grand_total_paisa;
  const p = await call(cookieA, "POST", `/api/till/orders/${O6_ID}/pay`, {
    payments: [{ paymentMethodId: cashId, amountPaisa: grand, tenderedPaisa: grand }],
  });
  O6_INVOICE = p.data?.order?.fbr_invoice_no;
  report(p.status === 200 && p.data?.order?.status === "paid" &&
    p.data?.order?.fbr_status === "failed" && Boolean(p.data?.order?.fbr_error) &&
    O6_INVOICE === "P9POS-000006",
    "45. FBR live mode, no endpoint configured: the SALE COMPLETES, order paid, fbr_status='failed' with a loud error, number kept (…000006 — O1..O5 took 1..5)",
    `pay=${p.status} fbr=${p.data?.order?.fbr_status} invoice=${O6_INVOICE} err=${String(p.data?.order?.fbr_error ?? "").slice(0, 60)}`);
  const board = await call(cookieA, "GET", `/api/orders/board?branchId=${BRANCH_ID}`);
  const row = (board.data?.orders ?? []).find((o) => o.id === O6_ID);
  report(row?.fbr_status === "failed", "46. the failure is visible on the orders board (not silent)",
    `boardFbr=${row?.fbr_status}`);
}
await call(cookieA, "PUT", "/api/settings/fbr", {
  branchId: BRANCH_ID, enabled: true, mode: "test", posId: "P9POS",
});
{
  const retry = await call(cookieA, "POST", `/api/till/orders/${O6_ID}/fbr-retry`, {});
  report(retry.status === 200 && retry.data?.fbr?.status === "test" &&
    retry.data?.fbr?.invoice_no === O6_INVOICE,
    "47. retry after switching back to test mode succeeds — SAME invoice number",
    `status=${retry.status} fbr=${retry.data?.fbr?.status} invoice=${retry.data?.fbr?.invoice_no}`);
}

// Offline-synced sale gets its FBR number at sync time.
{
  const clientRef = randomUUID();
  const op = {
    clientRef, branchId: BRANCH_ID, tillSessionId: S2, type: "takeaway", tableId: null,
    customerId: null, discountRuleId: null, approvalPin: null,
    lines: [{
      itemId: null, variantId: null, dealId: null, name: "P9 Offline Item", variantName: null,
      basePricePaisa: 10000, qty: 1, taxRatePercent: "0", addons: [], lineDiscountPaisa: 0, note: null,
    }],
    serviceCharges: [], roundingRule: "none",
    soldTotals: {
      subtotalPaisa: 10000, discountTotalPaisa: 0, serviceTotalPaisa: 0,
      taxTotalPaisa: 0, grandTotalPaisa: 10000,
    },
    payments: [{ paymentMethodId: cashId, name: "P9 Cash", type: "cash", amountPaisa: 10000, tenderedPaisa: 10000 }],
    finalStatus: "paid", soldAt: new Date().toISOString(),
  };
  const sync = await call(cookieA, "POST", "/api/till/sync", { ops: [op] });
  const result = sync.data?.results?.[0];
  const detail = result?.orderId ? await call(cookieA, "GET", `/api/till/orders/${result.orderId}`) : null;
  const o = detail?.data?.order;
  report(sync.status === 200 && result?.status === "created" &&
    o?.fbr_invoice_no === "P9POS-000007" && o?.fbr_status === "test",
    "48. offline-synced paid sale received its FBR number at sync time (…000007)",
    `sync=${sync.status} invoice=${o?.fbr_invoice_no} fbr=${o?.fbr_status}`);
  console.log(`RESULT OFFLINE_ORDER_ID=${result?.orderId ?? ""}`);
}

// FBR register tax == Tax Collected for the same scope.
{
  const fbrRep = await call(cookieA, "GET", `/api/reports/fbr-sales?branchId=${BRANCH_ID}&from=${TODAY}&to=${TODAY}`);
  const taxRep = await call(cookieA, "GET", `/api/reports/tax-collected?branchId=${BRANCH_ID}&from=${TODAY}&to=${TODAY}`);
  report(fbrRep.data?.totals?.tax_paisa === taxRep.data?.total_tax_paisa &&
    fbrRep.data?.totals?.invoices === 7 && fbrRep.data?.failed_count === 0,
    "49. FBR Sales report: 7 invoices, tax total == Tax Collected report for the same day+branch",
    `fbrTax=${fbrRep.data?.totals?.tax_paisa} collectedTax=${taxRep.data?.total_tax_paisa} invoices=${fbrRep.data?.totals?.invoices}`);
}

// ---- tenant B isolation + independent FBR sequence ---------------------------------------
{
  const bJournal = await call(cookieB, "GET", "/api/accounting/journal");
  const bExpenses = await call(cookieB, "GET", "/api/accounting/expenses");
  const bPl = await call(cookieB, "GET", `/api/accounting/pl?month=${MONTH}`);
  const bKhata = await call(cookieB, "GET", `/api/customers/${C1_ID}/khata`);
  const bFbr = await call(cookieB, "GET", `/api/settings/fbr?branchId=${BRANCH_ID}`);
  report((bJournal.data?.entries ?? []).length === 0 && (bExpenses.data?.expenses ?? []).length === 0 &&
    bPl.data?.pl?.gross_sales_paisa === 0 && bKhata.status === 404 &&
    bFbr.data?.fbr?.enabled === false,
    "50. tenant B sees NONE of A's journal / expenses / P&L / khata / FBR settings",
    `journal=${(bJournal.data?.entries ?? []).length} khata=${bKhata.status} bFbrEnabled=${bFbr.data?.fbr?.enabled}`);
}
{
  const branches = await call(cookieB, "GET", "/api/branches");
  const bBranch = (branches.data?.branches ?? [])[0];
  const open = await call(cookieB, "GET", `/api/till/sessions?branchId=${bBranch.id}`);
  for (const s of open.data?.sessions ?? []) {
    if (s.status === "open") {
      await call(cookieB, "POST", `/api/till/sessions/${s.id}/close`, { blindCountPaisa: 0 });
    }
  }
  const bTax = await call(cookieB, "POST", "/api/settings/tax-profiles", {
    name: `P9B GST ${TS}`, ratePercent: 18, isDefault: true,
  });
  const bCat = await call(cookieB, "POST", "/api/menu/categories", { name: `P9B Food ${TS}` });
  const bItem = await call(cookieB, "POST", "/api/menu/items", {
    name: `P9B Item ${TS}`, price: "100", categoryId: bCat.data?.category?.id, taxProfileId: bTax.data?.taxProfile?.id,
  });
  const bCash = await call(cookieB, "POST", "/api/settings/payment-methods", { name: `P9B Cash ${TS}`, type: "cash" });
  const bFbr = await call(cookieB, "PUT", "/api/settings/fbr", {
    branchId: bBranch.id, enabled: true, mode: "test", posId: "P9B", ntn: "7654321-0",
  });
  const bSession = await call(cookieB, "POST", "/api/till/sessions", { branchId: bBranch.id, openingFloatPaisa: 0 });
  const bOrder = await call(cookieB, "POST", "/api/till/orders", {
    branchId: bBranch.id, tillSessionId: bSession.data?.session?.id, type: "takeaway",
    lines: [{ itemId: bItem.data?.item?.id, qty: 1 }],
  });
  const grand = bOrder.data?.order?.grand_total_paisa;
  const bPay = await call(cookieB, "POST", `/api/till/orders/${bOrder.data?.order?.id}/pay`, {
    payments: [{ paymentMethodId: bCash.data?.paymentMethod?.id, amountPaisa: grand, tenderedPaisa: grand }],
  });
  // B's sequence is B's own: the new invoice's number must equal the
  // count of B's invoices so far (gapless from 1) — on a first-ever run
  // that is exactly P9B-000001; reruns continue B's own sequence and
  // never touch A's (which is at 7 on a different prefix).
  const bRegister = await call(cookieB, "GET",
    `/api/reports/fbr-sales?branchId=${bBranch.id}&from=2020-01-01&to=${TODAY}`);
  const bInvoice = bPay.data?.order?.fbr_invoice_no ?? "";
  const bSeq = Number(bInvoice.split("-")[1] ?? "NaN");
  report(bFbr.status === 200 && bInvoice.startsWith("P9B-") &&
    bSeq === bRegister.data?.totals?.invoices && bSeq >= 1,
    "51. tenant B's FBR sequence is independent — B invoices under its own P9B prefix, gapless from 1",
    `invoice=${bInvoice} bRegisterInvoices=${bRegister.data?.totals?.invoices}`);
}

if (failures > 0) {
  console.log(`== PHASE 9 HTTP: ${failures} FAILURES ==`);
  process.exit(1);
}
console.log("== PHASE 9 HTTP: ALL PASSED ==");
