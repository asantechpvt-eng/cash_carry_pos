// Phase 4 HTTP tests — part 2: the trading-day boundary.
//
// Runs AFTER run-phase4-tests.sh backdates the two probe orders via SQL:
//   O8.created_at := today 03:59 PKT  -> PREVIOUS trading day
//   O9.created_at := today 04:01 PKT  -> CURRENT trading day
// Reports derive the trading day from created_at with the till's own
// 04:00 Asia/Karachi formula, so O8 must vanish from today's figures
// and appear in yesterday's, while O9 stays in today's.
//
// Usage: node phase4-boundary.mjs <path-to-combined-test-users.txt>

import { readFileSync } from "node:fs";

const APP_BASE = process.env.APP_BASE || "http://app_staging:3000";
const file = process.argv[2];
if (!file) {
  console.error("usage: node phase4-boundary.mjs <combined-test-users.txt>");
  process.exit(2);
}
const cfg = {};
for (const line of readFileSync(file, "utf8").split("\n")) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) cfg[m[1]] = m[2];
}
const BRANCH_ID = cfg.P4_BRANCH_ID;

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
async function call(cookie, method, path) {
  const res = await fetch(`${APP_BASE}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}
function tradingDay(offsetDays = 0) {
  const shifted = new Date(Date.now() - 4 * 3600 * 1000 + offsetDays * 86400 * 1000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(shifted);
}
const TODAY = tradingDay(0);
const PREV = tradingDay(-1);

const cookieA = await login(cfg.A_EMAIL, cfg.A_PASSWORD);
if (!cookieA) {
  console.log("FAIL  could not log in staging tenant A");
  process.exit(1);
}

// B1. previous trading day holds exactly the 03:59 probe.
{
  const r = await call(cookieA, "GET", `/api/reports/daily-sales?branchId=${BRANCH_ID}&from=${PREV}&to=${PREV}`);
  const t = r.data?.days?.[0]?.totals;
  const ok = r.status === 200 && r.data?.days?.length === 1 &&
    r.data?.days?.[0]?.trading_day === PREV &&
    t?.orders === 1 && t?.gross_paisa === 23200 && t?.subtotal_paisa === 18000 &&
    t?.service_paisa === 1700 && t?.tax_paisa === 3500 && t?.avg_bill_paisa === 23200;
  report(ok, "B1. boundary: 03:59 PKT order belongs to the PREVIOUS trading day (gross 23200)",
    `days=${r.data?.days?.length} gross=${t?.gross_paisa} day=${r.data?.days?.[0]?.trading_day} prev=${PREV}`);
}

// B2. current trading day gained the 04:01 probe (and only it).
{
  const r = await call(cookieA, "GET", `/api/reports/daily-sales?branchId=${BRANCH_ID}&from=${TODAY}&to=${TODAY}`);
  const t = r.data?.days?.[0]?.totals;
  const ok = r.status === 200 && t?.orders === 6 && t?.gross_paisa === 467500 &&
    t?.subtotal_paisa === 403900 && t?.service_paisa === 10200 && t?.tax_paisa === 71300 &&
    t?.discount_paisa === 17900 && t?.refunds_paisa === 44500;
  report(ok, "B2. boundary: today's gross is now 467500 (6 orders) — 04:01 probe in, 03:59 out",
    `orders=${t?.orders} gross=${t?.gross_paisa} tax=${t?.tax_paisa}`);
}

// B3. payment modes follow the same boundary.
{
  const prev = await call(cookieA, "GET", `/api/reports/payment-modes?branchId=${BRANCH_ID}&from=${PREV}&to=${PREV}`);
  const today = await call(cookieA, "GET", `/api/reports/payment-modes?branchId=${BRANCH_ID}&from=${TODAY}&to=${TODAY}`);
  const cashToday = today.data?.modes?.find((m) => m.type === "cash");
  const ok = prev.data?.total_paisa === 23200 && prev.data?.modes?.length === 1 &&
    today.data?.total_paisa === 467500 && cashToday?.payments === 5 && cashToday?.amount_paisa === 256800;
  report(ok, "B3. boundary: payment modes split 23200 (prev) / 467500 (today), cash x5 today",
    `prev=${prev.data?.total_paisa} today=${today.data?.total_paisa} cashPayments=${cashToday?.payments}`);
}

// B4. cashier 2's day gains exactly the 04:01 probe.
{
  const r = await call(cookieA, "GET", `/api/reports/cashiers?branchId=${BRANCH_ID}&from=${TODAY}&to=${TODAY}`);
  const two = r.data?.cashiers?.find((c) => c.name === "P4 Cashier Two");
  const ok = two?.orders === 2 && two?.gross_paisa === 114900;
  report(ok, "B4. boundary: cashier 2 today = 2 orders / 114900 (the 03:59 sale is yesterday's)",
    `orders=${two?.orders} gross=${two?.gross_paisa}`);
}

// B5. items follow the boundary too (lassi: 3 today incl. probe, 1 yesterday).
{
  const today = await call(cookieA, "GET", `/api/reports/items-sold?branchId=${BRANCH_ID}&from=${TODAY}&to=${TODAY}`);
  const prev = await call(cookieA, "GET", `/api/reports/items-sold?branchId=${BRANCH_ID}&from=${PREV}&to=${PREV}`);
  const lassiToday = today.data?.items?.find((i) => i.variant_name === null && i.deal_id === null && i.qty === 3);
  const prevItems = prev.data?.items ?? [];
  const ok = lassiToday?.gross_paisa === 54000 &&
    prevItems.length === 1 && prevItems[0]?.qty === 1 && prevItems[0]?.gross_paisa === 18000 &&
    prev.data?.total_gross_paisa === 18000;
  report(ok, "B5. boundary: items split across the 04:00 line as well (lassi x3 today, x1 yesterday)",
    `todayLassiQty=${lassiToday?.qty} prevTotal=${prev.data?.total_gross_paisa}`);
}

console.log(failures === 0 ? "== PHASE4 BOUNDARY: ALL PASSED ==" : `== PHASE4 BOUNDARY: ${failures} FAILED ==`);
process.exit(failures ? 1 : 0);
