// Phase 5 (Offline & Hardening) acceptance harness against STAGING.
//
// This is the master plan's Phase 5 gate, executed literally:
// "Internet band karke 10 orders + sync — zero loss."
//
// The harness imports the PRODUCTION outbox module
// (apps/app/lib/outbox.ts) and the PRODUCTION billing engine
// (packages/billing) — the queue being tested is the queue the till
// ships, and the sold totals are computed by the same engine the
// server runs. Ten sales are built with NO server contact (the
// "internet is down" phase), then drained through POST /api/till/sync.
//
//   (a) 10 offline sales queued locally (paid / held / open, a
//       discount, an approval discount, a split payment, a variant,
//       a deal, a free line)
//   (b) sync -> exactly those 10 orders on the server, totals equal
//       to the engine totals, KOT tickets on every order
//   (c) the same ops replayed -> all "duplicate", still 10 orders
//   (d) an item's price changes between queue and sync -> the sale
//       lands at its SOLD total with the exact variance recorded,
//       and shows up in GET /api/till/offline-flags + Daily Sales meta
//   (e) tenant B tries to sync tenant A's op -> rejected; B sees none
//
// Usage: node phase5-offline.mjs <path-to-STAGING_TEST_USERS.txt>
// Env:   APP_BASE (default http://app_staging:3000)
// Prints PASS/FAIL lines + RESULT key=value lines for the shell wrapper.

import { readFileSync } from "node:fs";
import { computeBill } from "/billinglib/index.ts";
import { MemoryStorage, Outbox } from "/applib/outbox.ts";

const APP_BASE = process.env.APP_BASE || "http://app_staging:3000";
const file = process.argv[2];
if (!file) {
  console.error("usage: node phase5-offline.mjs <STAGING_TEST_USERS.txt>");
  process.exit(2);
}
const cfg = {};
for (const line of readFileSync(file, "utf8").split("\n")) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m) cfg[m[1]] = m[2];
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

const cookieA = await login(cfg.A_EMAIL, cfg.A_PASSWORD);
const cookieB = await login(cfg.B_EMAIL, cfg.B_PASSWORD);
if (!cookieA || !cookieB) {
  console.log("FAIL  0. could not log in staging tenants A/B");
  process.exit(1);
}

// ---- setup (tenant A, online): menu, charges, rules, methods, session ------
const branchesA = await call(cookieA, "GET", "/api/branches");
const branchId = branchesA.data?.branches?.[0]?.id;

await call(cookieA, "PUT", "/api/settings/general", {
  roundingRule: "nearest_rupee",
  receiptHeader: "P5 Test Header",
  receiptFooter: "P5 Thank You",
});
{
  const existing = await call(cookieA, "GET", "/api/settings/service-charges");
  for (const c of existing.data?.serviceCharges ?? []) {
    await call(cookieA, "DELETE", `/api/settings/service-charges/${c.id}`);
  }
}
const gst = await call(cookieA, "POST", "/api/settings/tax-profiles", {
  name: `P5 GST ${TS}`, ratePercent: 18, isDefault: true,
});
const gstId = gst.data?.taxProfile?.id;
const zinger = await call(cookieA, "POST", "/api/menu/items", {
  name: `P5 Zinger ${TS}`, price: "380", taxProfileId: gstId,
  variants: [{ name: "Large", priceDeltaPaisa: 5000 }],
});
const zingerId = zinger.data?.item?.id;
const largeVariantId = zinger.data?.item?.variants?.find((v) => v.name === "Large")?.id;
const lassi = await call(cookieA, "POST", "/api/menu/items", {
  name: `P5 Mango Lassi ${TS}`, price: "180", taxProfileId: gstId,
});
const lassiId = lassi.data?.item?.id;
const fries = await call(cookieA, "POST", "/api/menu/items", {
  name: `P5 Fries ${TS}`, price: "250", taxProfileId: gstId,
});
const friesId = fries.data?.item?.id;
await call(cookieA, "POST", "/api/settings/service-charges", {
  name: `P5 Service ${TS}`, type: "fixed", valuePaisa: 1700, appliesTo: "all",
});
const cash = await call(cookieA, "POST", "/api/settings/payment-methods", {
  name: `P5 Cash ${TS}`, type: "cash",
});
const cashId = cash.data?.paymentMethod?.id;
const card = await call(cookieA, "POST", "/api/settings/payment-methods", {
  name: `P5 Card ${TS}`, type: "card",
});
const cardId = card.data?.paymentMethod?.id;
const reason = await call(cookieA, "POST", "/api/menu/discount-reasons", {
  name: `P5 Reason ${TS}`,
});
const reasonId = reason.data?.reason?.id;
const staffRule = await call(cookieA, "POST", "/api/menu/discount-rules", {
  name: `P5 Staff Meal ${TS}`, type: "percent", valuePercent: 12,
  requiresApproval: false, reasonId,
});
const staffRuleId = staffRule.data?.rule?.id;
const approvalRule = await call(cookieA, "POST", "/api/menu/discount-rules", {
  name: `P5 Manager Special ${TS}`, type: "percent", valuePercent: 20,
  requiresApproval: true, reasonId,
});
const approvalRuleId = approvalRule.data?.rule?.id;
const deal = await call(cookieA, "POST", "/api/menu/deals", {
  name: `P5 Duo Deal ${TS}`, price: "499",
  items: [
    { itemId: zingerId, qty: 1 },
    { itemId: lassiId, qty: 1 },
  ],
});
const dealId = deal.data?.deal?.id;

if (!branchId || !zingerId || !lassiId || !friesId || !cashId || !cardId || !staffRuleId || !dealId) {
  console.log("FAIL  0. fixture setup incomplete", JSON.stringify({
    branchId, zingerId, lassiId, friesId, cashId, cardId, staffRuleId, dealId,
  }));
  process.exit(1);
}

// A clean drawer for this run: close any session a crashed run left
// open, then open a fresh one.
{
  const open = await call(cookieA, "GET", `/api/till/sessions?branchId=${branchId}`);
  for (const s of open.data?.sessions ?? []) {
    await call(cookieA, "POST", `/api/till/sessions/${s.id}/close`, { blindCount: "0" });
  }
}
const opened = await call(cookieA, "POST", "/api/till/sessions", {
  branchId, openingFloat: "500",
});
const sessionId = opened.data?.session?.id;
if (!sessionId) {
  console.log("FAIL  0. could not open a till session", JSON.stringify(opened.data));
  process.exit(1);
}

// ---- the till's side of the world ------------------------------------------
// Engine inputs exactly as TillApp builds them from its snapshot.
const SERVICE = [{ name: `P5 Service ${TS}`, chargeType: "fixed", valuePercent: null, valuePaisa: 1700 }];
const itemLine = (id, name, pricePaisa, extra = {}) => ({
  itemId: id, dealId: null, variantId: null, name, variantName: null,
  basePricePaisa: pricePaisa, variantDeltaPaisa: 0, addons: [], qty: 1,
  taxRatePercent: "18", lineDiscountPaisa: 0, ...extra,
});
function totalsFor(lines, discount = null) {
  const bill = computeBill({
    lines: lines.map((l) => ({
      name: l.name, qty: l.qty, basePricePaisa: l.basePricePaisa,
      variantDeltaPaisa: l.variantDeltaPaisa,
      addons: l.addons.map((a) => ({ name: a.name, pricePaisa: a.pricePaisa, qty: a.qty })),
      taxRatePercent: l.taxRatePercent, lineDiscountPaisa: l.lineDiscountPaisa,
    })),
    discount,
    discountApprovalGranted: true,
    serviceCharges: SERVICE,
    rounding: "nearest_rupee",
    evaluatedAt: new Date().toISOString(),
  });
  return {
    bill,
    soldTotals: {
      subtotalPaisa: bill.subtotalPaisa,
      discountTotalPaisa: bill.lineDiscountTotalPaisa + bill.discountTotalPaisa,
      serviceTotalPaisa: bill.serviceTotalPaisa,
      taxTotalPaisa: bill.taxTotalPaisa,
      grandTotalPaisa: bill.grandTotalPaisa,
    },
  };
}
const staffDiscount = {
  kind: "rule",
  rule: {
    id: staffRuleId, name: `P5 Staff Meal ${TS}`, discountType: "percent",
    valuePercent: 12, valuePaisa: null, minBillPaisa: 0, capPaisa: null,
    requiresApproval: false, isActive: true,
  },
};
const approvalDiscount = {
  kind: "rule",
  rule: {
    id: approvalRuleId, name: `P5 Manager Special ${TS}`, discountType: "percent",
    valuePercent: 20, valuePaisa: null, minBillPaisa: 0, capPaisa: null,
    requiresApproval: true, isActive: true,
  },
};
const cashPay = (amountPaisa, tenderedPaisa = amountPaisa) => ([{
  paymentMethodId: cashId, name: `P5 Cash ${TS}`, type: "cash", amountPaisa, tenderedPaisa,
}]);
function makeOp(lines, { discount = null, finalStatus = "paid", payments = null, approvalPin = null } = {}) {
  const { soldTotals } = totalsFor(lines, discount);
  return {
    soldAt: new Date().toISOString(),
    branchId, tillSessionId: sessionId, type: "takeaway",
    tableId: null, customerId: null, finalStatus, lines, discount,
    discountRuleId: discount?.kind === "rule" ? discount.rule.id : null,
    discountReasonId: discount ? reasonId : null,
    approvalPin,
    serviceCharges: SERVICE, rounding: "nearest_rupee", soldTotals,
    payments: payments ?? (finalStatus === "paid" ? cashPay(soldTotals.grandTotalPaisa) : null),
  };
}

// (a) THE INTERNET IS DOWN. Ten sales are rung up with zero server
// contact and sit in the outbox.
const outbox = new Outbox(new MemoryStorage());
const ops = [];
ops.push(makeOp([itemLine(zingerId, `P5 Zinger ${TS}`, 38000), itemLine(lassiId, `P5 Mango Lassi ${TS}`, 18000)],
  { discount: staffDiscount, payments: cashPay(60200, 100000) })); // the Rs 602 acceptance sale, offline
ops.push(makeOp([itemLine(zingerId, `P5 Zinger ${TS}`, 38000, { qty: 2 })]));
{
  const lines3 = [itemLine(friesId, `P5 Fries ${TS}`, 25000), itemLine(lassiId, `P5 Mango Lassi ${TS}`, 18000, { qty: 2 })];
  const total3 = totalsFor(lines3).soldTotals.grandTotalPaisa;
  ops.push(makeOp(lines3, {
    payments: [{ paymentMethodId: cardId, name: `P5 Card ${TS}`, type: "card", amountPaisa: total3, tenderedPaisa: total3 }],
  }));
}
ops.push(makeOp([itemLine(zingerId, `P5 Zinger ${TS}`, 38000)],
  { discount: approvalDiscount, approvalPin: cfg.A_PIN }));
ops.push(makeOp([itemLine(lassiId, `P5 Mango Lassi ${TS}`, 18000, { qty: 3 })],
  {
    payments: [
      { paymentMethodId: cashId, name: `P5 Cash ${TS}`, type: "cash", amountPaisa: 40000, tenderedPaisa: 40000 },
      { paymentMethodId: cardId, name: `P5 Card ${TS}`, type: "card", amountPaisa: 25700, tenderedPaisa: 25700 },
    ],
  })); // split pay: 40000 + 25700 = 65700
ops.push(makeOp([{
  itemId: null, dealId: null, variantId: null, name: "P5 Misc Charge", variantName: null,
  basePricePaisa: 10000, variantDeltaPaisa: 0, addons: [], qty: 1,
  taxRatePercent: "18", lineDiscountPaisa: 0,
}]));
ops.push(makeOp([itemLine(zingerId, `P5 Zinger ${TS}`, 38000, {
  variantId: largeVariantId, variantName: "Large", variantDeltaPaisa: 5000, qty: 2,
})]));
ops.push(makeOp([itemLine(lassiId, `P5 Mango Lassi ${TS}`, 18000)], { finalStatus: "held", payments: null }));
ops.push(makeOp([itemLine(friesId, `P5 Fries ${TS}`, 25000, { qty: 2 })], { finalStatus: "open", payments: null }));
ops.push(makeOp([{
  itemId: null, dealId, variantId: null, name: `P5 Duo Deal ${TS}`, variantName: null,
  basePricePaisa: 49900, variantDeltaPaisa: 0, addons: [], qty: 1,
  taxRatePercent: "18", lineDiscountPaisa: 0,
}]));
const queuedOps = [];
for (const op of ops) queuedOps.push(await outbox.enqueue(op));
const queued = await outbox.counts();
report(queued.pending === 10 && queued.failed === 0, "a. 10 sales queued offline, zero server contact",
  `pending=${queued.pending}`);

// (b) THE INTERNET IS BACK — drain.
const transportFor = (cookie) => async (batch) => {
  const res = await fetch(`${APP_BASE}/api/till/sync`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ ops: batch }),
  });
  if (!res.ok) throw new Error(`sync HTTP ${res.status}`);
  return (await res.json()).results ?? [];
};
const summary1 = await outbox.syncNow(transportFor(cookieA));
report(
  summary1.created === 10 && summary1.remaining === 0 && !summary1.transportError,
  "b1. sync drained all 10 ops, every one created",
  JSON.stringify(summary1),
);

// Verify each created order on the server: totals, status, payments, KOT.
async function sessionOrders() {
  const list = await call(cookieA, "GET", `/api/till/orders?sessionId=${sessionId}&limit=50`);
  return list.data?.orders ?? [];
}
{
  const mine = await sessionOrders();
  report(
    mine.length === 10 && mine.every((o) => o.synced_from_offline === true),
    "b2. session holds exactly the 10 synced orders, all flagged synced_from_offline",
    `orders in session=${mine.length}`,
  );
  let detailOk = 0;
  for (const o of mine) {
    const d = await call(cookieA, "GET", `/api/till/orders/${o.id}`);
    const full = d.data?.order;
    if (!full) continue;
    const ticketsOk = (full.tickets ?? []).length >= 1;
    const paymentsOk = full.status !== "paid" ||
      (full.payments ?? []).reduce((a, p) => a + p.amount_paisa, 0) === full.grand_total_paisa;
    if (ticketsOk && paymentsOk) detailOk++;
  }
  report(detailOk === 10,
    "b3. every synced order has KOT tickets; paid orders' payments sum to their totals",
    `${detailOk}/10 ok`);
}

// The acceptance order, paisa for paisa (found by its unique total).
{
  const list = await call(cookieA, "GET", `/api/till/orders?sessionId=${sessionId}&limit=50`);
  const acc = (list.data?.orders ?? []).find((o) => o.grand_total_paisa === 60200);
  const ok = Boolean(acc) && acc.subtotal_paisa === 56000 && acc.discount_total_paisa === 6700 &&
    acc.service_total_paisa === 1700 && acc.tax_total_paisa === 9200;
  report(ok, "b4. offline acceptance sale stored at exactly 56000/6700/1700/9200/60200",
    acc ? `#${acc.order_number} total=${acc.grand_total_paisa}` : "not found");
  if (acc) console.log(`RESULT ACCEPTANCE_ORDER_ID=${acc.id}`);
}

// (c) REPLAY the identical ops — idempotency. The harness kept the
// QueuedOps (with their minted clientRefs) from step (a); a second
// outbox re-sends them verbatim, as a till that crashed mid-drain
// would.
{
  const before = (await sessionOrders()).length;
  const replay = new Outbox(new MemoryStorage());
  for (const q of queuedOps) await replay.enqueueRaw(q.op);
  const summaryC = await replay.syncNow(transportFor(cookieA));
  const after = (await sessionOrders()).length;
  report(
    summaryC.duplicates === 10 && summaryC.created === 0 && before === 10 && after === 10,
    "c. replaying all 10 ops creates ZERO new orders (idempotent by client_ref)",
    `duplicates=${summaryC.duplicates} orders ${before} -> ${after}`,
  );
}

// (d) PRICE CHANGE between queue and sync.
const friesOpBox = new Outbox(new MemoryStorage());
const friesOp = makeOp([itemLine(friesId, `P5 Fries ${TS}`, 25000, { qty: 2 })]);
const friesQueued = await friesOpBox.enqueue(friesOp);
const pricePut = await call(cookieA, "PUT", `/api/menu/items/${friesId}`, {
  name: `P5 Fries ${TS}`, price: "300", taxProfileId: gstId,
});
if (pricePut.status !== 200) {
  console.log(`FAIL  d0. price-change PUT failed — ${pricePut.status} ${JSON.stringify(pricePut.data)}`);
  process.exit(1);
}
const summaryD = await friesOpBox.syncNow(transportFor(cookieA));
report(summaryD.created === 1, "d1. price-changed sale still accepted at sync (never rejected)", JSON.stringify(summaryD));
let varianceOrderId = "";
{
  const list = await call(cookieA, "GET", `/api/till/orders?sessionId=${sessionId}&limit=50`);
  const vo = (list.data?.orders ?? []).find((o) => o.price_variance_paisa === 11800);
  varianceOrderId = vo?.id ?? "";
  report(Boolean(vo) && vo.grand_total_paisa === 61000,
    "d2. order kept its SOLD total 61000 with variance +11800 recorded",
    vo ? `#${vo.order_number} variance=${vo.price_variance_paisa}` : "not found");
  const flags = await call(cookieA, "GET", "/api/till/offline-flags");
  const flagged = (flags.data?.flags ?? []).some((f) => f.id === varianceOrderId);
  report(flagged, "d3. variance order is visible in GET /api/till/offline-flags", `flags=${flags.data?.flags?.length}`);
  const daily = await call(cookieA, "GET", "/api/reports/daily-sales");
  const today = (daily.data?.days ?? []).at(-1);
  report(
    Boolean(today) && today.offline && today.offline.orders >= 9 && today.offline.variance_paisa === 11800,
    "d4. Daily Sales meta counts the offline sales + total variance",
    today ? JSON.stringify(today.offline) : "no day row",
  );
}

// (e) TENANT ISOLATION: B replays one of A's ops (same clientRef).
{
  // A fresh op minted for A but SENT by B: B's RLS world has neither
  // A's branch nor A's session — the server must refuse it.
  const foreign = makeOp([itemLine(zingerId, `P5 Zinger ${TS}`, 38000)]);
  const foreignBox = new Outbox(new MemoryStorage());
  await foreignBox.enqueue(foreign);
  const summaryE = await foreignBox.syncNow(transportFor(cookieB));
  const after = await foreignBox.counts();
  report(
    summaryE.created === 0 && after.total === 1,
    "e. tenant B cannot sync tenant A's sale (refused, op stays queued)",
    JSON.stringify(summaryE),
  );
}

console.log(`RESULT SESSION_ID=${sessionId}`);
console.log(`RESULT VARIANCE_ORDER_ID=${varianceOrderId}`);
console.log(`RESULT FRIES_ID=${friesId}`);
console.log(`RESULT CLIENT_REFS=${queuedOps.map((q) => q.op.clientRef).join(",")}`);
console.log(`RESULT VARIANCE_REF=${friesQueued.op.clientRef}`);
if (failures > 0) {
  console.log(`== PHASE 5 OFFLINE HARNESS: ${failures} FAILURE(S) ==`);
  process.exit(1);
}
console.log("== PHASE 5 OFFLINE HARNESS: ALL PASSED ==");
