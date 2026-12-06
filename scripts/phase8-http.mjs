// Phase 8 (Full Reports M11 + Storefront M12) HTTP tests, part 1:
// the reports fixture day + M11 assertions.
//
// Fixture (dedicated per-run branch of tenant A, so branch-scoped
// reports see exactly this universe):
//   Settings: rounding nearest-rupee, delivery fee Rs 150, one fixed
//   Rs 17 service charge, GST 18% default. Categories: parent "P8 Food"
//   with sub-category "P8 Burgers". Stations Grill (sub-cat) + Bar
//   (parent cat) via category routing.
//   K1  zinger+lassi, staff rule 12%          -> PAID 60200 (tickets acked/readied)
//   K2  lassi x2                              -> PAID 44500 then REFUNDED (PIN)
//   K3  zinger+lassi, approval rule 20% + PIN -> PAID 54900 (approver recorded)
//   K4  zinger                                -> VOIDED unpaid (reason + PIN)
//   K5  fries(Large) x2 + deal                -> PAID 190700 card
//   K6  zinger, line discount 2000 + manual 10% -> PAID (decomposition asserted)
//   ST  lassi                                 -> PAID 23200, ticket left 'new'
//        (runner backdates the ticket -> stale; asserted in part 2)
//   T1/T2/T3  customer "P8 Top Spender": zinger x2 PAID 91700,
//        lassi PAID 23200, zinger OPEN
//   R0/R1  customer "P8 Returning": lassi PAID 23200 (runner backdates
//        R0 to yesterday), zinger PAID 46800
// Expectations are accumulated from the API's own order responses as
// the fixture is built; the identities (hourly == daily, category ==
// items-sold == daily subtotal, discount rows == daily discount,
// tax == daily tax) are then asserted across SEPARATE report APIs, and
// part 3 + the SQL suite recompute them independently again.
//
// Usage: node phase8-http.mjs <path-to-combined-test-users.txt>
// Env:   APP_BASE (default http://app_staging:3000)

import { readFileSync } from "node:fs";

const APP_BASE = process.env.APP_BASE || "http://app_staging:3000";
const file = process.argv[2];
if (!file) {
  console.error("usage: node phase8-http.mjs <combined-test-users.txt>");
  process.exit(2);
}
const cfg = {};
for (const line of readFileSync(file, "utf8").split("\n")) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) cfg[m[1]] = m[2];
}
const BRANCH_ID = cfg.P8_BRANCH_ID;
if (!BRANCH_ID) {
  console.log("FAIL  0. P8_BRANCH_ID missing from the combined users file");
  process.exit(1);
}

const TS = Date.now().toString(36);
let failures = 0;
function report(ok, label, evidence) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label} — ${evidence}`);
  if (!ok) failures++;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
    headers: {
      "content-type": "application/json",
      ...(cookie ? { cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}
async function callText(cookie, path) {
  const res = await fetch(`${APP_BASE}${path}`, {
    headers: { ...(cookie ? { cookie } : {}) },
  });
  return { status: res.status, text: await res.text() };
}
function tradingDay(offsetDays = 0) {
  const shifted = new Date(Date.now() - 4 * 3600 * 1000 + offsetDays * 86400 * 1000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(shifted);
}
const TODAY = tradingDay(0);
const Q = `branchId=${BRANCH_ID}&from=${TODAY}&to=${TODAY}`;

const cookieA = await login(cfg.A_EMAIL, cfg.A_PASSWORD);
const cookieB = await login(cfg.B_EMAIL, cfg.B_PASSWORD);
if (!cookieA || !cookieB) {
  console.log("FAIL  0. could not log in staging users (A / B)");
  process.exit(1);
}

// ---- setup -------------------------------------------------------------------
const parentName = `P8 Food ${TS}`;
const subName = `P8 Burgers ${TS}`;
const zingerName = `P8 Zinger ${TS}`;
const lassiName = `P8 Lassi ${TS}`;
const friesName = `P8 Fries ${TS}`;
const dealName = `P8 Deal ${TS}`;
const grillName = `P8 Grill ${TS}`;
const barName = `P8 Bar ${TS}`;

await call(cookieA, "PUT", "/api/settings/general", {
  roundingRule: "nearest_rupee",
  deliveryFeePaisa: 15000,
});
{
  const existing = await call(cookieA, "GET", "/api/settings/service-charges");
  for (const c of existing.data?.serviceCharges ?? []) {
    await call(cookieA, "DELETE", `/api/settings/service-charges/${c.id}`);
  }
}
const gst = await call(cookieA, "POST", "/api/settings/tax-profiles", {
  name: `P8 GST ${TS}`, ratePercent: 18, isDefault: true,
});
const gstId = gst.data?.taxProfile?.id;
const parent = await call(cookieA, "POST", "/api/menu/categories", { name: parentName });
const parentId = parent.data?.category?.id;
const sub = await call(cookieA, "POST", "/api/menu/categories", { name: subName, parentId });
const subId = sub.data?.category?.id;
const extras = await call(cookieA, "POST", "/api/menu/addon-groups", {
  name: `P8 Extras ${TS}`, minSelect: 0, maxSelect: 3,
  addons: [{ name: `P8 Cheese ${TS}`, price: "50" }],
});
const extrasId = extras.data?.addonGroup?.id;
const cheeseId = extras.data?.addonGroup?.addons?.[0]?.id;
const zinger = await call(cookieA, "POST", "/api/menu/items", {
  name: zingerName, price: "380", categoryId: subId, taxProfileId: gstId,
  addonGroupIds: extrasId ? [extrasId] : [],
});
const lassi = await call(cookieA, "POST", "/api/menu/items", {
  name: lassiName, price: "180", categoryId: parentId, taxProfileId: gstId,
});
const fries = await call(cookieA, "POST", "/api/menu/items", {
  name: friesName, price: "250", categoryId: parentId, taxProfileId: gstId,
  variants: [{ name: "Large", price: "300" }],
});
const zingerId = zinger.data?.item?.id;
const lassiId = lassi.data?.item?.id;
const friesId = fries.data?.item?.id;
const friesLargeId = fries.data?.item?.variants?.[0]?.id;
const deal = await call(cookieA, "POST", "/api/menu/deals", {
  name: dealName, price: "999", items: [{ itemId: zingerId, qty: 1, slotLabel: "Main" }],
});
const dealId = deal.data?.deal?.id;
await call(cookieA, "POST", "/api/settings/service-charges", {
  name: `P8 Service ${TS}`, type: "fixed", valuePaisa: 1700, appliesTo: "all",
});
const cash = await call(cookieA, "POST", "/api/settings/payment-methods", { name: `P8 Cash ${TS}`, type: "cash" });
const card = await call(cookieA, "POST", "/api/settings/payment-methods", { name: `P8 Card ${TS}`, type: "card" });
const cashId = cash.data?.paymentMethod?.id;
const cardId = card.data?.paymentMethod?.id;
const reason = await call(cookieA, "POST", "/api/menu/discount-reasons", { name: `P8 Reason ${TS}` });
const reasonId = reason.data?.reason?.id;
const staffRule = await call(cookieA, "POST", "/api/menu/discount-rules", {
  name: `P8 Staff Meal ${TS}`, type: "percent", valuePercent: 12, requiresApproval: false, reasonId,
});
const approvalRule = await call(cookieA, "POST", "/api/menu/discount-rules", {
  name: `P8 Manager Special ${TS}`, type: "percent", valuePercent: 20, requiresApproval: true, reasonId,
});
const staffRuleId = staffRule.data?.rule?.id;
const approvalRuleId = approvalRule.data?.rule?.id;
const grill = await call(cookieA, "POST", "/api/kds/stations", { branchId: BRANCH_ID, name: grillName });
const bar = await call(cookieA, "POST", "/api/kds/stations", { branchId: BRANCH_ID, name: barName });
const grillId = grill.data?.station?.id;
const barId = bar.data?.station?.id;
await call(cookieA, "PUT", "/api/kds/routing", { branchId: BRANCH_ID, categoryId: subId, stationId: grillId });
await call(cookieA, "PUT", "/api/kds/routing", { branchId: BRANCH_ID, categoryId: parentId, stationId: barId });
const setupOk = Boolean(gstId && parentId && subId && zingerId && lassiId && friesId && friesLargeId && dealId && cashId && cardId && reasonId && staffRuleId && approvalRuleId && grillId && barId && cheeseId);
report(setupOk, "0. setup: GST 18, parent+sub categories, items/variant/addon/deal, Rs 17 service, rules, Grill+Bar stations routed",
  `gst=${gst.status} sub=${sub.status} extras=${extras.status} grill=${grill.status}`);
if (!setupOk) process.exit(1);

// ---- unauthenticated -> 401 on every new report endpoint ----------------------
{
  const paths = [
    "/api/reports/hourly-sales", "/api/reports/category-sales",
    "/api/reports/discounts", "/api/reports/tax-collected",
    "/api/reports/voids-audit", "/api/reports/kitchen-performance",
    "/api/reports/customers", "/api/reports/hourly-sales/export",
    "/api/settings/storefront",
  ];
  const statuses = [];
  for (const p of paths) statuses.push((await call(null, "GET", p)).status);
  report(statuses.every((s) => s === 401), "1. unauthenticated Phase 8 endpoints are all 401", statuses.join(","));
}

// ---- the fixture sales ---------------------------------------------------------
const s1 = await call(cookieA, "POST", "/api/till/sessions", { branchId: BRANCH_ID, openingFloatPaisa: 50000 });
const S1 = s1.data?.session?.id;
report(s1.status === 201 && Boolean(S1), "2. session opened in the fixture branch", `status=${s1.status}`);
if (!S1) process.exit(1);

async function makeOrder(body) {
  return call(cookieA, "POST", "/api/till/orders", {
    branchId: BRANCH_ID, tillSessionId: S1, type: "takeaway", ...body,
  });
}
async function pay(orderId, payments) {
  return call(cookieA, "POST", `/api/till/orders/${orderId}/pay`, { payments });
}
const cashPay = (orderId, amount) =>
  pay(orderId, [{ paymentMethodId: cashId, amountPaisa: amount, tenderedPaisa: amount }]);

// Accumulators from the API's own responses (the expectation ledger).
let paidSubtotal = 0; // Σ subtotal_paisa of orders that end PAID
let subCatGross = 0; // zinger lines on paid orders (unit price x qty)
let parentOwnGross = 0; // lassi + fries lines on paid orders
const cart = [{ itemId: zingerId, qty: 1 }, { itemId: lassiId, qty: 1 }];

let K1, K2, K3, K4, K6, staleOrder;
{
  const r = await makeOrder({ lines: cart, discountRuleId: staffRuleId, expectedTotalPaisa: 60200 });
  K1 = r.data?.order?.id;
  const p = await cashPay(K1, 60200);
  paidSubtotal += r.data?.order?.subtotal_paisa ?? 0;
  subCatGross += 38000; parentOwnGross += 18000;
  report(r.status === 201 && p.status === 200 && p.data?.order?.status === "paid",
    "3. K1 acceptance sale paid (60200)", `create=${r.status} pay=${p.status}`);
}
{
  const r = await makeOrder({ lines: [{ itemId: lassiId, qty: 2 }], expectedTotalPaisa: 44500 });
  K2 = r.data?.order?.id;
  await cashPay(K2, 44500);
  const refund = await call(cookieA, "POST", `/api/till/orders/${K2}/void`, { reasonId, approvalPin: cfg.A_PIN });
  report(r.status === 201 && refund.status === 200 && refund.data?.order?.status === "refunded",
    "4. K2 paid 44500 then refunded with supervisor PIN", `create=${r.status} refund=${refund.status}`);
}
{
  const r = await makeOrder({ lines: cart, discountRuleId: approvalRuleId, approvalPin: cfg.A_PIN });
  K3 = r.data?.order?.id;
  const o = r.data?.order;
  const p = await cashPay(K3, 54900);
  paidSubtotal += o?.subtotal_paisa ?? 0;
  subCatGross += 38000; parentOwnGross += 18000;
  report(r.status === 201 && o?.grand_total_paisa === 54900 && o?.discount_total_paisa === 11200 && Boolean(o?.discount_approved_by) && p.status === 200,
    "5. K3 approval-discount sale paid (54900, discount 11200, approver recorded)", `create=${r.status} pay=${p.status}`);
}
{
  const r = await makeOrder({ lines: [{ itemId: zingerId, qty: 1 }] });
  K4 = r.data?.order?.id;
  const v = await call(cookieA, "POST", `/api/till/orders/${K4}/void`, { reasonText: "P8 fixture void", approvalPin: cfg.A_PIN });
  report(r.status === 201 && v.status === 200 && v.data?.order?.status === "voided",
    "6. K4 unpaid order voided with reason text + PIN", `create=${r.status} void=${v.status}`);
}
{
  const r = await makeOrder({
    lines: [
      { itemId: friesId, variantId: friesLargeId, qty: 2 },
      { dealId, qty: 1 },
    ],
    expectedTotalPaisa: 190700,
  });
  const K5 = r.data?.order?.id;
  const p = await pay(K5, [{ paymentMethodId: cardId, amountPaisa: 190700, tenderedPaisa: 190700 }]);
  paidSubtotal += r.data?.order?.subtotal_paisa ?? 0;
  parentOwnGross += 60000;
  report(r.status === 201 && p.status === 200, "7. K5 fries(Large) x2 + deal paid by card (190700)", `create=${r.status} pay=${p.status}`);
}
let K6_DISCOUNT_TOTAL = 0;
{
  const r = await makeOrder({
    lines: [{ itemId: zingerId, qty: 1, lineDiscountPaisa: 2000 }],
    discount: { type: "percent", valuePercent: 10 },
    discountReasonId: reasonId,
  });
  K6 = r.data?.order?.id;
  const o = r.data?.order;
  K6_DISCOUNT_TOTAL = o?.discount_total_paisa ?? 0;
  const lineDisc = o?.items?.[0]?.line_discount_paisa ?? -1;
  const p = await cashPay(K6, o?.grand_total_paisa ?? 0);
  paidSubtotal += o?.subtotal_paisa ?? 0;
  subCatGross += 38000;
  report(r.status === 201 && lineDisc === 2000 && K6_DISCOUNT_TOTAL > 2000 && p.status === 200,
    "8. K6 line discount 2000 + manual 10% (discount_total from the engine, decomposition asserted in the Discount Report)",
    `create=${r.status} discount_total=${K6_DISCOUNT_TOTAL} line=${lineDisc} pay=${p.status}`);
}
{
  const r = await makeOrder({ lines: [{ itemId: lassiId, qty: 1 }], expectedTotalPaisa: 23200 });
  staleOrder = r.data?.order?.id;
  const p = await cashPay(staleOrder, 23200);
  paidSubtotal += r.data?.order?.subtotal_paisa ?? 0;
  parentOwnGross += 18000;
  report(r.status === 201 && p.status === 200, "9. stale-probe order paid (its Bar ticket is left 'new')", `create=${r.status} pay=${p.status}`);
}

// ---- kitchen actions on K1's tickets -------------------------------------------
let staleTicketId = null;
{
  const feed = await call(cookieA, "GET", `/api/kds/tickets?branchId=${BRANCH_ID}`);
  const tickets = feed.data?.tickets ?? [];
  const k1Tickets = tickets.filter((t) => t.order_id === K1);
  const grillTicket = k1Tickets.find((t) => t.station_id === grillId);
  const barTicket = k1Tickets.find((t) => t.station_id === barId);
  staleTicketId = tickets.find((t) => t.order_id === staleOrder)?.id ?? null;
  report(k1Tickets.length === 2 && Boolean(grillTicket) && Boolean(barTicket) && Boolean(staleTicketId),
    "10. K1 produced exactly one Grill + one Bar ticket (category routing); stale probe has its ticket",
    `k1=${k1Tickets.length} stale=${Boolean(staleTicketId)}`);
  await sleep(1100);
  const ackG = await call(cookieA, "POST", `/api/kds/tickets/${grillTicket.id}/acknowledge`);
  const ackB = await call(cookieA, "POST", `/api/kds/tickets/${barTicket.id}/acknowledge`);
  await sleep(1100);
  const readyG = await call(cookieA, "POST", `/api/kds/tickets/${grillTicket.id}/ready`);
  report(ackG.status === 200 && ackB.status === 200 && readyG.status === 200,
    "11. K1 tickets acknowledged (both stations), Grill readied — timestamps exist for Kitchen Performance",
    `ackG=${ackG.status} ackB=${ackB.status} readyG=${readyG.status}`);
}

// ---- customer fixture ------------------------------------------------------------
const topCust = await call(cookieA, "POST", "/api/customers", { name: "P8 Top Spender", phone: "0300 5550001" });
const topId = topCust.data?.customer?.id;
const retCust = await call(cookieA, "POST", "/api/customers", { name: "P8 Returning", phone: "0300 5550002" });
const retId = retCust.data?.customer?.id;
report(Boolean(topId && retId), "12. customers created (Top Spender + Returning)", `top=${topCust.status} ret=${retCust.status}`);
let R0;
{
  const t1 = await makeOrder({ lines: [{ itemId: zingerId, qty: 2 }], customerId: topId, expectedTotalPaisa: 91700 });
  const T1 = t1.data?.order?.id;
  const p1 = await cashPay(T1, 91700);
  paidSubtotal += t1.data?.order?.subtotal_paisa ?? 0;
  subCatGross += 76000;
  const t2 = await makeOrder({ lines: [{ itemId: lassiId, qty: 1 }], customerId: topId, expectedTotalPaisa: 23200 });
  const T2 = t2.data?.order?.id;
  const p2 = await cashPay(T2, 23200);
  paidSubtotal += t2.data?.order?.subtotal_paisa ?? 0;
  parentOwnGross += 18000;
  const t3 = await makeOrder({ lines: [{ itemId: zingerId, qty: 1 }], customerId: topId });
  const r0 = await makeOrder({ lines: [{ itemId: lassiId, qty: 1 }], customerId: retId, expectedTotalPaisa: 23200 });
  R0 = r0.data?.order?.id;
  const p0 = await cashPay(R0, 23200);
  paidSubtotal += r0.data?.order?.subtotal_paisa ?? 0;
  parentOwnGross += 18000;
  const r1 = await makeOrder({ lines: [{ itemId: zingerId, qty: 1 }], customerId: retId, expectedTotalPaisa: 46800 });
  const pR1 = await cashPay(r1.data?.order?.id, 46800);
  paidSubtotal += r1.data?.order?.subtotal_paisa ?? 0;
  subCatGross += 38000;
  report(p1.status === 200 && p2.status === 200 && t3.status === 201 && p0.status === 200 && pR1.status === 200,
    "13. customer orders: Top T1 91700 + T2 23200 paid, T3 left open; Returning R0 23200 + R1 46800 paid",
    `t1=${p1.status} t2=${p2.status} t3=${t3.status} r0=${p0.status} r1=${pR1.status}`);
}

// ---- M11 assertions ------------------------------------------------------------------
const daily = await call(cookieA, "GET", `/api/reports/daily-sales?${Q}`);
const dTotals = daily.data?.days?.[0]?.totals;
report(
  daily.status === 200 && dTotals?.orders === 9 && dTotals?.subtotal_paisa === paidSubtotal,
  "14. Daily Sales baseline: 9 paid orders, subtotal == fixture ledger",
  `orders=${dTotals?.orders} subtotal=${dTotals?.subtotal_paisa} ledger=${paidSubtotal}`,
);
const G = dTotals?.gross_paisa ?? -1;
const D = dTotals?.discount_paisa ?? -1;
const T = dTotals?.tax_paisa ?? -1;

{
  const r = await call(cookieA, "GET", `/api/reports/hourly-sales?${Q}`);
  const day = r.data?.days?.[0];
  const sumGross = (day?.hours ?? []).reduce((a, h) => a + h.gross_paisa, 0);
  const sumOrders = (day?.hours ?? []).reduce((a, h) => a + h.orders, 0);
  const peaks = (day?.hours ?? []).filter((h) => h.is_peak);
  const maxGross = Math.max(0, ...(day?.hours ?? []).map((h) => h.gross_paisa));
  const ok = r.status === 200 && r.data?.days?.length === 1 &&
    sumGross === G && sumOrders === 9 &&
    r.data?.totals?.gross_paisa === G &&
    peaks.length === 1 && peaks[0].gross_paisa === maxGross && maxGross > 0;
  report(ok, "15. Hourly Sales: hours sum == daily gross exactly; exactly one peak hour and it is the maximum bucket",
    `sum=${sumGross} daily=${G} peaks=${peaks.length} peakGross=${peaks[0]?.gross_paisa} max=${maxGross}`);
}
{
  const r = await call(cookieA, "GET", `/api/reports/category-sales?${Q}`);
  const items = await call(cookieA, "GET", `/api/reports/items-sold?${Q}`);
  const subRow = r.data?.categories?.find((c) => c.category_id === subId);
  const parentRow = r.data?.categories?.find((c) => c.category_id === parentId);
  const ok = r.status === 200 &&
    subRow?.own_gross_paisa === subCatGross && subRow?.gross_paisa === subCatGross &&
    parentRow?.own_gross_paisa === parentOwnGross &&
    parentRow?.gross_paisa === parentOwnGross + subCatGross &&
    r.data?.deals?.gross_paisa === 99900 &&
    r.data?.total_gross_paisa === parentOwnGross + subCatGross + 99900 &&
    r.data?.total_gross_paisa === items.data?.total_gross_paisa &&
    r.data?.total_gross_paisa === paidSubtotal &&
    subRow?.share_percent === Math.round((subCatGross * 10000) / (parentOwnGross + subCatGross + 99900)) / 100;
  report(ok, "16. Category Sales: sub own == zinger ledger; parent rollup == own + sub; total == Items Sold total == daily subtotal",
    `sub=${subRow?.own_gross_paisa}/${subCatGross} parentRoll=${parentRow?.gross_paisa} total=${r.data?.total_gross_paisa} itemsSold=${items.data?.total_gross_paisa}`);
}
{
  const r = await call(cookieA, "GET", `/api/reports/discounts?${Q}`);
  const rows = r.data?.rows ?? [];
  const staff = rows.find((x) => x.kind === "rule" && x.name.includes("Staff Meal"));
  const appr = rows.find((x) => x.kind === "rule" && x.name.includes("Manager Special"));
  const manual = rows.find((x) => x.kind === "manual");
  const line = rows.find((x) => x.kind === "line");
  const rowSum = rows.reduce((a, x) => a + x.discount_paisa, 0);
  const ok = r.status === 200 &&
    r.data?.totals?.discount_paisa === D && rowSum === D &&
    r.data?.totals?.orders === 3 &&
    staff?.discount_paisa === 6700 && staff?.orders === 1 &&
    appr?.discount_paisa === 11200 && appr?.approved_orders === 1 &&
    appr?.approvers?.[0]?.name === "Owner A" && appr?.approvers?.[0]?.discount_paisa === 11200 &&
    appr?.percent_of_subtotal === 20 &&
    manual?.discount_paisa === K6_DISCOUNT_TOTAL - 2000 &&
    line?.discount_paisa === 2000;
  report(ok, "17. Discount Report: rows sum == daily discount; staff 6700; approval 11200 by 'Owner A' (20% of subtotal); manual == K6 order-level part; line == 2000",
    `total=${r.data?.totals?.discount_paisa} daily=${D} staff=${staff?.discount_paisa} appr=${appr?.discount_paisa} manual=${manual?.discount_paisa} line=${line?.discount_paisa}`);
}
{
  const r = await call(cookieA, "GET", `/api/reports/tax-collected?${Q}`);
  const g = r.data?.groups?.[0];
  const ok = r.status === 200 && r.data?.groups?.length === 1 &&
    r.data?.total_tax_paisa === T && g?.rate_percent === 18 &&
    (g?.label ?? "").includes("P8 GST");
  report(ok, "18. Tax Collected: single 18% group labelled with the tenant's GST profile; total == daily tax",
    `total=${r.data?.total_tax_paisa} daily=${T} label=${g?.label} taxable=${g?.taxable_paisa}`);
}
{
  const r = await call(cookieA, "GET", `/api/reports/voids-audit?${Q}`);
  const rows = r.data?.rows ?? [];
  const refund = rows.find((x) => x.order_id === K2);
  const vd = rows.find((x) => x.order_id === K4);
  const ok = r.status === 200 && rows.length === 2 &&
    refund?.kind === "refund" && refund?.amount_paisa === 44500 &&
    refund?.approver_name === "Owner A" && refund?.cashier_name === "Owner A" &&
    (refund?.reason_name ?? "").includes("P8 Reason") &&
    vd?.kind === "void" && vd?.amount_paisa === 46800 &&
    vd?.reason_text === "P8 fixture void" &&
    r.data?.totals?.refunds === 1 && r.data?.totals?.refunds_paisa === 44500 &&
    r.data?.totals?.voids === 1 && r.data?.totals?.voids_paisa === 46800;
  report(ok, "19. Voids & Refunds Audit: exactly the fixture's two rows — refund 44500 (reason record, approver Owner A), void 46800 (reason text)",
    `rows=${rows.length} refund=${refund?.amount_paisa} void=${vd?.amount_paisa}`);
}
{
  const r = await call(cookieA, "GET", `/api/reports/kitchen-performance?${Q}`);
  const grillRow = r.data?.stations?.find((s) => s.station_id === grillId);
  const barRow = r.data?.stations?.find((s) => s.station_id === barId);
  const ok = r.status === 200 &&
    grillRow?.acknowledged >= 1 && grillRow?.ready >= 1 &&
    typeof grillRow?.avg_ack_seconds === "number" && grillRow.avg_ack_seconds > 0 &&
    typeof grillRow?.avg_ready_seconds === "number" && grillRow.avg_ready_seconds > grillRow.avg_ack_seconds &&
    barRow?.acknowledged >= 1 &&
    r.data?.totals?.tickets === (r.data?.stations ?? []).reduce((a, s) => a + s.tickets, 0);
  report(ok, "20. Kitchen Performance (pre-backdate): Grill ack+ready averages from real timestamps (ready > ack), Bar acked, totals == station sum",
    `grill ack=${grillRow?.avg_ack_seconds} ready=${grillRow?.avg_ready_seconds} tickets=${grillRow?.tickets} barTickets=${barRow?.tickets}`);
}
{
  // CSV spot checks — the exports carry the same figures.
  const disc = await callText(cookieA, `/api/reports/discounts/export?${Q}`);
  const tax = await callText(cookieA, `/api/reports/tax-collected/export?${Q}`);
  const voids = await callText(cookieA, `/api/reports/voids-audit/export?${Q}`);
  const hourly = await callText(cookieA, `/api/reports/hourly-sales/export?${Q}`);
  const cats = await callText(cookieA, `/api/reports/category-sales/export?${Q}`);
  const kitchenCsv = await callText(cookieA, `/api/reports/kitchen-performance/export?${Q}`);
  const custCsv = await callText(cookieA, `/api/reports/customers/export?${Q}`);
  const ok = disc.text.includes("112.00") && tax.text.includes((T / 100).toFixed(2)) &&
    voids.text.includes("445.00") && hourly.text.includes(TODAY) &&
    cats.text.includes(subName) && kitchenCsv.text.includes(grillName) &&
    custCsv.text.includes("P8 Top Spender") && custCsv.text.includes("1149.00");
  report(ok, "21. CSV exports carry the same figures (discount 112.00, tax total, refund 445.00, today, sub-category, station, top spender 1149.00)",
    `disc=${disc.status} tax=${tax.status} voids=${voids.status} hourly=${hourly.status} cats=${cats.status} kitchen=${kitchenCsv.status} cust=${custCsv.status}`);
}
{
  // Tenant B: the fixture branch is invisible in every new report.
  const h = await call(cookieB, "GET", `/api/reports/hourly-sales?${Q}`);
  const c = await call(cookieB, "GET", `/api/reports/category-sales?${Q}`);
  const v = await call(cookieB, "GET", `/api/reports/voids-audit?${Q}`);
  const k = await call(cookieB, "GET", `/api/reports/kitchen-performance?${Q}`);
  const cu = await call(cookieB, "GET", `/api/reports/customers?${Q}`);
  const ok = h.data?.days?.length === 0 && c.data?.total_gross_paisa === 0 &&
    v.data?.rows?.length === 0 && k.data?.stations?.length === 0 &&
    cu.data?.top?.length === 0;
  report(ok, "22. tenant B: every Phase 8 report is empty for A's fixture branch",
    `hourly=${h.data?.days?.length} cat=${c.data?.total_gross_paisa} voids=${v.data?.rows?.length} kitchen=${k.data?.stations?.length} customers=${cu.data?.top?.length}`);
}

console.log(`RESULT BRANCH_ID=${BRANCH_ID}`);
console.log(`RESULT K1_ID=${K1}`);
console.log(`RESULT K2_ID=${K2}`);
console.log(`RESULT K4_ID=${K4}`);
console.log(`RESULT STALE_TICKET_ID=${staleTicketId}`);
console.log(`RESULT R0_ID=${R0}`);
console.log(`RESULT TOP_ID=${topId}`);
console.log(`RESULT RET_ID=${retId}`);
console.log(`RESULT GRILL_ID=${grillId}`);
console.log(`RESULT BAR_ID=${barId}`);
console.log(`RESULT ZINGER_NAME=${zingerName}`);
console.log(`RESULT DAILY_GROSS_P1=${G}`);
console.log(`RESULT DAILY_TAX_P1=${T}`);
console.log(failures === 0 ? "== PHASE8 HTTP (part 1): ALL PASSED ==" : `== PHASE8 HTTP (part 1): ${failures} FAILED ==`);
process.exit(failures ? 1 : 0);
