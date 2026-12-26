import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  SYNC_COMPARE_GROUPS,
  buildCompareResult,
  compareCounts,
  computeLocalCounts,
} from "./sync-compare.mjs";
import { pushOutbox, queueOutbox } from "./sync.mjs";

// Owner Dec 26, 2026: a sync run said "finished" while most of
// the data never reached live (a 502 stopped the push after 46
// of 74,336 records) and the owner had no way to see what was
// missing or whether both sides matched. These tests pin the
// three parts of the fix: transient retries inside the run,
// truthful finish signals, and the Offline vs Live check.

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");

function counts(overrides = {}) {
  const base = {};
  for (const g of SYNC_COMPARE_GROUPS) base[g.key] = { count: 0, sum: null };
  return { ...base, ...overrides };
}

test("compare: identical sides are same, group by group", () => {
  const side = counts({
    products: { count: 46884, sum: 123456789 },
    stockBatches: { count: 920, sum: 41833.464 },
    sales: { count: 126, sum: 9876500 },
  });
  const diff = compareCounts(side, JSON.parse(JSON.stringify(side)));
  assert.equal(diff.same, true);
  assert.equal(diff.missingOnLive, false);
  assert.equal(diff.extraOnLive, false);
  assert.ok(diff.rows.every((r) => r.status === "same"));
});

test("compare: records only offline are missing on live, with the label kept", () => {
  const diff = compareCounts(
    counts({ products: { count: 46884, sum: 5 } }),
    counts({ products: { count: 46, sum: 5 } }),
  );
  const row = diff.rows.find((r) => r.key === "products");
  assert.equal(row.status, "offline-more");
  assert.equal(row.label, "Products & Prices");
  assert.equal(diff.same, false);
  assert.equal(diff.missingOnLive, true);
});

test("compare: equal counts with different totals are different (a price changed on one side)", () => {
  const diff = compareCounts(
    counts({ products: { count: 10, sum: 1000 } }),
    counts({ products: { count: 10, sum: 900 } }),
  );
  assert.equal(diff.rows.find((r) => r.key === "products").status, "different");
  assert.equal(diff.missingOnLive, true);
  assert.equal(diff.same, false);
});

test("compare: extra records on live are reported, not hidden", () => {
  const diff = compareCounts(
    counts({ customers: { count: 6, sum: null } }),
    counts({ customers: { count: 9, sum: null } }),
  );
  assert.equal(diff.rows.find((r) => r.key === "customers").status, "live-more");
  assert.equal(diff.extraOnLive, true);
  assert.equal(diff.missingOnLive, false);
});

test("compare: an uncountable side is unknown — never claimed same", () => {
  const diff = compareCounts(counts(), null);
  assert.equal(diff.same, false);
  assert.equal(diff.checked, false);
  assert.equal(buildCompareResult(counts(), null), null);
});

test("local counts: every group is counted, a missing table is null not zero", async () => {
  const client = {
    async query(sql) {
      if (sql.includes("FROM products")) return { rows: [{ v: "46884" }] };
      if (sql.includes("FROM users")) throw new Error("no table");
      return { rows: [{ v: "3" }] };
    },
  };
  const local = await computeLocalCounts(client);
  assert.equal(local.products.count, 46884);
  assert.equal(local.users.count, null);
  assert.equal(local.customers.count, 3);
});

test("worker and server count the SAME group keys", () => {
  const route = read("../apps/app/app/api/offline-sync/counts/route.ts");
  for (const g of SYNC_COMPARE_GROUPS) {
    assert.ok(
      route.includes(`${g.key}: {`),
      `server counts route is missing group ${g.key}`,
    );
  }
});

// --- pushOutbox transient retry --------------------------------

function fakeDb() {
  const rows = [];
  return {
    rows,
    async query(sql, params = []) {
      if (sql.startsWith("ALTER TABLE")) return { rows: [] };
      if (sql.includes("INSERT INTO offline_outbox")) {
        const [tenant_id, branch_id, entity, entity_id, action, payload] = params;
        const row = { id: `row-${rows.length + 1}`, tenant_id, branch_id, entity, entity_id, action, payload: JSON.parse(payload), synced_at: null, attempts: 0, parked_at: null, park_reason: null, last_error: null };
        rows.push(row);
        return { rows: [row] };
      }
      if (sql.includes("count(*)::int AS n FROM offline_outbox")) {
        return { rows: [{ n: rows.filter((r) => !r.synced_at && !r.parked_at).length }] };
      }
      if (sql.includes("park_reason FROM offline_outbox")) {
        return { rows: [{ n: 0, last_error: null }] };
      }
      if (sql.includes("FROM offline_outbox")) {
        return { rows: rows.filter((r) => !r.synced_at && !r.parked_at).slice(0, params[0]) };
      }
      if (sql.includes("SET synced_at = now()")) {
        const row = rows.find((r) => r.id === params[0]);
        row.synced_at = new Date(); row.attempts++; row.last_error = null;
        return { rows: [] };
      }
      if (sql.includes("SET last_error = $2")) {
        const row = rows.find((r) => r.id === params[0]);
        row.last_error = params[1];
        return { rows: [] };
      }
      if (sql.includes("parked_at = now()")) {
        const row = rows.find((r) => r.id === params[0]);
        row.attempts++; row.last_error = params[1];
        row.parked_at = new Date(); row.park_reason = params[1];
        return { rows: [] };
      }
      if (sql.includes("SET attempts = attempts + 1")) {
        const row = rows.find((r) => r.id === params[0]);
        row.attempts++; row.last_error = params[1];
        return { rows: [] };
      }
      if (sql.includes("offline_sync_state")) return { rows: [] };
      throw new Error(`unexpected sql: ${sql}`);
    },
  };
}

test("push retry: a brief 502 window is ridden out inside the run, the row then goes", async () => {
  const db = fakeDb();
  await queueOutbox(db, { tenantId: "t1", branchId: "b1", entity: "sale", entityId: "bill-1", payload: {} });
  let calls = 0;
  const sleeps = [];
  const out = await pushOutbox(
    db,
    async () => (++calls <= 2 ? { ok: false, error: "http-502", status: 502 } : { ok: true }),
    100,
    { retryDelaysMs: [10, 20, 30], sleep: async (ms) => { sleeps.push(ms); } },
  );
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [10, 20]);
  assert.equal(out.pushed, 1);
  assert.equal(out.remaining, 0);
  assert.equal(out.error, undefined);
  assert.equal(db.rows[0].attempts, 1); // only the accepted push counts
});

test("push retry: a server that stays down still stops the run with the reason, nothing parked", async () => {
  const db = fakeDb();
  await queueOutbox(db, { tenantId: "t1", branchId: "b1", entity: "sale", entityId: "bill-1", payload: {} });
  let calls = 0;
  const out = await pushOutbox(
    db,
    async () => { calls++; return { ok: false, error: "http-502", status: 502 }; },
    100,
    { retryDelaysMs: [1, 1], sleep: async () => {} },
  );
  assert.equal(calls, 3); // first try + 2 retries, then stop
  assert.equal(out.pushed, 0);
  assert.equal(out.remaining, 1);
  assert.equal(out.error, "http-502");
  assert.equal(db.rows[0].attempts, 0);
  assert.equal(db.rows[0].parked_at, null);
});

test("push retry: a permanent rejection never retries and counts its attempt at once", async () => {
  const db = fakeDb();
  await queueOutbox(db, { tenantId: "t1", branchId: "b1", entity: "sale", entityId: "bill-1", payload: {} });
  let calls = 0;
  const out = await pushOutbox(
    db,
    async () => { calls++; return { ok: false, error: "bad bill", status: 422 }; },
    100,
    { retryDelaysMs: [1, 1, 1], sleep: async () => {} },
  );
  assert.equal(calls, 1);
  assert.equal(out.remaining, 1);
  assert.equal(db.rows[0].attempts, 1);
});

// --- truthful finish + wiring pins ------------------------------

test("worker: resend mode, push retries and the honest finish are wired", () => {
  const worker = read("./sync-worker.mjs");
  assert.match(worker, /runMode === "resend"/);
  assert.match(worker, /retryDelaysMs: \[3000, 8000, 20000, 45000\]/);
  assert.match(worker, /runCompare\(\)/);
  // The normal run's ok must take the push error and the
  // still-waiting count into account — never ok on those alone.
  assert.match(worker, /!pushed\.error && !pullSkipped && pendingAllowed === 0/);
  const categories = read("./sync-categories.mjs");
  assert.match(categories, /"resend"/);
});

test("popup: a stopped run can never render as Sync finished; Send Again and the check table exist", () => {
  const report = read("../apps/app/app/components/SyncReport.tsx");
  assert.match(report, /Sync did not finish/);
  assert.match(report, /progress\?\.ok === false/);
  assert.match(report, /Offline vs Live — is the data the same\?/);
  const shell = read("../apps/app/app/components/AppShell.tsx");
  assert.match(shell, /"resend", "Send Again — Send the Missing Data \(Offline to Online\)"/);
  assert.match(shell, /SyncCompareTable/);
});

test("desktop: resend reaches the worker and a long upload is not killed at 15 minutes", () => {
  const main = read("./desktop/main.cjs");
  assert.match(main, /"upload-first", "resend"/);
  assert.match(main, /compare: status\.compare \?\? null/);
  assert.doesNotMatch(main, /timed out after 15 minutes/);
  assert.match(main, /no progress for/);
});
