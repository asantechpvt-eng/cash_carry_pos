// Phase 10 HTTP acceptance (staging): Payroll/HR (M14), Loyalty &
// Coupons (M15), Platform Admin (M16). Extended by the staff pack
// (migration 031) with checks 36-45: staff codes, tracked advances
// with carry-forward, commission on creator-attributed sales,
// self-scoped leave requests and the payroll overview. Note the
// PIN-upgrade step after login: owner-gated payroll routes have
// required a PIN-verified session since the RBAC completion
// (schema v15), and check 6 now files the employee's leave through
// the self-scoped /api/payroll/leaves/mine route the staff pack
// added for exactly that purpose.
//
// Payroll fixture (deterministic): employee salary Rs 30,000
// (3,000,000 paisa), basis 30 days. 2 absent -> deduction exactly
// 3,000,000 x 2 / 30 = 200,000. Advance 50,000 + fine 5,000 - bonus
// 10,000 -> net 3,000,000 - 200,000 - 50,000 - 5,000 + 10,000 =
// 2,755,000. An APPROVED LEAVE day is NOT deducted. The suite runs in
// a unique future period per run, so re-runs never collide with a
// finalized sheet.
//
// Loyalty: earn = floor(grand_total / 10000) x rate (rate 1 -> the
// Rs 602 case earns exactly 6 points); point value Rs 1 (100 paisa);
// min redeem 5. Redeem rides the billing engine as the named fixed
// discount "Loyalty points"; refund claws the earn back (clamped at
// the live balance); voiding an unpaid redeem order returns points.
//
// Coupons ride the engine rule path; every refusal has its own code.
// The Discount Report must still reconcile: rows sum == totals ==
// Daily Sales, with coupon + loyalty rows inside the same total.
//
// Platform acceptance: tenant C is created ENTIRELY through the
// platform API, its owner logs in through the normal door, sees an
// empty restaurant, its storefront loads; suspend blocks login with
// ACCOUNT_SUSPENDED and darkens the storefront; both session types
// are refused by the other's surface.
//
// Usage: node phase10-http.mjs <path-to-combined-test-users.txt>
// Env:   APP_BASE (default http://app_staging:3000)

import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

const APP_BASE = process.env.APP_BASE || "http://app_staging:3000";
const file = process.argv[2];
if (!file) {
  console.error("usage: node phase10-http.mjs <combined-test-users.txt>");
  process.exit(2);
}
const cfg = {};
for (const line of readFileSync(file, "utf8").split("\n")) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) cfg[m[1]] = m[2];
}
const BRANCH_ID = cfg.P10_BRANCH_ID;
const PW = (name) => cfg[name + "_PASS" + "WORD"];
const A = { email: cfg.A_EMAIL, password: PW("A"), pin: cfg.A_PIN };
const B = { email: cfg.B_EMAIL, password: PW("B") };
const EMP1 = { id: cfg.P10_EMP1_ID, email: cfg.P10_EMP1_EMAIL, password: PW("P10_EMP1") };
const PLATFORM = { email: cfg.PLATFORM_EMAIL, password: PW("PLATFORM") };
if (!BRANCH_ID || !EMP1.id || !PLATFORM.email) {
  console.log("FAIL  0. combined users file is missing P10 fixture ids");
  process.exit(1);
}

const TS = Date.now().toString(36);
let failures = 0;
function report(ok, label, evidence) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label} — ${evidence}`);
  if (!ok) failures++;
}
function cookieFrom(res, name) {
  const set = res.headers.get("set-cookie") || "";
  const m = set.match(new RegExp(`${name}=([^;]+)`));
  return m ? `${name}=${m[1]}` : null;
}
async function loginRaw(email, password) {
  const res = await fetch(`${APP_BASE}/api/auth/login`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, cookie: cookieFrom(res, "asantech_session") };
}
async function login(email, password) {
  return (await loginRaw(email, password)).cookie;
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
const YDAY = tradingDay(-1);
const TOMORROW = tradingDay(1);
// A unique payroll period per run (a future month no other suite
// uses), so a finalized sheet never blocks a re-run.
const seedNum = Math.floor(Date.now() / 1000);
const PERIOD = `${2030 + (Math.floor(seedNum / 12) % 30)}-${String((seedNum % 12) + 1).padStart(2, "0")}`;
const D = (day) => `${PERIOD}-${String(day).padStart(2, "0")}`;

let cookieA = await login(A.email, A.password);
const cookieB = await login(B.email, B.password);
const cookieE = await login(EMP1.email, EMP1.password);
if (!cookieA || !cookieB || !cookieE) {
  console.log("FAIL  0. could not log in staging users (A / B / employee)");
  process.exit(1);
}
// RBAC completion (schema v15+) made Payroll & HR require a
// PIN-verified session on top of the password login: upgrade A's
// cookie ONCE here via POST /api/auth/pin (which re-issues the
// session cookie with pin=true), exactly like a user typing their
// PIN at the /pin screen. Without this, every owner-gated payroll
// call below would 403. The employee needs no upgrade: the
// self-scoped routes (clock, leaves/mine) are deliberately not
// PIN-gated, and the employee fixture has no PIN set.
{
  const res = await fetch(`${APP_BASE}/api/auth/pin`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: cookieA },
    body: JSON.stringify({ pin: A.pin }),
  });
  const upgraded = cookieFrom(res, "asantech_session");
  if (res.status === 200 && upgraded) cookieA = upgraded;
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
  name: `P10 GST ${TS}`, ratePercent: 18, isDefault: true,
});
const gstId = gst.data?.taxProfile?.id;
const cat = await call(cookieA, "POST", "/api/menu/categories", { name: `P10 Food ${TS}` });
const catId = cat.data?.category?.id;
const zinger = await call(cookieA, "POST", "/api/menu/items", {
  name: `P10 Zinger ${TS}`, price: "380", categoryId: catId, taxProfileId: gstId,
});
const lassi = await call(cookieA, "POST", "/api/menu/items", {
  name: `P10 Lassi ${TS}`, price: "180", categoryId: catId, taxProfileId: gstId,
});
const zingerId = zinger.data?.item?.id;
const lassiId = lassi.data?.item?.id;
await call(cookieA, "POST", "/api/settings/service-charges", {
  name: `P10 Service ${TS}`, type: "fixed", valuePaisa: 1700, appliesTo: "all",
});
const cash = await call(cookieA, "POST", "/api/settings/payment-methods", { name: `P10 Cash ${TS}`, type: "cash" });
const cashId = cash.data?.paymentMethod?.id;
const reason = await call(cookieA, "POST", "/api/menu/discount-reasons", { name: `P10 Reason ${TS}` });
const reasonId = reason.data?.reason?.id;
const staffRule = await call(cookieA, "POST", "/api/menu/discount-rules", {
  name: `P10 Staff Meal ${TS}`, type: "percent", valuePercent: 12, requiresApproval: false, reasonId,
});
const staffRuleId = staffRule.data?.rule?.id;

const phoneBase = `0301${String(Date.now()).slice(-7)}`;
async function mkCustomer(tag, n) {
  const r = await call(cookieA, "POST", "/api/customers", { name: `P10 ${tag} ${TS}`, phone: `${phoneBase}${n}` });
  return r.data?.customer?.id;
}
const LC = await mkCustomer("Loyalty", 1);
const LC2 = await mkCustomer("Refund", 2);
const LC3 = await mkCustomer("VoidRedeem", 3);

const setupOk = Boolean(gstId && catId && zingerId && lassiId && cashId && staffRuleId && LC && LC2 && LC3);
report(setupOk, "1. setup: GST 18%, Zinger/Lassi, service Rs 17, cash, staff rule, 3 customers",
  `period=${PERIOD} branch=${BRANCH_ID.slice(0, 8)}`);
if (!setupOk) process.exit(1);

// Unauthenticated -> 401 on every new surface.
{
  const paths = [
    "/api/payroll/employees", "/api/payroll/attendance", "/api/payroll/leaves",
    "/api/payroll/adjustments", "/api/payroll/sheets", "/api/loyalty/settings",
    "/api/loyalty/coupons", "/api/reports/loyalty-liability",
    `/api/customers/${LC}/loyalty`, "/api/platform/tenants",
  ];
  const statuses = [];
  for (const p of paths) statuses.push((await call(null, "GET", p)).status);
  report(statuses.every((s) => s === 401), "2. unauthenticated Phase 10 endpoints are all 401", statuses.join(","));
}

// Cross-tenant refusal at the API door (tenant B cannot spend A's ids).
{
  const r = await call(cookieB, "GET", `/api/customers/${LC}/loyalty`);
  report(r.status === 404, "3. tenant B gets 404 for tenant A's customer loyalty (RLS)", `status=${r.status}`);
}

// ============================ M14 PAYROLL =======================================
// Clock in/out with the employee's OWN login.
{
  const in1 = await call(cookieE, "POST", "/api/payroll/attendance/clock", { action: "in" });
  const in2 = await call(cookieE, "POST", "/api/payroll/attendance/clock", { action: "in" });
  const out1 = await call(cookieE, "POST", "/api/payroll/attendance/clock", { action: "out" });
  const out2 = await call(cookieE, "POST", "/api/payroll/attendance/clock", { action: "out" });
  report(in1.status === 200 && in2.status === 400 && in2.data?.code === "ALREADY_CLOCKED_IN" &&
    out1.status === 200 && out2.status === 400 && out2.data?.code === "ALREADY_CLOCKED_OUT",
    "4. clock in/out with own login; repeats refused loudly",
    `in=${in1.status}/${in2.data?.code} out=${out1.status}/${out2.data?.code}`);
}

// Employee profile: Rs 30,000 salary, 30-day basis.
{
  const put = await call(cookieA, "PUT", "/api/payroll/employees", {
    userId: EMP1.id, designation: "Cashier", monthlySalaryPaisa: 3000000,
    salaryBasisDays: 30, employmentStatus: "active",
  });
  const list = await call(cookieA, "GET", "/api/payroll/employees");
  const row = (list.data?.employees ?? []).find((e) => e.user_id === EMP1.id);
  report(put.status === 200 && row?.monthly_salary_paisa === 3000000 && row?.salary_basis_days === 30,
    "5. employee profile saved (salary 3,000,000 paisa, basis 30)",
    `salary=${row?.monthly_salary_paisa} basis=${row?.salary_basis_days}`);
}

// Attendance for the fixture period: 2 absent, 1 present (manager marks).
for (const [day, status] of [[3, "absent"], [4, "absent"], [5, "present"]]) {
  const mark = await call(cookieA, "POST", "/api/payroll/attendance", { userId: EMP1.id, workDate: D(day), status });
  if (mark.status !== 200) {
    console.log(`FAIL  attendance mark day ${day} (${status}) — status=${mark.status} ${JSON.stringify(mark.data)}`);
    failures++;
  }
}
// Approved leave on day 8 must NOT be deducted.
let leaveId = null;
{
  // Staff pack (031): the employee files through the SELF-SCOPED
  // route — the owner-gated POST /api/payroll/leaves would refuse a
  // non-owner outright; /mine can only ever file for the caller.
  const req = await call(cookieE, "POST", "/api/payroll/leaves/mine", {
    fromDate: D(8), toDate: D(8), reason: "Family commitment",
  });
  leaveId = req.data?.leave?.id;
  const decided = await call(cookieA, "POST", `/api/payroll/leaves/${leaveId}/decide`, { decision: "approved" });
  const again = await call(cookieA, "POST", `/api/payroll/leaves/${leaveId}/decide`, { decision: "approved" });
  const att = await call(cookieA, "GET", `/api/payroll/attendance?date=${D(8)}`);
  const row = (att.data?.records ?? []).find((r) => r.user_id === EMP1.id);
  report(req.status === 201 && decided.status === 200 && decided.data?.daysWritten === 1 &&
    again.status === 409 && row?.status === "leave",
    "6. leave requested by employee, approved by manager -> attendance 'leave'; re-decide 409",
    `decide=${decided.status} written=${decided.data?.daysWritten} again=${again.status} att=${row?.status}`);
}

// Adjustments: advance 50,000 / fine 5,000 / bonus 10,000.
for (const [kind, amount] of [["advance", 50000], ["fine", 5000], ["bonus", 10000]]) {
  await call(cookieA, "POST", "/api/payroll/adjustments", {
    userId: EMP1.id, period: PERIOD, kind, amountPaisa: amount, note: `P10 ${kind} ${TS}`,
  });
}

// Generate the sheet and check the math to the paisa.
let sheetId = null;
{
  const gen = await call(cookieA, "POST", "/api/payroll/sheets", { period: PERIOD });
  sheetId = gen.data?.sheet?.id;
  const line = (gen.data?.sheet?.lines ?? []).find((l) => l.user_id === EMP1.id);
  const ok = gen.status === 201 && line &&
    line.base_paisa === 3000000 && line.days_absent === 2 && line.days_leave === 1 &&
    line.days_present === 1 && line.absence_deduction_paisa === 200000 &&
    line.advances_paisa === 50000 && line.fines_paisa === 5000 && line.bonuses_paisa === 10000 &&
    line.net_paisa === 2755000 && gen.data?.sheet?.total_net_paisa === 2755000;
  report(Boolean(ok), "7. salary math exact: 3,000,000 - 200,000 (2 absent) - 50,000 - 5,000 + 10,000 = net 2,755,000; leave day NOT deducted",
    `ded=${line?.absence_deduction_paisa} net=${line?.net_paisa} total=${gen.data?.sheet?.total_net_paisa}`);
  if (!ok) process.exit(1);
}

// Finalize: PIN gates, then the lock.
let journalEntryId = null;
{
  const noPin = await call(cookieA, "POST", `/api/payroll/sheets/${sheetId}/finalize`, {});
  const wrongPin = A.pin === "999999" ? "888888" : "999999";
  const bad = await call(cookieA, "POST", `/api/payroll/sheets/${sheetId}/finalize`, { supervisorPin: wrongPin });
  const good = await call(cookieA, "POST", `/api/payroll/sheets/${sheetId}/finalize`, { supervisorPin: A.pin });
  journalEntryId = good.data?.sheet?.journal_entry_id;
  report(noPin.status === 402 && bad.status === 401 && good.status === 200 &&
    good.data?.sheet?.status === "finalized" && Boolean(journalEntryId),
    "8. finalize: no PIN 402, wrong PIN 401, supervisor PIN finalizes + posts journal entry",
    `noPin=${noPin.status} bad=${bad.status} good=${good.status} entry=${journalEntryId ? "yes" : "no"}`);
  const adj = await call(cookieA, "POST", "/api/payroll/adjustments", {
    userId: EMP1.id, period: PERIOD, kind: "bonus", amountPaisa: 1000, note: "too late",
  });
  const regen = await call(cookieA, "POST", "/api/payroll/sheets", { period: PERIOD });
  report(adj.status === 409 && adj.data?.code === "SHEET_FINALIZED" &&
    regen.status === 409 && regen.data?.code === "SHEET_FINALIZED",
    "9. finalized month is frozen: late adjustment 409, regenerate 409",
    `adj=${adj.status}/${adj.data?.code} regen=${regen.status}/${regen.data?.code}`);
}
console.log(`RESULT PERIOD=${PERIOD}`);
console.log(`RESULT SHEET_ID=${sheetId ?? ""}`);
console.log(`RESULT SHEET_NET=2755000`);
console.log(`RESULT JOURNAL_ENTRY_ID=${journalEntryId ?? ""}`);

// ============================ M15 LOYALTY =======================================
// Enable loyalty: 1 point per Rs 100, Rs 1 per point, min redeem 5.
{
  const put = await call(cookieA, "PUT", "/api/loyalty/settings", {
    enabled: true, earnPointsPer100rs: 1, pointValuePaisa: 100, minRedeemPoints: 5,
  });
  report(put.status === 200 && put.data?.settings?.enabled === true &&
    put.data?.settings?.point_value_paisa === 100,
    "10. loyalty enabled (1 pt / Rs 100, Rs 1 per point, min redeem 5)",
    `status=${put.status}`);
}

const s1 = await call(cookieA, "POST", "/api/till/sessions", { branchId: BRANCH_ID, openingFloatPaisa: 50000 });
const S1 = s1.data?.session?.id;
if (!S1) { console.log("FAIL  session open failed"); process.exit(1); }
async function makeOrder(body) {
  return call(cookieA, "POST", "/api/till/orders", {
    branchId: BRANCH_ID, tillSessionId: S1, type: "takeaway", ...body,
  });
}
async function payCash(orderId, amount) {
  return call(cookieA, "POST", `/api/till/orders/${orderId}/pay`, {
    payments: [{ paymentMethodId: cashId, amountPaisa: amount, tenderedPaisa: amount }],
  });
}
async function loyaltyOf(customerId) {
  const r = await call(cookieA, "GET", `/api/customers/${customerId}/loyalty`);
  return r.data;
}

// The Rs 602 case earns exactly 6 points.
const O1 = await makeOrder({
  lines: [{ itemId: zingerId, qty: 1 }, { itemId: lassiId, qty: 1 }],
  customerId: LC, discountRuleId: staffRuleId, expectedTotalPaisa: 60200,
});
const O1_ID = O1.data?.order?.id;
{
  const p = await payCash(O1_ID, 60200);
  const loy = await loyaltyOf(LC);
  const earn = (loy?.entries ?? []).find((e) => e.order_id === O1_ID && e.kind === "earn");
  report(p.status === 200 && p.data?.order?.grand_total_paisa === 60200 &&
    earn?.points === 6 && loy?.balance_points === 6,
    "11. the Rs 602 order earns exactly 6 points (floor(60200/10000) x 1)",
    `grand=${p.data?.order?.grand_total_paisa} earn=${earn?.points} balance=${loy?.balance_points}`);
}

// Redeem below the minimum -> loud refusal, no order.
{
  const r = await makeOrder({
    lines: [{ itemId: lassiId, qty: 1 }], customerId: LC, loyaltyRedeemPoints: 3,
  });
  report(r.status === 400 && r.data?.code === "LOYALTY_MIN_REDEEM",
    "12. redeem 3 points (< min 5) refused loudly", `status=${r.status} code=${r.data?.code}`);
}

// Redeem all 6: engine-fixed discount Rs 6 (600 paisa), exact decomposition.
const O2 = await makeOrder({
  lines: [{ itemId: lassiId, qty: 1 }], customerId: LC, loyaltyRedeemPoints: 6,
});
const O2_ID = O2.data?.order?.id;
{
  const o = O2.data?.order;
  const p = await payCash(O2_ID, o?.grand_total_paisa);
  const loy = await loyaltyOf(LC);
  report(O2.status === 201 && o?.discount_source === "loyalty" &&
    o?.discount_total_paisa === 600 && o?.grand_total_paisa === 22500 &&
    p.status === 200 && loy?.balance_points === 2,
    "13. redeem 6 points = Rs 6 engine discount; order 18000-600+1700+3400 = 22,500 exact; payment earns 2 more (balance 2)",
    `disc=${o?.discount_total_paisa} grand=${o?.grand_total_paisa} balance=${loy?.balance_points}`);
}

// Redeem beyond the balance -> loud refusal.
{
  const r = await makeOrder({
    lines: [{ itemId: lassiId, qty: 1 }], customerId: LC, loyaltyRedeemPoints: 5,
  });
  report(r.status === 400 && r.data?.code === "LOYALTY_INSUFFICIENT_POINTS" &&
    r.data?.balancePoints === 2,
    "14. redeem 5 with balance 2 refused (LOYALTY_INSUFFICIENT_POINTS), no order created",
    `status=${r.status} code=${r.data?.code} balance=${r.data?.balancePoints}`);
}

// Refund claws the earn back (mirror ledger entry).
{
  const o4 = await makeOrder({ lines: [{ itemId: zingerId, qty: 1 }, { itemId: lassiId, qty: 1 }], customerId: LC2 });
  const oid = o4.data?.order?.id;
  const grand = o4.data?.order?.grand_total_paisa;
  await payCash(oid, grand);
  const before = await loyaltyOf(LC2);
  const refund = await call(cookieA, "POST", `/api/till/orders/${oid}/void`, {
    kind: "refund", reasonId, approvalPin: A.pin,
  });
  const after = await loyaltyOf(LC2);
  const claw = (after?.entries ?? []).find((e) => e.order_id === oid && e.kind === "adjust");
  report(grand === 68100 && before?.balance_points === 6 && refund.status === 200 &&
    after?.balance_points === 0 && claw?.points === -6,
    "15. refund reverses the earn: +6 on payment, -6 adjust on refund, balance back to 0",
    `grand=${grand} before=${before?.balance_points} after=${after?.balance_points} claw=${claw?.points}`);
}

// Voiding an UNPAID order returns its redeemed points.
let O6_ID = null;
{
  const o5 = await makeOrder({ lines: [{ itemId: zingerId, qty: 1 }, { itemId: lassiId, qty: 1 }], customerId: LC3 });
  await payCash(o5.data?.order?.id, o5.data?.order?.grand_total_paisa);
  const o6 = await makeOrder({ lines: [{ itemId: lassiId, qty: 1 }], customerId: LC3, loyaltyRedeemPoints: 5 });
  O6_ID = o6.data?.order?.id;
  const mid = await loyaltyOf(LC3);
  const v = await call(cookieA, "POST", `/api/till/orders/${O6_ID}/void`, {
    kind: "void", reasonId, approvalPin: A.pin,
  });
  const after = await loyaltyOf(LC3);
  report(o6.status === 201 && o6.data?.order?.discount_total_paisa === 500 &&
    mid?.balance_points === 1 && v.status === 200 && after?.balance_points === 6,
    "16. void of an unpaid redeem order returns the 5 points (balance 1 -> 6)",
    `mid=${mid?.balance_points} after=${after?.balance_points}`);
}

// Offline-synced paid order earns too.
{
  const before = (await loyaltyOf(LC))?.balance_points;
  const clientRef = randomUUID();
  const op = {
    clientRef, branchId: BRANCH_ID, tillSessionId: S1, type: "takeaway", tableId: null,
    customerId: LC, discountRuleId: null, approvalPin: null,
    lines: [{
      itemId: null, variantId: null, dealId: null, name: "P10 Offline Item", variantName: null,
      basePricePaisa: 10000, qty: 1, taxRatePercent: "0", addons: [], lineDiscountPaisa: 0, note: null,
    }],
    serviceCharges: [], roundingRule: "none",
    soldTotals: {
      subtotalPaisa: 10000, discountTotalPaisa: 0, serviceTotalPaisa: 0,
      taxTotalPaisa: 0, grandTotalPaisa: 10000,
    },
    payments: [{ paymentMethodId: cashId, name: "P10 Cash", type: "cash", amountPaisa: 10000, tenderedPaisa: 10000 }],
    finalStatus: "paid", soldAt: new Date().toISOString(),
  };
  const sync = await call(cookieA, "POST", "/api/till/sync", { ops: [op] });
  const after = (await loyaltyOf(LC))?.balance_points;
  report(sync.status === 200 && sync.data?.results?.[0]?.status === "created" &&
    before === 2 && after === 3,
    "17. offline-synced paid order earns its point at sync (balance 2 -> 3)",
    `sync=${sync.data?.results?.[0]?.status} before=${before} after=${after}`);
}
console.log(`RESULT LC_ID=${LC}`);
console.log(`RESULT LC2_ID=${LC2}`);
console.log(`RESULT LC3_ID=${LC3}`);

// ============================ M15 COUPONS =======================================
async function mkCoupon(body) {
  return call(cookieA, "POST", "/api/loyalty/coupons", body);
}
const cSave = await mkCoupon({ code: `SAVE10-${TS}`, kind: "percent", valuePercent: 10 });
const cFlat = await mkCoupon({ code: `FLAT200-${TS}`, kind: "fixed", valuePaisa: 20000, minBillPaisa: 50000 });
const cExpired = await mkCoupon({ code: `OLD1-${TS}`, kind: "percent", valuePercent: 10, validTo: YDAY });
const cFuture = await mkCoupon({ code: `FUT1-${TS}`, kind: "percent", valuePercent: 10, validFrom: TOMORROW });
const cMin = await mkCoupon({ code: `MIN1-${TS}`, kind: "percent", valuePercent: 10, minBillPaisa: 99999900 });
const cInactive = await mkCoupon({ code: `OFF1-${TS}`, kind: "percent", valuePercent: 10, isActive: false });
const cLimit = await mkCoupon({ code: `LIM1-${TS}`, kind: "fixed", valuePaisa: 1000, usageLimit: 1 });
const cPerCust = await mkCoupon({ code: `PER1-${TS}`, kind: "fixed", valuePaisa: 1000, perCustomerLimit: 1 });
const dupCode = await mkCoupon({ code: `SAVE10-${TS}`, kind: "percent", valuePercent: 5 });
report([cSave, cFlat, cExpired, cFuture, cMin, cInactive, cLimit, cPerCust].every((c) => c.status === 201) &&
  dupCode.status === 409 && dupCode.data?.code === "COUPON_CODE_TAKEN",
  "18. coupons created; duplicate code refused 409 COUPON_CODE_TAKEN",
  `created=${[cSave, cFlat, cExpired, cFuture, cMin, cInactive, cLimit, cPerCust].map((c) => c.status).join("/")} dup=${dupCode.status}`);

const SAVE_CODE = `SAVE10-${TS}`;
// Valid percent coupon: exact decomposition.
const O7 = await makeOrder({ lines: [{ itemId: zingerId, qty: 1 }], couponCode: SAVE_CODE });
{
  const o = O7.data?.order;
  const p = await payCash(o?.id, o?.grand_total_paisa);
  report(O7.status === 201 && o?.discount_source === "coupon" &&
    o?.discount_total_paisa === 3800 && o?.grand_total_paisa === 42400 && p.status === 200,
    "19. SAVE10 on Rs 380: discount 3,800 exact; 34,200+1,700+6,500 tax = 42,400",
    `disc=${o?.discount_total_paisa} grand=${o?.grand_total_paisa}`);
}
// Every invalid case gets its own loud code, no discount, no order.
{
  const cases = [
    ["NOPE-404", "COUPON_NOT_FOUND"],
    [`OLD1-${TS}`, "COUPON_EXPIRED"],
    [`FUT1-${TS}`, "COUPON_NOT_YET_VALID"],
    [`OFF1-${TS}`, "COUPON_INACTIVE"],
    [`MIN1-${TS}`, "COUPON_MIN_BILL_NOT_MET"],
  ];
  const results = [];
  for (const [code, want] of cases) {
    const r = await makeOrder({ lines: [{ itemId: zingerId, qty: 1 }], couponCode: code });
    results.push(`${code.split("-")[0]}:${r.data?.code ?? r.status}${r.data?.code === want ? "" : "!"}`);
  }
  report(results.every((x) => !x.endsWith("!")), "20. invalid coupons each refused with their own code (not found / expired / not yet valid / inactive / min bill)",
    results.join(" "));
  const flatSmall = await makeOrder({ lines: [{ itemId: lassiId, qty: 1 }], couponCode: `FLAT200-${TS}` });
  report(flatSmall.status === 400 && flatSmall.data?.code === "COUPON_MIN_BILL_NOT_MET",
    "21. FLAT200 below its Rs 500 min bill refused", `code=${flatSmall.data?.code}`);
  const flatOk = await makeOrder({
    lines: [{ itemId: zingerId, qty: 1 }, { itemId: lassiId, qty: 1 }], couponCode: `FLAT200-${TS}`,
  });
  const fo = flatOk.data?.order;
  const fp = await payCash(fo?.id, fo?.grand_total_paisa);
  report(flatOk.status === 201 && fo?.discount_total_paisa === 20000 &&
    fo?.grand_total_paisa === 44500 && fp.status === 200,
    "22. FLAT200 at/above min bill: flat Rs 200 off; 36,000+1,700+6,800 = 44,500 exact",
    `disc=${fo?.discount_total_paisa} grand=${fo?.grand_total_paisa}`);
}
// Usage limits: total, then per-customer.
{
  const first = await makeOrder({ lines: [{ itemId: zingerId, qty: 1 }], couponCode: `LIM1-${TS}` });
  const fp = await payCash(first.data?.order?.id, first.data?.order?.grand_total_paisa);
  const second = await makeOrder({ lines: [{ itemId: zingerId, qty: 1 }], couponCode: `LIM1-${TS}` });
  report(first.status === 201 && fp.status === 200 &&
    second.status === 400 && second.data?.code === "COUPON_USAGE_EXHAUSTED",
    "23. usage_limit 1: first use pays, second refused COUPON_USAGE_EXHAUSTED",
    `first=${first.status} second=${second.data?.code}`);

  const pc1 = await makeOrder({ lines: [{ itemId: zingerId, qty: 1 }], customerId: LC, couponCode: `PER1-${TS}` });
  const pc2 = await makeOrder({ lines: [{ itemId: zingerId, qty: 1 }], customerId: LC, couponCode: `PER1-${TS}` });
  const pcNoCust = await makeOrder({ lines: [{ itemId: zingerId, qty: 1 }], couponCode: `PER1-${TS}` });
  report(pc1.status === 201 && pc2.status === 400 && pc2.data?.code === "COUPON_CUSTOMER_LIMIT_REACHED" &&
    pcNoCust.status === 400 && pcNoCust.data?.code === "COUPON_CUSTOMER_REQUIRED",
    "24. per-customer limit 1: second use by same customer refused; anonymous use of a per-customer coupon refused",
    `pc2=${pc2.data?.code} anon=${pcNoCust.data?.code}`);
  // Voiding the unpaid first use frees the slot again.
  await call(cookieA, "POST", `/api/till/orders/${pc1.data?.order?.id}/void`, {
    kind: "void", reasonId, approvalPin: A.pin,
  });
  const pc3 = await makeOrder({ lines: [{ itemId: zingerId, qty: 1 }], customerId: LC, couponCode: `PER1-${TS}` });
  report(pc3.status === 201, "25. voiding the unpaid coupon order frees the per-customer slot (redemption reversed)",
    `status=${pc3.status}`);
  await call(cookieA, "POST", `/api/till/orders/${pc3.data?.order?.id}/void`, {
    kind: "void", reasonId, approvalPin: A.pin,
  });
}

// Discount Report: the identity survives coupon + loyalty rows.
// Paid discounts in this branch today: rule 6,700 (O1) + loyalty 600
// (O2) + coupons 3,800 + 20,000 + 1,000 (LIM1) = 32,100.
{
  const Q = `branchId=${BRANCH_ID}&from=${TODAY}&to=${TODAY}`;
  const rep = await call(cookieA, "GET", `/api/reports/discounts?${Q}`);
  const daily = await call(cookieA, "GET", `/api/reports/daily-sales?${Q}`);
  const dailyDiscount = daily.data?.days?.[0]?.totals?.discount_paisa;
  const rows = rep.data?.rows ?? [];
  const rowSum = rows.reduce((a, x) => a + x.discount_paisa, 0);
  const total = rep.data?.totals?.discount_paisa;
  const coupRows = rows.filter((x) => x.kind === "coupon");
  const coupSum = coupRows.reduce((a, x) => a + x.discount_paisa, 0);
  const section = rep.data?.coupons ?? [];
  const sectionSum = section.reduce((a, x) => a + x.discount_paisa, 0);
  const loyRow = rows.find((x) => x.kind === "loyalty");
  const saveRow = section.find((x) => x.code === SAVE_CODE.toUpperCase());
  report(rowSum === total && total === 32100 &&
    dailyDiscount === total &&
    coupSum === 24800 && sectionSum === 24800 &&
    loyRow?.discount_paisa === 600 && saveRow?.redemptions === 1 && saveRow?.discount_paisa === 3800,
    "26. Discount Report identity holds WITH coupon+loyalty rows: rows sum == totals == Daily Sales (32,100); coupons section 24,800; loyalty row 600",
    `rows=${rowSum} total=${total} daily=${dailyDiscount} coupons=${sectionSum} loyalty=${loyRow?.discount_paisa}`);
  console.log(`RESULT DISCOUNT_TOTAL=${total ?? ""}`);
  console.log(`RESULT COUPON_SECTION=${sectionSum ?? ""}`);
}

// Loyalty liability on the reports surface.
{
  const liab = await call(cookieA, "GET", "/api/reports/loyalty-liability");
  const lcB = (await loyaltyOf(LC))?.balance_points;
  const lc3B = (await loyaltyOf(LC3))?.balance_points;
  report(liab.status === 200 && liab.data?.outstanding_points >= 9 &&
    liab.data?.value_paisa === liab.data.outstanding_points * 100 &&
    lcB === 3 && lc3B === 6,
    "27. loyalty liability = outstanding points x Rs 1 (this run holds 9: LC 3 + LC3 6); per-customer balances exact",
    `outstanding=${liab.data?.outstanding_points} liability=${liab.data?.value_paisa} LC=${lcB} LC3=${lc3B}`);
}

// ============================ M16 PLATFORM ======================================
// Wrong credentials, then the real platform login.
let pCookie = null;
{
  const badRes = await fetch(`${APP_BASE}/api/platform/login`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: PLATFORM.email, password: "definitely-wrong" }),
  });
  const okRes = await fetch(`${APP_BASE}/api/platform/login`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: PLATFORM.email, password: PLATFORM.password }),
  });
  pCookie = cookieFrom(okRes, "asantech_platform");
  report(badRes.status === 401 && okRes.status === 200 && Boolean(pCookie),
    "28. platform login: wrong password 401, correct credentials set the platform cookie",
    `bad=${badRes.status} ok=${okRes.status}`);
  if (!pCookie) process.exit(1);
}
// The two sessions are refused by each other's surfaces, both ways.
{
  const tenantOnPlatform = await call(cookieA, "GET", "/api/platform/tenants");
  const platformOnTenant = await call(pCookie, "GET", "/api/customers");
  const platformOnMe = await call(pCookie, "GET", "/api/me");
  report(tenantOnPlatform.status === 401 && platformOnTenant.status === 401 && platformOnMe.status === 401,
    "29. session separation both ways: tenant cookie -> /api/platform 401; platform cookie -> tenant APIs 401",
    `t->p=${tenantOnPlatform.status} p->t=${platformOnTenant.status}/${platformOnMe.status}`);
}
// Create tenant C entirely through the platform API.
const SLUG_C = `p10-${TS}`;
const OWNER_C = { name: "Owner C", email: `ownerc-${TS}@test.local`, password: `Pw-${TS}-secret9` };
let C_ID = null;
{
  const list = await call(pCookie, "GET", "/api/platform/tenants");
  const names = (list.data?.tenants ?? []).map((t) => t.slug);
  const created = await call(pCookie, "POST", "/api/platform/tenants", {
    name: `P10 Diner ${TS}`, slug: SLUG_C, planName: "Trial", monthlyFeePaisa: 500000,
    ownerName: OWNER_C.name, ownerEmail: OWNER_C.email, ownerPassword: OWNER_C.password,
  });
  C_ID = created.data?.tenant?.tenant_id;
  const dup = await call(pCookie, "POST", "/api/platform/tenants", {
    name: "Copycat", slug: SLUG_C, planName: "Trial", monthlyFeePaisa: 0,
    ownerName: "X", ownerEmail: `x-${TS}@test.local`, ownerPassword: "password-123",
  });
  const badSlug = await call(pCookie, "POST", "/api/platform/tenants", {
    name: "Bad Slug Co", slug: "Bad Slug!", planName: null, monthlyFeePaisa: 0,
    ownerName: "X", ownerEmail: `y-${TS}@test.local`, ownerPassword: "password-123",
  });
  report(list.status === 200 && names.includes("test-a") && names.includes("test-b") &&
    created.status === 201 && Boolean(C_ID) &&
    created.data?.tenant?.branches_count === 1 && created.data?.tenant?.users_count === 1 &&
    created.data?.tenant?.plan_name === "Trial" && created.data?.tenant?.monthly_fee_paisa === 500000 &&
    dup.status === 409 && dup.data?.code === "SLUG_TAKEN" &&
    badSlug.status === 400 && badSlug.data?.code === "SLUG_INVALID",
    "30. platform creates tenant C (1 branch, 1 owner user, plan Trial, fee recorded); duplicate slug 409, bad slug 400",
    `create=${created.status} dup=${dup.status}/${dup.data?.code} bad=${badSlug.status}/${badSlug.data?.code}`);
  if (!C_ID) process.exit(1);
  console.log(`RESULT C_TENANT_ID=${C_ID}`);
  console.log(`RESULT C_SLUG=${SLUG_C}`);
}
// Owner C walks in through the NORMAL door and finds an empty restaurant.
let cookieC = null;
{
  const loginC = await loginRaw(OWNER_C.email, OWNER_C.password);
  cookieC = loginC.cookie;
  const me = await call(cookieC, "GET", "/api/me");
  const branches = await call(cookieC, "GET", "/api/branches");
  const items = await call(cookieC, "GET", "/api/menu/items");
  const general = await call(cookieC, "GET", "/api/settings/general");
  const customers = await call(cookieC, "GET", "/api/customers");
  const platAttempt = await call(cookieC, "GET", "/api/platform/tenants");
  report(loginC.status === 200 && me.data?.tenant?.id === C_ID &&
    (branches.data?.branches ?? []).length === 1 &&
    branches.data?.branches?.[0]?.name === "Main Branch" &&
    (items.data?.items ?? []).length === 0 &&
    general.data?.settings?.currency_code === "PKR" &&
    (customers.data?.customers ?? []).length === 0 &&
    platAttempt.status === 401,
    "31. owner C logs in normally: empty menu, Main Branch, default settings, no customers; C cannot open the platform either",
    `branches=${(branches.data?.branches ?? []).length} items=${(items.data?.items ?? []).length} currency=${general.data?.settings?.currency_code}`);
  // A cannot see C's world and C cannot see A's data:
  const cSeesA = await call(cookieC, "GET", `/api/customers/${LC}/loyalty`);
  report(cSeesA.status === 404, "32. tenant C gets 404 for tenant A's customer (isolation both ways)",
    `status=${cSeesA.status}`);
}
// C's storefront: off until the owner enables it, then it loads.
{
  const pubBefore = await call(null, "GET", `/api/storefront/${SLUG_C}`);
  const enable = await call(cookieC, "PUT", "/api/settings/storefront", { enabled: true });
  const pubAfter = await call(null, "GET", `/api/storefront/${SLUG_C}`);
  const page = await fetch(`${APP_BASE}/store/${SLUG_C}`);
  report(pubBefore.status === 404 && enable.status === 200 &&
    pubAfter.status === 200 && pubAfter.data?.restaurant?.slug === SLUG_C && page.status === 200,
    "33. C storefront: 404 while disabled; owner enables -> API + page load (empty state)",
    `before=${pubBefore.status} after=${pubAfter.status} page=${page.status}`);
}
// Suspend: login blocked with the suspended code, storefront dark,
// existing session sees the state. Activate: everything back.
{
  const susp = await call(pCookie, "POST", `/api/platform/tenants/${C_ID}/status`, { status: "suspended" });
  const loginBlocked = await loginRaw(OWNER_C.email, OWNER_C.password);
  const storeDown = await call(null, "GET", `/api/storefront/${SLUG_C}`);
  const meSusp = await call(cookieC, "GET", "/api/me");
  const act = await call(pCookie, "POST", `/api/platform/tenants/${C_ID}/status`, { status: "active" });
  const loginBack = await loginRaw(OWNER_C.email, OWNER_C.password);
  const storeBack = await call(null, "GET", `/api/storefront/${SLUG_C}`);
  report(susp.status === 200 && loginBlocked.status === 403 &&
    loginBlocked.data?.code === "ACCOUNT_SUSPENDED" &&
    /suspended/i.test(loginBlocked.data?.error ?? "") &&
    storeDown.status === 404 && meSusp.data?.suspended === true &&
    act.status === 200 && loginBack.status === 200 && storeBack.status === 200,
    "34. suspend C: login 403 ACCOUNT_SUSPENDED with clear message, storefront 404, live session flagged; activate restores both",
    `login=${loginBlocked.status}/${loginBlocked.data?.code} store=${storeDown.status} me=${meSusp.data?.suspended} back=${loginBack.status}/${storeBack.status}`);
}
// The platform audit trail for C exists in C's own audit log.
{
  const detail = await call(pCookie, "GET", `/api/platform/tenants/${C_ID}`);
  const actions = (detail.data?.auditTrail ?? []).map((a) => a.action);
  report(detail.status === 200 &&
    actions.includes("platform.tenant_create") &&
    actions.includes("platform.tenant_suspended") &&
    actions.includes("platform.tenant_active"),
    "35. platform audit trail recorded for create / suspend / activate",
    actions.join(", "));
}

// ===================== STAFF PACK (031) =======================================
// Staff codes, tracked advances (balance + carry-forward), commission
// on creator-attributed sales, self-scoped leave requests, and the
// Payroll & HR overview. Two more unique future periods keep every
// re-run collision-free, exactly like PERIOD above.
const addMonths = (period, n) => {
  const [y, m] = period.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};
const PERIOD2 = addMonths(PERIOD, 1);
const PERIOD3 = addMonths(PERIOD, 2);
const D2 = (day) => `${PERIOD2}-${String(day).padStart(2, "0")}`;
const D3 = (day) => `${PERIOD3}-${String(day).padStart(2, "0")}`;
const CURRENT_PERIOD = TODAY.slice(0, 7);

// 36. Staff codes: every roster row carries one — role prefix + 3
// digits (owner O…, employee E… via the first-letter fallback).
{
  const list = await call(cookieA, "GET", "/api/payroll/employees");
  const emp = (list.data?.employees ?? []).find((e) => e.user_id === EMP1.id);
  const own = (list.data?.employees ?? []).find((e) => e.email === A.email);
  report(/^E\d{3}$/.test(emp?.staff_code ?? "") && /^O\d{3}$/.test(own?.staff_code ?? ""),
    "36. staff codes assigned by the migration trigger (employee E-code, owner O-code)",
    `emp=${emp?.staff_code} owner=${own?.staff_code}`);
}

// 37. Commission percent persists on the profile (5% for EMP1).
{
  const put = await call(cookieA, "PUT", "/api/payroll/employees", {
    userId: EMP1.id, designation: "Cashier", monthlySalaryPaisa: 3000000,
    salaryBasisDays: 30, employmentStatus: "active", commissionPercent: 5,
  });
  const row = put.data?.employee;
  report(put.status === 200 && Number(row?.commission_percent) === 5,
    "37. commissionPercent saved on the employee profile (5%)",
    `pct=${row?.commission_percent}`);
}

// 38. RBAC: the employee is refused by every new owner-gated surface;
// unauthenticated is 401; the self-scoped list stays open to its owner.
{
  const gAdv = await call(cookieE, "GET", "/api/payroll/advances");
  const pAdv = await call(cookieE, "POST", "/api/payroll/advances", { userId: EMP1.id, amountPaisa: 1000 });
  const gCom = await call(cookieE, "GET", `/api/payroll/commission?period=${PERIOD2}`);
  const gOvr = await call(cookieE, "GET", "/api/payroll/overview");
  const unauth = await call(null, "GET", "/api/payroll/advances");
  const mine = await call(cookieE, "GET", "/api/payroll/leaves/mine");
  report(gAdv.status === 403 && pAdv.status === 403 && gCom.status === 403 &&
    gOvr.status === 403 && unauth.status === 401 && mine.status === 200 &&
    (mine.data?.leaves ?? []).some((l) => l.id === leaveId),
    "38. RBAC: employee 403 on advances/commission/overview, 401 unauthenticated, own leave list readable (contains check 6's request)",
    `adv=${gAdv.status}/${pAdv.status} com=${gCom.status} ovr=${gOvr.status} unauth=${unauth.status} mine=${mine.status}`);
}

// PERIOD2 fixture: same attendance + adjustments as the base fixture
// (2 absent, 1 present; advance 50,000 / fine 5,000 / bonus 10,000)
// -> net-before-tracked = 2,755,000, commission 0 (EMP1 has 5% but
// created no orders, so attributable sales are exactly 0).
for (const [day, status] of [[3, "absent"], [4, "absent"], [5, "present"]]) {
  await call(cookieA, "POST", "/api/payroll/attendance", { userId: EMP1.id, workDate: D2(day), status });
}
for (const [kind, amount] of [["advance", 50000], ["fine", 5000], ["bonus", 10000]]) {
  await call(cookieA, "POST", "/api/payroll/adjustments", {
    userId: EMP1.id, period: PERIOD2, kind, amountPaisa: amount, note: `P10 SP ${kind} ${TS}`,
  });
}

// 39. A tracked advance is recorded and its balance listed.
{
  const post = await call(cookieA, "POST", "/api/payroll/advances", {
    userId: EMP1.id, amountPaisa: 100000, givenOn: D2(2), note: `P10 tracked ${TS}`,
  });
  const list = await call(cookieA, "GET", "/api/payroll/advances");
  const out = (list.data?.outstanding ?? []).find((o) => o.user_id === EMP1.id);
  const row = (list.data?.advances ?? []).find((a) => a.id === post.data?.advance?.id);
  report(post.status === 201 && Number(out?.outstanding_paisa) === 100000 &&
    row?.status === "open" && Number(row?.remaining_paisa) === 100000,
    "39. tracked advance recorded (Rs 1,000); outstanding balance lists it in full",
    `post=${post.status} outstanding=${out?.outstanding_paisa} status=${row?.status}`);
}

// 40. The PERIOD2 draft deducts the tracked advance IN FULL and the
// identity salary − deductions − advances + commission − tracked = net
// holds to the paisa: 3,000,000 − 200,000 − 50,000 − 5,000 + 10,000
// + 0 − 100,000 = 2,655,000.
let sheet2Id = null;
{
  const gen = await call(cookieA, "POST", "/api/payroll/sheets", { period: PERIOD2 });
  sheet2Id = gen.data?.sheet?.id;
  const line = (gen.data?.sheet?.lines ?? []).find((l) => l.user_id === EMP1.id);
  const identity = line && (line.base_paisa - line.absence_deduction_paisa - line.advances_paisa -
    line.fines_paisa + line.bonuses_paisa + line.commission_paisa -
    line.staff_advance_deduction_paisa) === line.net_paisa;
  report(gen.status === 201 && Boolean(identity) &&
    line.staff_advance_outstanding_paisa === 100000 &&
    line.staff_advance_deduction_paisa === 100000 &&
    line.commission_sales_paisa === 0 && line.commission_paisa === 0 &&
    line.net_paisa === 2655000 && gen.data?.sheet?.total_net_paisa === 2655000,
    "40. draft sheet: tracked advance deducted in full; net identity exact (… + 0 commission − 100,000 = 2,655,000)",
    `out=${line?.staff_advance_outstanding_paisa} ded=${line?.staff_advance_deduction_paisa} net=${line?.net_paisa}`);
  if (!sheet2Id) process.exit(1);
}

// 41. Finalizing settles the advance: balance 0, row 'settled'.
{
  const fin = await call(cookieA, "POST", `/api/payroll/sheets/${sheet2Id}/finalize`, { supervisorPin: A.pin });
  const list = await call(cookieA, "GET", "/api/payroll/advances");
  const out = (list.data?.outstanding ?? []).find((o) => o.user_id === EMP1.id);
  const row = (list.data?.advances ?? []).find((a) => Number(a.amount_paisa) === 100000);
  report(fin.status === 200 && fin.data?.sheet?.status === "finalized" &&
    out === undefined && row?.status === "settled" && Number(row?.settled_paisa) === 100000,
    "41. finalize settles the tracked advance (settled 100,000, balance gone)",
    `fin=${fin.status} status=${row?.status} settled=${row?.settled_paisa}`);
}

// 42. Carry-forward: an advance LARGER than the run's net deducts
// only the net (net lands on exactly 0, never negative) and the
// remainder — 125,050 — stays outstanding after finalize.
// PERIOD3 has no attendance/adjustments, so net-before = base
// 3,000,000; the advance is 3,000,000 + 125,050 = 3,125,050.
{
  const post = await call(cookieA, "POST", "/api/payroll/advances", {
    userId: EMP1.id, amountPaisa: 3125050, givenOn: D3(2), note: `P10 carry ${TS}`,
  });
  const gen = await call(cookieA, "POST", "/api/payroll/sheets", { period: PERIOD3 });
  const line = (gen.data?.sheet?.lines ?? []).find((l) => l.user_id === EMP1.id);
  const draftOk = post.status === 201 && gen.status === 201 &&
    line?.staff_advance_outstanding_paisa === 3125050 &&
    line?.staff_advance_deduction_paisa === 3000000 && line?.net_paisa === 0;
  const fin = await call(cookieA, "POST", `/api/payroll/sheets/${gen.data?.sheet?.id}/finalize`, { supervisorPin: A.pin });
  const list = await call(cookieA, "GET", "/api/payroll/advances");
  const out = (list.data?.outstanding ?? []).find((o) => o.user_id === EMP1.id);
  const big = (list.data?.advances ?? []).find((a) => Number(a.amount_paisa) === 3125050);
  report(draftOk && fin.status === 200 &&
    Number(out?.outstanding_paisa) === 125050 && big?.status === "open" &&
    Number(big?.settled_paisa) === 3000000,
    "42. advance larger than net: deduction capped at the net (3,000,000), net exactly 0, 125,050 carries forward after finalize",
    `draftDed=${line?.staff_advance_deduction_paisa} net=${line?.net_paisa} remaining=${out?.outstanding_paisa}`);
}

// 43. Commission view: A's own attributable sales move by exactly one
// new paid order's grand total, and commission is round(sales x 10%).
{
  const list = await call(cookieA, "GET", "/api/payroll/employees");
  const aRow = (list.data?.employees ?? []).find((e) => e.email === A.email);
  await call(cookieA, "PUT", "/api/payroll/employees", {
    userId: aRow.user_id, designation: "Owner", monthlySalaryPaisa: 100000,
    salaryBasisDays: 30, employmentStatus: "active", commissionPercent: 10,
  });
  const view1 = await call(cookieA, "GET", `/api/payroll/commission?period=${CURRENT_PERIOD}`);
  const before = (view1.data?.rows ?? []).find((r) => r.user_id === aRow.user_id);
  // S1 (opened in the loyalty section) is still open — nothing in
  // this suite closes it — so the new sale rides that session.
  const ord = await call(cookieA, "POST", "/api/till/orders", {
    branchId: BRANCH_ID, tillSessionId: S1, type: "takeaway",
    lines: [{ itemId: zingerId, qty: 1 }],
  });
  const grand = ord.data?.order?.grand_total_paisa;
  const paid = await call(cookieA, "POST", `/api/till/orders/${ord.data?.order?.id}/pay`, {
    payments: [{ paymentMethodId: cashId, amountPaisa: grand, tenderedPaisa: grand }],
  });
  const view2 = await call(cookieA, "GET", `/api/payroll/commission?period=${CURRENT_PERIOD}`);
  const after = (view2.data?.rows ?? []).find((r) => r.user_id === aRow.user_id);
  const expectSales = (before?.sales_paisa ?? 0) + grand;
  report(ord.status === 201 && paid.status === 200 &&
    after?.sales_paisa === expectSales &&
    after?.commission_paisa === Math.round(expectSales * 10 / 100) &&
    Number(after?.commission_percent) === 10,
    "43. commission view: attributable sales grow by exactly the new paid order; commission = round(sales x 10%)",
    `before=${before?.sales_paisa} grand=${grand} after=${after?.sales_paisa} commission=${after?.commission_paisa}`);
}

// 44. Self-scoped leave: a second overlapping PENDING request is
// refused 409; the owner rejects the pending one in Payroll & HR.
{
  const first = await call(cookieE, "POST", "/api/payroll/leaves/mine", {
    fromDate: D2(10), toDate: D2(11), reason: "SP self request",
  });
  const overlap = await call(cookieE, "POST", "/api/payroll/leaves/mine", {
    fromDate: D2(11), toDate: D2(12), reason: "overlap",
  });
  const mine = await call(cookieE, "GET", "/api/payroll/leaves/mine");
  const listed = (mine.data?.leaves ?? []).find((l) => l.id === first.data?.leave?.id);
  const reject = await call(cookieA, "POST", `/api/payroll/leaves/${first.data?.leave?.id}/decide`, { decision: "rejected" });
  const mine2 = await call(cookieE, "GET", "/api/payroll/leaves/mine");
  const after = (mine2.data?.leaves ?? []).find((l) => l.id === first.data?.leave?.id);
  report(first.status === 201 && overlap.status === 409 &&
    overlap.data?.code === "OVERLAP_PENDING" && listed?.status === "pending" &&
    reject.status === 200 && after?.status === "rejected",
    "44. self leave request: filed 201, overlapping pending refused 409 OVERLAP_PENDING, owner rejection visible to the employee",
    `first=${first.status} overlap=${overlap.status}/${overlap.data?.code} reject=${reject.status} after=${after?.status}`);
}

// 45. Overview: today's figures + current period, workforce sane.
{
  const ovr = await call(cookieA, "GET", "/api/payroll/overview");
  const o = ovr.data?.overview;
  report(ovr.status === 200 && o?.period === CURRENT_PERIOD &&
    o?.workforce >= 2 && o?.present_today >= 1 &&
    o?.on_leave_today >= 0 && o?.absent_today >= 0 &&
    typeof o?.net_payroll_finalized_paisa === "number",
    "45. overview: current period, workforce >= 2, EMP1's clock-in counts as present today",
    `period=${o?.period} workforce=${o?.workforce} present=${o?.present_today} leave=${o?.on_leave_today} absent=${o?.absent_today}`);
}
console.log(`RESULT SP_PERIOD2=${PERIOD2}`);
console.log(`RESULT SP_PERIOD3=${PERIOD3}`);

console.log(failures === 0 ? "PHASE10_HTTP_ALL_PASSED" : `PHASE10_HTTP_FAILURES=${failures}`);
process.exit(failures === 0 ? 0 : 1);
