// Phase 3 staleness check — runs AFTER the shell wrapper backdates the
// candidate ticket's created_at (SQL, superuser) beyond the tenant's
// kds_stale_minutes (default 10). Asserts the KDS feed flags it stale,
// that it stays stale while acknowledged (food still outstanding), and
// that ready clears the flag.
// Env: APP_BASE, STALE_TICKET_ID, STALE_ORDER_ID.

import { readFileSync } from "node:fs";

const APP_BASE = process.env.APP_BASE || "http://app_staging:3000";
const file = process.argv[2];
const cfg = {};
for (const line of readFileSync(file, "utf8").split("\n")) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m) cfg[m[1]] = m[2];
}
const TICKET_ID = process.env.STALE_TICKET_ID;
const ORDER_ID = process.env.STALE_ORDER_ID;

let failures = 0;
function report(ok, label, evidence) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label} — ${evidence}`);
  if (!ok) failures++;
}
async function login(email, password) {
  const res = await fetch(`${APP_BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const set = res.headers.get("set-cookie") || "";
  const m = set.match(/asantech_session=([^;]+)/);
  return m ? `asantech_session=${m[1]}` : null;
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
if (!cookieA || !TICKET_ID) {
  console.log("FAIL  S0. login or STALE_TICKET_ID missing");
  process.exit(1);
}

const feed = await call(cookieA, "GET", "/api/kds/tickets?status=all&limit=500");
const ticket = (feed.data?.tickets ?? []).find((t) => t.id === TICKET_ID);
report(ticket?.stale === true && ticket?.order_id === ORDER_ID,
  "S1. backdated ticket is flagged stale=true on the KDS feed",
  `found=${Boolean(ticket)} stale=${ticket?.stale} age=${ticket?.age_seconds}`);

const ack = await call(cookieA, "POST", `/api/kds/tickets/${TICKET_ID}/acknowledge`);
const feed2 = await call(cookieA, "GET", "/api/kds/tickets?status=all&limit=500");
const afterAck = (feed2.data?.tickets ?? []).find((t) => t.id === TICKET_ID);
report(ack.status === 200 && afterAck?.stale === true,
  "S2. acknowledged but still cooking -> still stale",
  `ack=${ack.status} stale=${afterAck?.stale}`);

const ready = await call(cookieA, "POST", `/api/kds/tickets/${TICKET_ID}/ready`);
const feed3 = await call(cookieA, "GET", "/api/kds/tickets?status=all&limit=500");
const afterReady = (feed3.data?.tickets ?? []).find((t) => t.id === TICKET_ID);
report(ready.status === 200 && afterReady?.stale === false,
  "S3. ready clears the stale flag", `ready=${ready.status} stale=${afterReady?.stale}`);

console.log(failures === 0 ? "== PHASE3 STALE: ALL PASSED ==" : `== PHASE3 STALE: ${failures} FAILED ==`);
process.exit(failures ? 1 : 0);
