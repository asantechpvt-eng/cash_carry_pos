// Phase 4 (Core Reports) HTTP tests against the STAGING app — part 1:
// the fixture day + report assertions. Part 2 (phase4-boundary.mjs)
// runs after the shell backdates two orders across the 04:00 boundary.
//
// Fixture (all in a dedicated per-run branch of tenant A, so the report
// universe is exactly the fixture — no other suite's data can leak in):
//   Session 1 (owner A, float Rs 500):
//     O1 the Rs 602 acceptance sale, cash            -> PAID
//     O2 held -> resumed -> split card/cash          -> PAID
//     O3 approval-discount sale (supervisor PIN)     -> PAID
//     O4 lassi x2, paid cash, then refunded (PIN)    -> REFUNDED
//     O5 zinger, voided unpaid (reason + PIN)        -> VOIDED
//     O6 fries variant + deal, card                  -> PAID
//     then S1 closes blind at expected + Rs 500.
//   Session 2 (cashier 2, float Rs 200, left OPEN):
//     O7 zinger x2, cash                             -> PAID
//     O8/O9 lassi sales (boundary probes, asserted in part 2)
// Every expected figure below is arithmetic from the fixture inputs
// (the same numbers the Phase 2 suite proved the engine produces);
// the shell suite additionally recomputes them from raw SQL.
//
// Usage: node phase4-http.mjs <path-to-combined-test-users.txt>
// Env:   APP_BASE (default http://app_staging:3000)

import { readFileSync } from "node:fs";

const APP_BASE = process.env.APP_BASE || "http://app_staging:3000";
const file = process.argv[2];
if (!file) {
  console.error("usage: node phase4-http.mjs <combined-test-users.txt>");
  process.exit(2);
}
const cfg = {};
for (const line of readFileSync(file, "utf8").split("\n")) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) cfg[m[1]] = m[2];
}
const BRANCH_ID = cfg.P4_BRANCH_ID;
if (!BRANCH_ID) {
  console.log("FAIL  0. P4_BRANCH_ID missing from the combined users file");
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

/** Current / offset trading day (04:00 Asia/Karachi boundary) as YYYY-MM-DD. */
function tradingDay(offsetDays = 0) {
  const shifted = new Date(Date.now() - 4 * 3600 * 1000 + offsetDays * 86400 * 1000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(shifted);
}
const TODAY = tradingDay(0);

const cookieA = await login(cfg.A_EMAIL, cfg.A_PASSWORD);
const cookieB = await login(cfg.B_EMAIL, cfg.B_PASSWORD);
const cookie2 = await login(cfg.C2_EMAIL, cfg.C2_PASSWORD);
if (!cookieA || !cookieB || !cookie2) {
  console.log("FAIL  0. could not log in staging users (A / B / cashier2)");
  process.exit(1);
}

// ---- setup (tenant A) -------------------------------------------------------
const catName = `P4 Mains ${TS}`;
const zingerName = `P4 Zinger ${TS}`;
const lassiName = `P4 Lassi ${TS}`;
const friesName = `P4 Fries ${TS}`;
const dealName = `P4 Deal ${TS}`;
const svcName = `P4 Service ${TS}`;
const cashName = `P4 Cash ${TS}`;
const cardName = `P4 Card ${TS}`;

await call(cookieA, "PUT", "/api/settings/general", { roundingRule: "nearest_rupee" });
{
  const existing = await call(cookieA, "GET", "/api/settings/service-charges");
  for (const c of existing.data?.serviceCharges ?? []) {
    await call(cookieA, "DELETE", `/api/settings/service-charges/${c.id}`);
  }
}
const gst = await call(cookieA, "POST", "/api/settings/tax-profiles", {
  name: `P4 GST ${TS}`, ratePercent: 18, isDefault: true,
});
const gstId = gst.data?.taxProfile?.id;
const cat = await call(cookieA, "POST", "/api/menu/categories", { name: catName });
const catId = cat.data?.category?.id;
const zinger = await call(cookieA, "POST", "/api/menu/items", {
  name: zingerName, price: "380", categoryId: catId, taxProfileId: gstId,
});
const lassi = await call(cookieA, "POST", "/api/menu/items", {
  name: lassiName, price: "180", categoryId: catId, taxProfileId: gstId,
});
const fries = await call(cookieA, "POST", "/api/menu/items", {
  name: friesName, price: "250", categoryId: catId, taxProfileId: gstId,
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
  name: svcName, type: "fixed", valuePaisa: 1700, appliesTo: "all",
});
const cash = await call(cookieA, "POST", "/api/settings/payment-methods", { name: cashName, type: "cash" });
const card = await call(cookieA, "POST", "/api/settings/payment-methods", { name: cardName, type: "card" });
const cashId = cash.data?.paymentMethod?.id;
const cardId = card.data?.paymentMethod?.id;
const reason = await call(cookieA, "POST", "/api/menu/discount-reasons", { name: `P4 Reason ${TS}` });
const reasonId = reason.data?.reason?.id;
const staffRule = await call(cookieA, "POST", "/api/menu/discount-rules", {
  name: `P4 Staff Meal ${TS}`, type: "percent", valuePercent: 12, requiresApproval: false, reasonId,
});
const approvalRule = await call(cookieA, "POST", "/api/menu/discount-rules", {
  name: `P4 Manager Special ${TS}`, type: "percent", valuePercent: 20, requiresApproval: true, reasonId,
});
const staffRuleId = staffRule.data?.rule?.id;
const approvalRuleId = approvalRule.data?.rule?.id;
const setupOk = Boolean(gstId && catId && zingerId && lassiId && friesId && friesLargeId && dealId && cashId && cardId && reasonId && staffRuleId && approvalRuleId);
report(setupOk, "0. setup: GST 18, category/items/variant/deal, Rs 17 service, cash/card, discount rules",
  `gst=${gst.status} fries=${fries.status} deal=${deal.status} rules=${staffRule.status}/${approvalRule.status}`);
if (!setupOk) process.exit(1);

// ---- 1. unauthenticated -> 401 on every report endpoint ----------------------
{
  const paths = [
    "/api/reports/sessions",
    "/api/reports/daily-sales",
    "/api/reports/payment-modes",
    "/api/reports/items-sold",
    "/api/reports/cashiers",
    `/api/reports/z-report?sessionId=${BRANCH_ID}`,
    "/api/reports/daily-sales/export",
  ];
  const statuses = [];
  for (const p of paths) statuses.push((await call(null, "GET", p)).status);
  report(statuses.every((s) => s === 401), "1. unauthenticated report endpoints are all 401", statuses.join(","));
}

// ---- 2. sessions -------------------------------------------------------------
const s1 = await call(cookieA, "POST", "/api/till/sessions", { branchId: BRANCH_ID, openingFloatPaisa: 50000 });
const S1 = s1.data?.session?.id;
const s2 = await call(cookie2, "POST", "/api/till/sessions", { branchId: BRANCH_ID, openingFloatPaisa: 20000 });
const S2 = s2.data?.session?.id;
report(s1.status === 201 && s2.status === 201 && S1 && S2 && S1 !== S2,
  "2. two cashiers open sessions in the fixture branch", `s1=${s1.status} s2=${s2.status}`);
if (!S1 || !S2) process.exit(1);

async function makeOrder(cookie, sessionId, body) {
  const r = await call(cookie, "POST", "/api/till/orders", {
    branchId: BRANCH_ID, tillSessionId: sessionId, type: "takeaway", ...body,
  });
  return r;
}
async function pay(cookie, orderId, payments) {
  return call(cookie, "POST", `/api/till/orders/${orderId}/pay`, { payments });
}
const cart = [{ itemId: zingerId, qty: 1 }, { itemId: lassiId, qty: 1 }];

// ---- 3..8. the fixture sales ---------------------------------------------------
let O1, O2, O3, O4, O6, O7;
{
  const r = await makeOrder(cookieA, S1, { lines: cart, discountRuleId: staffRuleId, expectedTotalPaisa: 60200 });
  O1 = r.data?.order?.id;
  const p = await pay(cookieA, O1, [{ paymentMethodId: cashId, amountPaisa: 60200, tenderedPaisa: 100000 }]);
  report(r.status === 201 && p.status === 200 && p.data?.order?.status === "paid" && p.data?.change_paisa === 39800,
    "3. O1 acceptance sale paid (60200, change 39800)", `create=${r.status} pay=${p.status}`);
}
{
  const r = await makeOrder(cookieA, S1, { lines: [{ itemId: zingerId, qty: 1 }], status: "held" });
  O2 = r.data?.order?.id;
  const resumed = await call(cookieA, "POST", `/api/till/orders/${O2}/resume`);
  const p = await pay(cookieA, O2, [
    { paymentMethodId: cardId, amountPaisa: 20000, tenderedPaisa: 20000 },
    { paymentMethodId: cashId, amountPaisa: 26800, tenderedPaisa: 30000 },
  ]);
  report(r.status === 201 && resumed.data?.order?.status === "open" && p.status === 200 && p.data?.change_paisa === 3200,
    "4. O2 held -> resumed -> split paid (46800, change 3200)", `create=${r.status} pay=${p.status}`);
}
{
  const r = await makeOrder(cookieA, S1, { lines: cart, discountRuleId: approvalRuleId, approvalPin: cfg.A_PIN });
  O3 = r.data?.order?.id;
  const o = r.data?.order;
  const p = await pay(cookieA, O3, [{ paymentMethodId: cashId, amountPaisa: 54900, tenderedPaisa: 54900 }]);
  report(r.status === 201 && o?.grand_total_paisa === 54900 && o?.discount_total_paisa === 11200 && Boolean(o?.discount_approved_by) && p.status === 200,
    "5. O3 approval-discount sale paid (54900, discount 11200, approver recorded)", `create=${r.status} pay=${p.status}`);
}
{
  const r = await makeOrder(cookieA, S1, { lines: [{ itemId: lassiId, qty: 2 }], expectedTotalPaisa: 44500 });
  O4 = r.data?.order?.id;
  const p = await pay(cookieA, O4, [{ paymentMethodId: cashId, amountPaisa: 44500, tenderedPaisa: 44500 }]);
  const refund = await call(cookieA, "POST", `/api/till/orders/${O4}/void`, { reasonId, approvalPin: cfg.A_PIN });
  report(r.status === 201 && p.status === 200 && refund.status === 200 && refund.data?.order?.status === "refunded",
    "6. O4 paid cash 44500 then refunded with supervisor PIN", `create=${r.status} pay=${p.status} refund=${refund.status}`);
}
{
  const r = await makeOrder(cookieA, S1, { lines: [{ itemId: zingerId, qty: 1 }] });
  const oid = r.data?.order?.id;
  const v = await call(cookieA, "POST", `/api/till/orders/${oid}/void`, { reasonText: "P4 fixture void", approvalPin: cfg.A_PIN });
  report(r.status === 201 && v.status === 200 && v.data?.order?.status === "voided",
    "7. O5 unpaid order voided with reason + PIN", `create=${r.status} void=${v.status}`);
}
{
  const r = await makeOrder(cookieA, S1, {
    lines: [
      { itemId: friesId, variantId: friesLargeId, qty: 2 },
      { dealId, qty: 1 },
    ],
    expectedTotalPaisa: 190700,
  });
  O6 = r.data?.order?.id;
  const p = await pay(cookieA, O6, [{ paymentMethodId: cardId, amountPaisa: 190700, tenderedPaisa: 190700 }]);
  report(r.status === 201 && p.status === 200 && p.data?.order?.status === "paid",
    "8. O6 fries(Large) x2 + deal paid by card (190700)", `create=${r.status} pay=${p.status} total=${r.data?.order?.grand_total_paisa}`);
}
{
  const r = await makeOrder(cookie2, S2, { lines: [{ itemId: zingerId, qty: 2 }], expectedTotalPaisa: 91700 });
  O7 = r.data?.order?.id;
  const p = await pay(cookie2, O7, [{ paymentMethodId: cashId, amountPaisa: 91700, tenderedPaisa: 91700 }]);
  report(r.status === 201 && p.status === 200, "9. O7 cashier 2 sells zinger x2 (91700)", `create=${r.status} pay=${p.status}`);
}

// ---- 10. live Z for the still-open session 2 ----------------------------------
{
  const r = await call(cookieA, "GET", `/api/reports/z-report?sessionId=${S2}`);
  const z = r.data?.z;
  const ok = r.status === 200 && z?.session?.status === "open" &&
    z?.session?.expected_paisa === 111700 && z?.session?.blind_count_paisa === null &&
    z?.session?.variance_paisa === null && z?.figures?.gross_paisa === 91700 &&
    z?.figures?.orders_paid === 1;
  report(ok, "10. Z (open session): live expected = float 20000 + cash 91700 = 111700, no blind/variance yet",
    `status=${r.status} expected=${z?.session?.expected_paisa} gross=${z?.figures?.gross_paisa}`);
}

// ---- 11. close session 1 blind at expected + 500 --------------------------------
{
  const detail = await call(cookieA, "GET", `/api/till/sessions/${S1}`);
  const expected = detail.data?.summary?.expected_paisa;
  const close = await call(cookieA, "POST", `/api/till/sessions/${S1}/close`, { blindCountPaisa: expected + 500 });
  const cs = close.data?.session;
  report(expected === 191900 && close.status === 200 && cs?.expected_paisa === 191900 &&
    cs?.blind_count_paisa === 192400 && cs?.variance_paisa === 500,
    "11. S1 blind close: expected 191900 (float + cash), variance +500 recorded",
    `expected=${expected} close=${close.status} variance=${cs?.variance_paisa}`);
}

// ---- 12. Z-report for closed session 1: every figure -----------------------------
{
  const r = await call(cookieA, "GET", `/api/reports/z-report?sessionId=${S1}`);
  const z = r.data?.z;
  const f = z?.figures;
  const cashRow = f?.payments_by_method?.find((m) => m.name === cashName);
  const cardRow = f?.payments_by_method?.find((m) => m.name === cardName);
  const ok = r.status === 200 &&
    z?.session?.status === "closed" && z?.session?.expected_paisa === 191900 &&
    z?.session?.blind_count_paisa === 192400 && z?.session?.variance_paisa === 500 &&
    f?.orders_paid === 4 && f?.orders_voided === 1 &&
    f?.subtotal_paisa === 309900 && f?.discount_paisa === 17900 &&
    f?.service_paisa === 6800 && f?.tax_paisa === 53800 && f?.gross_paisa === 352600 &&
    f?.refunds_paisa === 44500 && f?.refunds_count === 1 && f?.voids_count === 1 &&
    f?.cash_paisa === 141900 &&
    cashRow?.amount_paisa === 141900 && cashRow?.payments === 3 &&
    cardRow?.amount_paisa === 210700 && cardRow?.payments === 2 &&
    f?.service_breakdown?.length === 1 && f?.service_breakdown?.[0]?.name === svcName &&
    f?.service_breakdown?.[0]?.amount_paisa === 6800 &&
    f?.tax_breakdown?.length === 1 && f?.tax_breakdown?.[0]?.rate_percent === 18 &&
    f?.tax_breakdown?.[0]?.tax_paisa === 53800 && f?.tax_breakdown?.[0]?.taxable_paisa === 298800 &&
    (f?.tax_breakdown?.[0]?.label ?? "").includes("GST");
  report(ok, "12. Z (closed S1): gross 352600 = 309900 - 17900 + 6800 + 53800; stored close figures; tenant charge/tax names",
    `gross=${f?.gross_paisa} cash=${f?.cash_paisa} tax=${JSON.stringify(f?.tax_breakdown)} svc=${JSON.stringify(f?.service_breakdown)}`);
}

// ---- 13. daily sales (fixture branch, today) --------------------------------------
{
  const r = await call(cookieA, "GET", `/api/reports/daily-sales?branchId=${BRANCH_ID}&from=${TODAY}&to=${TODAY}`);
  const day = r.data?.days?.[0];
  const t = day?.totals;
  const ok = r.status === 200 && r.data?.days?.length === 1 && day?.trading_day === TODAY &&
    t?.orders === 5 && t?.subtotal_paisa === 385900 && t?.discount_paisa === 17900 &&
    t?.service_paisa === 8500 && t?.tax_paisa === 67800 && t?.gross_paisa === 444300 &&
    t?.refunds_paisa === 44500 && t?.refunds_count === 1 && t?.net_paisa === 399800 &&
    t?.avg_bill_paisa === 88860 &&
    day?.branches?.length === 1 && day?.branches?.[0]?.figures?.gross_paisa === 444300;
  report(ok, "13. Daily Sales: 5 orders, gross 444300, refunds out of gross (net 399800), avg 88860",
    `days=${r.data?.days?.length} gross=${t?.gross_paisa} tax=${t?.tax_paisa} avg=${t?.avg_bill_paisa}`);
}

// ---- 14. payment modes ---------------------------------------------------------------
{
  const r = await call(cookieA, "GET", `/api/reports/payment-modes?branchId=${BRANCH_ID}&from=${TODAY}&to=${TODAY}`);
  const cashRow = r.data?.modes?.find((m) => m.name === cashName);
  const cardRow = r.data?.modes?.find((m) => m.name === cardName);
  const ok = r.status === 200 && r.data?.total_paisa === 444300 &&
    cashRow?.payments === 4 && cashRow?.amount_paisa === 233600 && cashRow?.refunds_paisa === 44500 &&
    cashRow?.share_percent === 52.58 &&
    cardRow?.payments === 2 && cardRow?.amount_paisa === 210700 && cardRow?.refunds_paisa === 0 &&
    r.data?.refunds_total_paisa === 44500;
  report(ok, "14. Payment Modes: cash 233600 x4 (refunds 44500), card 210700 x2, total == daily gross",
    `total=${r.data?.total_paisa} cash=${cashRow?.amount_paisa}/${cashRow?.share_percent}% card=${cardRow?.amount_paisa}`);
}

// ---- 15. items sold ----------------------------------------------------------------------
{
  const r = await call(cookieA, "GET", `/api/reports/items-sold?branchId=${BRANCH_ID}&from=${TODAY}&to=${TODAY}`);
  const items = r.data?.items ?? [];
  const zingerRow = items.find((i) => i.identity === zingerName);
  const friesRow = items.find((i) => i.identity === `${friesName} (Large)`);
  const dealRow = items.find((i) => i.identity === dealName);
  const lassiRow = items.find((i) => i.identity === lassiName);
  const mains = r.data?.categories?.find((c) => c.category === catName);
  const deals = r.data?.categories?.find((c) => c.category === "Deals");
  const ok = r.status === 200 &&
    zingerRow?.qty === 5 && zingerRow?.gross_paisa === 190000 &&
    friesRow?.qty === 2 && friesRow?.gross_paisa === 60000 &&
    dealRow?.qty === 1 && dealRow?.gross_paisa === 99900 && dealRow?.category === "Deals" &&
    lassiRow?.qty === 2 && lassiRow?.gross_paisa === 36000 &&
    mains?.qty === 9 && mains?.gross_paisa === 286000 &&
    deals?.qty === 1 && deals?.gross_paisa === 99900 &&
    r.data?.total_gross_paisa === 385900 && items[0]?.identity === zingerName;
  report(ok, "15. Items Sold: zinger x5 on top, variant identity, deal under 'Deals', category rollup; total == daily subtotal",
    `zinger=${zingerRow?.qty}/${zingerRow?.gross_paisa} fries=${friesRow?.gross_paisa} total=${r.data?.total_gross_paisa}`);
}

// ---- 16. sales by cashier -------------------------------------------------------------------
{
  const r = await call(cookieA, "GET", `/api/reports/cashiers?branchId=${BRANCH_ID}&from=${TODAY}&to=${TODAY}`);
  const owner = r.data?.cashiers?.find((c) => c.name === "Owner A");
  const two = r.data?.cashiers?.find((c) => c.name === "P4 Cashier Two");
  const ok = r.status === 200 &&
    owner?.orders === 4 && owner?.gross_paisa === 352600 && owner?.avg_bill_paisa === 88150 &&
    owner?.refunds_count === 1 && owner?.sessions === 1 &&
    two?.orders === 1 && two?.gross_paisa === 91700 && two?.sessions === 1 && two?.refunds_count === 0;
  report(ok, "16. Cashiers: owner 4 orders/352600/1 refund vs cashier 2: 1 order/91700 — exactly separated",
    `owner=${owner?.gross_paisa} two=${two?.gross_paisa}`);
}

// ---- 17. CSV exports carry the same figures ----------------------------------------------------
{
  const q = `branchId=${BRANCH_ID}&from=${TODAY}&to=${TODAY}`;
  const daily = await callText(cookieA, `/api/reports/daily-sales/export?${q}`);
  const dailyLine = daily.text.split("\n").find((l) => l.startsWith(`${TODAY},All branches,`));
  const df = dailyLine?.split(",") ?? [];
  const modes = await callText(cookieA, `/api/reports/payment-modes/export?${q}`);
  const cashLine = modes.text.split("\n").find((l) => l.startsWith(`${cashName},`));
  const totalLine = modes.text.split("\n").find((l) => l.startsWith("TOTAL,"));
  const itemsCsv = await callText(cookieA, `/api/reports/items-sold/export?${q}`);
  const zingerLine = itemsCsv.text.split("\n").find((l) => l.startsWith(`${zingerName},`));
  const cashiersCsv = await callText(cookieA, `/api/reports/cashiers/export?${q}`);
  const ownerLine = cashiersCsv.text.split("\n").find((l) => l.startsWith("Owner A,"));
  const ok = daily.status === 200 && df[2] === "5" && df[7] === "4443.00" && df[8] === "445.00" && df[11] === "888.60" &&
    cashLine?.includes("2336.00") && cashLine?.includes("445.00") &&
    totalLine?.includes("4443.00") &&
    zingerLine?.includes(",5,1900.00,") &&
    ownerLine?.includes("3526.00");
  report(ok, "17. CSV exports match the API figures (daily gross 4443.00, cash 2336.00, zinger 1900.00, owner 3526.00)",
    `daily=${dailyLine ?? "missing"} | cash=${cashLine ?? "missing"}`);
}

// ---- 18. tenant B sees empty reports --------------------------------------------------------------
{
  const q = `branchId=${BRANCH_ID}&from=${TODAY}&to=${TODAY}`;
  const dB = await call(cookieB, "GET", `/api/reports/daily-sales?${q}`);
  const mB = await call(cookieB, "GET", `/api/reports/payment-modes?${q}`);
  const iB = await call(cookieB, "GET", `/api/reports/items-sold?${q}`);
  const cB = await call(cookieB, "GET", `/api/reports/cashiers?${q}`);
  const zB = await call(cookieB, "GET", `/api/reports/z-report?sessionId=${S1}`);
  const sB = await call(cookieB, "GET", `/api/reports/sessions?branchId=${BRANCH_ID}`);
  const ok = dB.data?.days?.length === 0 && mB.data?.modes?.length === 0 && mB.data?.total_paisa === 0 &&
    iB.data?.items?.length === 0 && iB.data?.total_gross_paisa === 0 &&
    cB.data?.cashiers?.length === 0 && zB.status === 404 && sB.data?.sessions?.length === 0;
  report(ok, "18. tenant B: every report empty/zero for A's branch; A's Z-report is 404",
    `days=${dB.data?.days?.length} modes=${mB.data?.modes?.length} z=${zB.status} sessions=${sB.data?.sessions?.length}`);
}

// ---- 19. boundary probes (asserted in part 2 after SQL backdating) ----------------------------------
{
  const mk = async () => {
    const r = await makeOrder(cookie2, S2, { lines: [{ itemId: lassiId, qty: 1 }], expectedTotalPaisa: 23200 });
    const id = r.data?.order?.id;
    const p = await pay(cookie2, id, [{ paymentMethodId: cashId, amountPaisa: 23200, tenderedPaisa: 23200 }]);
    return { id, ok: r.status === 201 && p.status === 200 };
  };
  const o8 = await mk();
  const o9 = await mk();
  report(o8.ok && o9.ok, "19. boundary probe orders O8/O9 paid in session 2 (23200 each)",
    `o8=${o8.id} o9=${o9.id}`);
  console.log(`RESULT O8_ID=${o8.id}`);
  console.log(`RESULT O9_ID=${o9.id}`);
}
console.log(`RESULT S1_ID=${S1}`);
console.log(`RESULT S2_ID=${S2}`);
console.log(`RESULT ZINGER_NAME=${zingerName}`);
console.log(failures === 0 ? "== PHASE4 HTTP (part 1): ALL PASSED ==" : `== PHASE4 HTTP (part 1): ${failures} FAILED ==`);
process.exit(failures ? 1 : 0);
