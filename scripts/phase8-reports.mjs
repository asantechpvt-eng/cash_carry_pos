// Phase 8 HTTP tests, part 2 — runs AFTER the runner backdates two
// fixture rows via SQL:
//   * R0 (the Returning customer's first order) -> yesterday, so the
//     customer is RETURNING today and yesterday has exactly one sale.
//   * the stale-probe ticket's created_at -> 30 minutes ago, so it is
//     stale under the tenant's 10-minute KDS threshold.
// Assertions: Kitchen Performance stale + averages (values are also
// emitted as RESULTs so the SQL suite can recompute them from the raw
// kot_tickets timestamps and compare), the Customer Report's
// new/returning/repeat split, and the trading-day move of R0.
//
// Usage: node phase8-reports.mjs <path-to-combined-test-users.txt>
// Env:   APP_BASE, P8_GRILL_ID / P8_BAR_ID / P8_DAILY_GROSS_P1 via env

import { readFileSync } from "node:fs";

const APP_BASE = process.env.APP_BASE || "http://app_staging:3000";
const file = process.argv[2];
if (!file) {
  console.error("usage: node phase8-reports.mjs <combined-test-users.txt>");
  process.exit(2);
}
const cfg = {};
for (const line of readFileSync(file, "utf8").split("\n")) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) cfg[m[1]] = m[2];
}
const BRANCH_ID = cfg.P8_BRANCH_ID;
const GRILL_ID = process.env.P8_GRILL_ID;
const BAR_ID = process.env.P8_BAR_ID;
const GROSS_P1 = Number(process.env.P8_DAILY_GROSS_P1 || "0");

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
function tradingDay(offsetDays = 0) {
  const shifted = new Date(Date.now() - 4 * 3600 * 1000 + offsetDays * 86400 * 1000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(shifted);
}
const TODAY = tradingDay(0);
const YESTERDAY = tradingDay(-1);

const cookieA = await login(cfg.A_EMAIL, cfg.A_PASSWORD);
if (!cookieA) {
  console.log("FAIL  0. could not log in staging user A");
  process.exit(1);
}

// ---- Kitchen Performance after the backdate --------------------------------------
{
  const q = `branchId=${BRANCH_ID}&from=${YESTERDAY}&to=${TODAY}`;
  const r = await call(cookieA, "GET", `/api/reports/kitchen-performance?${q}`);
  const grill = r.data?.stations?.find((s) => s.station_id === GRILL_ID);
  const bar = r.data?.stations?.find((s) => s.station_id === BAR_ID);
  const ok = r.status === 200 &&
    (bar?.stale ?? 0) >= 1 &&
    typeof grill?.avg_ack_seconds === "number" &&
    typeof grill?.avg_ready_seconds === "number";
  report(ok, "23. Kitchen Performance: the backdated 'new' Bar ticket counts as stale; Grill averages present",
    `bar stale=${bar?.stale} grill ack=${grill?.avg_ack_seconds} ready=${grill?.avg_ready_seconds} barTickets=${bar?.tickets}`);
  console.log(`RESULT KP_GRILL_AVG_ACK=${grill?.avg_ack_seconds ?? "null"}`);
  console.log(`RESULT KP_GRILL_AVG_READY=${grill?.avg_ready_seconds ?? "null"}`);
  console.log(`RESULT KP_BAR_AVG_ACK=${bar?.avg_ack_seconds ?? "null"}`);
}

// ---- R0 moved to yesterday -----------------------------------------------------------
{
  const y = await call(cookieA, "GET", `/api/reports/daily-sales?branchId=${BRANCH_ID}&from=${YESTERDAY}&to=${YESTERDAY}`);
  const t = await call(cookieA, "GET", `/api/reports/daily-sales?branchId=${BRANCH_ID}&from=${TODAY}&to=${TODAY}`);
  const yTotals = y.data?.days?.[0]?.totals;
  const tTotals = t.data?.days?.[0]?.totals;
  const ok = yTotals?.orders === 1 && yTotals?.gross_paisa === 23200 &&
    tTotals?.gross_paisa === GROSS_P1 - 23200;
  report(ok, "24. trading-day derivation: yesterday holds exactly R0 (23200); today's gross dropped by exactly R0",
    `yesterday=${yTotals?.gross_paisa} today=${tTotals?.gross_paisa} part1=${GROSS_P1}`);
}

// ---- Customer Report ------------------------------------------------------------------
{
  const q = `branchId=${BRANCH_ID}&from=${TODAY}&to=${TODAY}`;
  const r = await call(cookieA, "GET", `/api/reports/customers?${q}`);
  const s = r.data?.summary;
  const top = r.data?.top?.[0];
  const ret = (r.data?.top ?? []).find((c) => c.name === "P8 Returning");
  const ok = r.status === 200 &&
    s?.customers_in_period === 2 && s?.new_customers === 1 &&
    s?.returning_customers === 1 && s?.repeat_customers === 1 &&
    s?.orders_with_customer === 4 && s?.walk_in_orders === 6 &&
    top?.name === "P8 Top Spender" && top?.orders === 3 &&
    top?.total_spent_paisa === 114900 &&
    ret?.orders === 1 && ret?.total_spent_paisa === 46800;
  report(ok, "25. Customer Report: 2 customers in period (1 new, 1 returning), repeat=Top (3 orders), top spender exact 114900, walk-ins 6",
    `summary=${JSON.stringify(s)} top=${top?.name}/${top?.total_spent_paisa} ret=${ret?.orders}/${ret?.total_spent_paisa}`);
}

console.log(failures === 0 ? "== PHASE8 HTTP (part 2): ALL PASSED ==" : `== PHASE8 HTTP (part 2): ${failures} FAILED ==`);
process.exit(failures ? 1 : 0);
