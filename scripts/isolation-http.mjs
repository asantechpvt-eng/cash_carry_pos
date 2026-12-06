// HTTP-level tenant isolation tests against the STAGING app.
// Usage: node isolation-http.mjs <path-to-STAGING_TEST_USERS.txt>
// Env:   APP_BASE (default http://app_staging:3000 — the compose network)
//
// Assertions:
//   1. Login as A works; /api/me returns tenant A.
//   2. A's home (after PIN) lists ONLY A's branch (not B's); same for B.
//   4. PIN verify fails with a wrong PIN, succeeds with the correct PIN.
//   5. Unauthenticated GET / redirects to /login.
// (Assertion 3 — SQL-level RLS — lives in run-isolation-tests.sh.)
// Prints one PASS/FAIL line per assertion; exit code = failures.

import { readFileSync } from "node:fs";

const APP_BASE = process.env.APP_BASE || "http://app_staging:3000";
const file = process.argv[2];
if (!file) {
  console.error("usage: node isolation-http.mjs <STAGING_TEST_USERS.txt>");
  process.exit(2);
}
const cfg = {};
for (const line of readFileSync(file, "utf8").split("\n")) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m) cfg[m[1]] = m[2];
}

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
  return { res, cookie: cookieFrom(res), body: await res.json().catch(() => ({})) };
}

async function pin(cookie, pinValue) {
  const res = await fetch(`${APP_BASE}/api/auth/pin`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ pin: pinValue }),
  });
  return { res, cookie: cookieFrom(res) || cookie, body: await res.json().catch(() => ({})) };
}

async function get(path, cookie) {
  return fetch(`${APP_BASE}${path}`, {
    headers: cookie ? { cookie } : {},
    redirect: "manual",
  });
}

// ---- 1. Login as A; /api/me returns tenant A -------------------------------
{
  const { res, cookie, body } = await login(cfg.A_EMAIL, cfg.A_PASSWORD);
  let me = null;
  if (cookie) {
    const meRes = await get("/api/me", cookie);
    me = await meRes.json().catch(() => null);
  }
  const ok =
    res.status === 200 &&
    body.tenantId === cfg.A_TENANT_ID &&
    me?.tenant?.id === cfg.A_TENANT_ID &&
    me?.tenant?.name === cfg.A_TENANT_NAME;
  report(
    ok,
    "1. login as A works, /api/me returns tenant A",
    `login=${res.status}, me.tenant=${me?.tenant?.name ?? "none"}`,
  );
}

// ---- 4 + 2. Wrong PIN fails, correct PIN succeeds; home shows only own branch
async function fullSession(tag) {
  const { cookie } = await login(cfg[`${tag}_EMAIL`], cfg[`${tag}_PASSWORD`]);
  const wrongPin = cfg[`${tag}_PIN`] === "9999" ? "9998" : "9999";
  const wrong = await pin(cookie, wrongPin);
  const right = await pin(wrong.cookie, cfg[`${tag}_PIN`]);
  return { wrong, right };
}
{
  const a = await fullSession("A");
  report(
    a.wrong.res.status === 401 && a.right.res.status === 200,
    "4. PIN verify: wrong PIN rejected (401), correct PIN succeeds (200) [tenant A]",
    `wrong=${a.wrong.res.status}, correct=${a.right.res.status}`,
  );
  const homeRes = await get("/", a.right.cookie);
  const html = await homeRes.text();
  report(
    homeRes.status === 200 &&
      html.includes(cfg.A_BRANCH_NAME) &&
      !html.includes(cfg.B_BRANCH_NAME),
    "2. A's home lists only A's branch",
    `status=${homeRes.status}, hasA=${html.includes(cfg.A_BRANCH_NAME)}, hasB=${html.includes(cfg.B_BRANCH_NAME)}`,
  );
}
{
  const b = await fullSession("B");
  const homeRes = await get("/", b.right.cookie);
  const html = await homeRes.text();
  report(
    homeRes.status === 200 &&
      html.includes(cfg.B_BRANCH_NAME) &&
      !html.includes(cfg.A_BRANCH_NAME),
    "2b. B's home lists only B's branch",
    `status=${homeRes.status}, hasB=${html.includes(cfg.B_BRANCH_NAME)}, hasA=${html.includes(cfg.A_BRANCH_NAME)}`,
  );
}

// ---- 5. Unauthenticated / redirects to /login ------------------------------
{
  const res = await get("/", null);
  const loc = res.headers.get("location") || "";
  report(
    (res.status === 307 || res.status === 302 || res.status === 308) &&
      loc.includes("/login"),
    "5. unauthenticated / redirects to /login",
    `status=${res.status}, location=${loc}`,
  );
}

console.log(failures === 0 ? "ALL HTTP ASSERTIONS PASSED" : `${failures} HTTP ASSERTION(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
