// Phase 5 load test (STAGING ONLY) — the strong plan's gate:
// 50 concurrent tills × (open session -> 4 orders -> pay each).
//
// Setup (tenant owner, once): one tax profile, two items, one cash
// method are ensured (created with a per-run suffix if missing).
// Then all 50 seeded cashiers run CONCURRENTLY: login, open session,
// create 4 orders (client totals computed by hand from the fixture
// prices — no tax/service fixtures are touched, the tenant's default
// tax profile may add tax; the create call's TOTAL_MISMATCH guard
// would catch arithmetic drift, so totals here are computed from the
// owner's own /api/till/state snapshot instead), pay each in cash.
//
// Reports: per-operation success counts, error tally, p50/p95
// latency for order-create and pay. Exit code 0 only at 100%.
//
// Usage: node load-test.mjs <STAGING_TEST_USERS.txt>
// Env:   APP_BASE (default http://app_staging:3000)
// Reads: scripts/.phase5-load-users.txt (written by phase5-seed.mjs).

import { readFileSync } from "node:fs";

const APP_BASE = process.env.APP_BASE || "http://app_staging:3000";
const file = process.argv[2];
if (!file) {
  console.error("usage: node load-test.mjs <STAGING_TEST_USERS.txt>");
  process.exit(2);
}
const cfg = {};
for (const line of readFileSync(file, "utf8").split("\n")) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m) cfg[m[1]] = m[2];
}
const loadCfg = {};
const fragPath = new URL("./.phase5-load-users.txt", import.meta.url).pathname;
for (const line of readFileSync(fragPath, "utf8").split("\n")) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m) loadCfg[m[1]] = m[2];
}
const TILLS = Number(loadCfg.LOAD_COUNT || 50);
const ORDERS_PER_TILL = 4;

function cookieFrom(res) {
  const set = res.headers.get("set-cookie") || "";
  const m = set.match(/asantech_session=([^;]+)/);
  return m ? `asantech_session=${m[1]}` : null;
}
async function timed(fn) {
  const t0 = performance.now();
  try {
    const out = await fn();
    return { ok: true, ms: performance.now() - t0, out };
  } catch (e) {
    return { ok: false, ms: performance.now() - t0, error: String(e?.message ?? e) };
  }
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
function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Math.round(sorted[idx]);
}
function summarize(label, samples) {
  const oks = samples.filter((s) => s.ok);
  const sorted = oks.map((s) => s.ms).sort((a, b) => a - b);
  const errors = {};
  for (const s of samples) if (!s.ok) errors[s.error] = (errors[s.error] ?? 0) + 1;
  console.log(
    `${label}: n=${samples.length} ok=${oks.length} fail=${samples.length - oks.length} ` +
    `p50=${percentile(sorted, 50)}ms p95=${percentile(sorted, 95)}ms max=${sorted.length ? Math.round(sorted[sorted.length - 1]) : 0}ms`,
  );
  for (const [e, n] of Object.entries(errors)) console.log(`    error ×${n}: ${e}`);
  return { total: samples.length, ok: oks.length };
}

// ---- owner setup ------------------------------------------------------------
const TS = Date.now().toString(36);
const owner = await (async () => {
  const res = await fetch(`${APP_BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: cfg.A_EMAIL, password: cfg.A_PASSWORD }),
  });
  return cookieFrom(res);
})();
if (!owner) {
  console.log("FAIL  owner login failed");
  process.exit(1);
}
const branchId = loadCfg.LOAD_BRANCH_ID;
const gst = await call(owner, "POST", "/api/settings/tax-profiles", {
  name: `LT GST ${TS}`, ratePercent: 18, isDefault: true,
});
const gstId = gst.data?.taxProfile?.id;
const itemA = await call(owner, "POST", "/api/menu/items", {
  name: `LT Item A ${TS}`, price: "300", taxProfileId: gstId,
});
const itemB = await call(owner, "POST", "/api/menu/items", {
  name: `LT Item B ${TS}`, price: "150", taxProfileId: gstId,
});
const cash = await call(owner, "POST", "/api/settings/payment-methods", {
  name: `LT Cash ${TS}`, type: "cash",
});
const cashId = cash.data?.paymentMethod?.id;
const itemAId = itemA.data?.item?.id;
const itemBId = itemB.data?.item?.id;
if (!itemAId || !itemBId || !cashId || !branchId) {
  console.log("FAIL  load fixtures incomplete");
  process.exit(1);
}

// Expected grand total for the fixture cart, computed the way the
// server will: subtotal 2×300 + 1×150 = 750.00; no service charges are
// created by this test, but the tenant may already have some from
// other suites — read the owner's till state and reuse ITS engine
// output instead of guessing: create one probe order as the owner.
const probeSession = await call(owner, "POST", "/api/till/sessions", {
  branchId, openingFloat: "0",
});
let fixtureTotal = null;
{
  // The owner might already hold an open session from another suite;
  // the 409 body carries it.
  const sid = probeSession.data?.session?.id ?? probeSession.data?.session?.id;
  const probe = await call(owner, "POST", "/api/till/orders", {
    branchId, tillSessionId: sid, type: "takeaway",
    lines: [
      { itemId: itemAId, qty: 2 },
      { itemId: itemBId, qty: 1 },
    ],
  });
  fixtureTotal = probe.data?.order?.grand_total_paisa ?? null;
  if (probe.data?.order?.id) {
    await call(owner, "POST", `/api/till/orders/${probe.data.order.id}/void`, {
      reason: "load test probe",
    });
  }
  if (sid) await call(owner, "POST", `/api/till/sessions/${sid}/close`, { blindCount: "0" });
}
if (!fixtureTotal) {
  console.log("FAIL  could not establish the fixture order total");
  process.exit(1);
}
console.log(`load test: ${TILLS} tills × ${ORDERS_PER_TILL} orders, fixture total=${fixtureTotal} paisa`);

// ---- the storm ---------------------------------------------------------------
const createSamples = [];
const paySamples = [];
const sessionSamples = [];
async function runTill(i) {
  const n = String(i).padStart(2, "0");
  const email = `${loadCfg.LOAD_PREFIX}${n}@phase5.test`;
  const loginRes = await fetch(`${APP_BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: loadCfg.LOAD_PASSWORD }),
  });
  const cookie = cookieFrom(loginRes);
  if (!cookie) {
    sessionSamples.push({ ok: false, ms: 0, error: `login failed for till ${n}` });
    return;
  }
  const opened = await timed(() => call(cookie, "POST", "/api/till/sessions", {
    branchId, openingFloat: "1000",
  }));
  // 201 = fresh session; 409 SESSION_ALREADY_OPEN (the body carries
  // the existing session) is equally a working till — re-runs reuse
  // the session the previous storm left open.
  const sessionOk = opened.ok &&
    (opened.out.status === 201 ||
      (opened.out.status === 409 && Boolean(opened.out.data?.session?.id)));
  sessionSamples.push({ ok: sessionOk, ms: opened.ms, error: opened.ok ? `session HTTP ${opened.out.status}` : opened.error });
  const sessionId = opened.out?.data?.session?.id;
  if (!sessionId) return;
  for (let k = 0; k < ORDERS_PER_TILL; k++) {
    const created = await timed(() => call(cookie, "POST", "/api/till/orders", {
      branchId, tillSessionId: sessionId, type: "takeaway",
      lines: [
        { itemId: itemAId, qty: 2 },
        { itemId: itemBId, qty: 1 },
      ],
    }));
    const orderId = created.out?.data?.order?.id;
    createSamples.push({
      ok: created.ok && created.out.status === 201,
      ms: created.ms,
      error: created.ok ? `create HTTP ${created.out.status} ${created.out.data?.code ?? ""}` : created.error,
    });
    if (!orderId) continue;
    const paid = await timed(() => call(cookie, "POST", `/api/till/orders/${orderId}/pay`, {
      payments: [{ paymentMethodId: cashId, amountPaisa: fixtureTotal, tenderedPaisa: fixtureTotal }],
    }));
    paySamples.push({
      ok: paid.ok && paid.out.status === 200,
      ms: paid.ms,
      error: paid.ok ? `pay HTTP ${paid.out.status} ${paid.out.data?.code ?? ""}` : paid.error,
    });
  }
}

const started = Date.now();
await Promise.all(Array.from({ length: TILLS }, (_, i) => runTill(i + 1)));
const wallMs = Date.now() - started;

console.log(`wall time for the full storm: ${wallMs}ms`);
const s1 = summarize("sessions ", sessionSamples);
const s2 = summarize("create   ", createSamples);
const s3 = summarize("pay      ", paySamples);
const totalOps = s1.total + s2.total + s3.total;
const okOps = s1.ok + s2.ok + s3.ok;
console.log(`RESULT LOAD total=${totalOps} ok=${okOps} success=${((okOps / totalOps) * 100).toFixed(2)}%`);
if (okOps !== totalOps) {
  console.log("== LOAD TEST: FAILURES PRESENT ==");
  process.exit(1);
}
console.log("== LOAD TEST: 100% SUCCESS ==");
