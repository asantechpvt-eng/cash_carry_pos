import { test } from "node:test";
import assert from "node:assert/strict";
import {
  queueOutbox,
  pushOutbox,
  pendingOutboxCount,
  pendingCountForAllow,
  parkedOutboxCount,
  isPermanentPushFailure,
  OUTBOX_MAX_ATTEMPTS,
} from "./sync.mjs";

// In-memory stand-in for the offline_outbox table.
function fakeDb() {
  const rows = [];
  return {
    rows,
    async query(sql, params = []) {
      if (sql.startsWith("ALTER TABLE")) return { rows: [] };
      if (sql.includes("INSERT INTO offline_outbox")) {
        const [tenant_id, branch_id, entity, entity_id, action, payload] = params;
        const existing = rows.find((r) => r.entity === entity && r.entity_id === entity_id && r.action === action);
        if (existing) { existing.payload = JSON.parse(payload); return { rows: [existing] }; }
        const row = { id: `row-${rows.length + 1}`, tenant_id, branch_id, entity, entity_id, action, payload: JSON.parse(payload), synced_at: null, attempts: 0, parked_at: null, park_reason: null, last_error: null };
        rows.push(row);
        return { rows: [row] };
      }
      if (sql.includes("count(*)::int AS n FROM offline_outbox")) {
        return { rows: [{ n: rows.filter((r) => !r.synced_at && !r.parked_at).length }] };
      }
      if (sql.includes("park_reason FROM offline_outbox")) {
        const parked = rows.filter((r) => r.parked_at && !r.synced_at);
        return { rows: [{ n: parked.length, last_error: parked.at(-1)?.park_reason ?? null }] };
      }
      if (sql.includes("table_name")) {
        return { rows: rows.filter((r) => !r.synced_at && !r.parked_at).map((r) => ({ entity: r.entity, table_name: r.payload?.table ?? null })) };
      }
      if (sql.includes("FROM offline_outbox")) {
        return { rows: rows.filter((r) => !r.synced_at && !r.parked_at).slice(0, params[0]) };
      }
      if (sql.includes("SET synced_at = now()")) {
        const row = rows.find((r) => r.id === params[0]);
        row.synced_at = new Date(); row.attempts++; row.last_error = null;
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
      if (sql.includes("SET last_error = $2")) {
        const row = rows.find((r) => r.id === params[0]);
        row.last_error = params[1];
        return { rows: [] };
      }
      if (sql.includes("offline_sync_state")) return { rows: [] };
      throw new Error(`unexpected sql: ${sql}`);
    },
  };
}

test("outbox: queue, push, dedupe by entity_id, failure keeps queue", async () => {
  const db = fakeDb();
  await queueOutbox(db, { tenantId: "t1", branchId: "b1", entity: "sale", entityId: "uuid-1", payload: { totalPaisa: 468000 } });
  // Re-queue same sale (same client UUID) updates, never duplicates.
  await queueOutbox(db, { tenantId: "t1", branchId: "b1", entity: "sale", entityId: "uuid-1", payload: { totalPaisa: 468000 } });
  assert.equal(db.rows.length, 1);

  const received = new Map();
  const receiver = async (row) => {
    if (received.has(row.entity_id)) return { ok: true, duplicate: true };
    received.set(row.entity_id, row.payload);
    return { ok: true };
  };
  const first = await pushOutbox(db, receiver);
  assert.deepEqual(first, { pushed: 1, parked: 0, remaining: 0 });
  assert.equal(received.get("uuid-1").totalPaisa, 468000);
  const second = await pushOutbox(db, receiver);
  assert.deepEqual(second, { pushed: 0, parked: 0, remaining: 0 });

  await queueOutbox(db, { tenantId: "t1", branchId: "b1", entity: "sale", entityId: "uuid-2", payload: {} });
  const failed = await pushOutbox(db, async () => ({ ok: false, error: "offline" }));
  assert.equal(failed.pushed, 0);
  assert.equal(failed.parked, 0);
  assert.equal(failed.remaining, 1);
  assert.equal(db.rows[1].synced_at, null);
  assert.equal(db.rows[1].attempts, 1);
});

test("C2 quarantine: poison bill parks after attempts, rest drains, pull unblocked", async () => {
  const db = fakeDb();
  for (const id of ["poison", "good-1", "good-2"]) {
    await queueOutbox(db, { tenantId: "t1", branchId: "b1", entity: "sale", entityId: id, payload: {} });
  }
  const send = async (row) =>
    row.entity_id === "poison"
      ? { ok: false, error: "A product on this bill was not found", status: 422 }
      : { ok: true };
  // First push: the two good bills behind the poison bill drain
  // in the SAME run; the poison bill counts one attempt.
  const first = await pushOutbox(db, send);
  assert.deepEqual(first, {
    pushed: 2,
    parked: 0,
    remaining: 1,
    error: "A product on this bill was not found",
  });
  assert.equal(db.rows[0].attempts, 1);
  assert.equal(db.rows[0].parked_at, null);
  // Attempts 2..5: the fifth parks it with the reason kept.
  let last;
  for (let i = 2; i <= OUTBOX_MAX_ATTEMPTS; i++) last = await pushOutbox(db, send);
  assert.equal(last.pushed, 0);
  assert.equal(last.parked, 1);
  // Remaining excludes the parked bill: the stock pull may run.
  assert.equal(last.remaining, 0);
  assert.equal(db.rows[0].attempts, OUTBOX_MAX_ATTEMPTS);
  assert.equal(db.rows[0].park_reason, "A product on this bill was not found");
  assert.equal(db.rows[0].synced_at, null);
  assert.deepEqual(await parkedOutboxCount(db), {
    parked: 1,
    lastError: "A product on this bill was not found",
  });
  assert.equal(await pendingOutboxCount(db), 0);
  // A later push never retries the parked bill.
  let calls = 0;
  const again = await pushOutbox(db, async () => { calls++; return { ok: true }; });
  assert.equal(calls, 0);
  assert.deepEqual(again, { pushed: 0, parked: 0, remaining: 0 });
});

test("C2 transient/auth failures stop the push and never park", async () => {
  const db = fakeDb();
  for (const id of ["a", "b", "c"]) {
    await queueOutbox(db, { tenantId: "t1", branchId: "b1", entity: "sale", entityId: id, payload: {} });
  }
  for (const failure of [
    { ok: false, error: "unauthorized", status: 401 },
    { ok: false, error: "http-503", status: 503 },
    { ok: false, error: "rate", status: 429 },
  ]) {
    const out = await pushOutbox(db, async () => failure);
    assert.equal(out.pushed, 0);
    assert.equal(out.parked, 0);
    assert.equal(out.remaining, 3);
    assert.equal(out.error, failure.error);
  }
  // Network throw: same — stop, no attempt counted, nothing parked.
  const thrown = await pushOutbox(db, async () => { throw new Error("fetch failed"); });
  assert.equal(thrown.remaining, 3);
  assert.deepEqual(db.rows.map((r) => r.attempts), [0, 0, 0]);
  assert.deepEqual(db.rows.map((r) => r.parked_at), [null, null, null]);
  assert.equal(isPermanentPushFailure({ ok: false, status: 422 }), true);
  assert.equal(isPermanentPushFailure({ ok: false, status: 401 }), false);
  assert.equal(isPermanentPushFailure({ ok: false, status: 500 }), false);
  assert.equal(isPermanentPushFailure({ ok: false, retryable: true, status: 422 }), false);
});

test("C10 remaining counts every pending page, push drains past one page", async () => {
  const db = fakeDb();
  for (let i = 0; i < 250; i++) {
    await queueOutbox(db, { tenantId: "t1", branchId: "b1", entity: "sale", entityId: `bill-${i}`, payload: {} });
  }
  assert.equal(await pendingOutboxCount(db), 250);
  // A transient stop on the first bill reports all 250 remaining,
  // not the 100-row page.
  const stopped = await pushOutbox(db, async () => ({ ok: false, error: "down", status: 503 }), 100);
  assert.equal(stopped.remaining, 250);
  // A healthy push drains all three pages in one run.
  const drained = await pushOutbox(db, async () => ({ ok: true }), 100);
  assert.deepEqual(drained, { pushed: 250, parked: 0, remaining: 0 });
});

test("GAP-A3: pendingCountForAllow excludes push-OFF rows from the drain count", async () => {
  const db = fakeDb();
  await queueOutbox(db, { tenantId: "t1", branchId: "b1", entity: "sale", entityId: "s1", payload: {} });
  await queueOutbox(db, { tenantId: "t1", branchId: "b1", entity: "expense", entityId: "e1", payload: {} });
  assert.equal(await pendingOutboxCount(db), 2);
  // Only sales allowed: the OFF-category expense row must not
  // count as remaining, or Upload First Time could never drain.
  assert.equal(await pendingCountForAllow(db, (r) => r.entity === "sale"), 1);
  assert.equal(await pendingCountForAllow(db, () => true), 2);
  assert.equal(await pendingCountForAllow(db, null), 2);
});

test("GAP-A2/A3/B: worker drain + handled-mark rules (source pins)", async () => {
  const { readFileSync } = await import("node:fs");
  const worker = readFileSync(new URL("./sync-worker.mjs", import.meta.url), "utf8");
  // GAP-A2: parked rows block the first-upload stamp.
  assert.match(worker, /parkedNow\.parked === 0/);
  // GAP-A3: drain counts only rows the run was allowed to push.
  assert.match(worker, /pendingCountForAllow\(client, allowUp\)/);
  assert.match(worker, /remainingAllowed === 0/);
  // GAP-B: a live request is marked handled only by a run in
  // the request's own mode.
  assert.match(worker, /decision\.request && runMode === decision\.request\.mode/);
});

test("BATCH-1: master rows travel in batches, other entities stay one-by-one", async () => {
  const db = fakeDb();
  for (let i = 0; i < 5; i++) {
    await queueOutbox(db, { tenantId: "t1", branchId: "b1", entity: "master", entityId: `p-${i}`, payload: { table: "products" } });
  }
  await queueOutbox(db, { tenantId: "t1", branchId: "b1", entity: "sale", entityId: "bill-1", payload: {} });
  const batchCalls = [];
  const sendBatch = async (rows) => {
    batchCalls.push(rows.map((r) => r.entity_id));
    return rows.map(() => ({ ok: true }));
  };
  let singleCalls = 0;
  const send = async () => { singleCalls++; return { ok: true }; };
  const res = await pushOutbox(db, send, 500, { sendBatch, batchSize: 2 });
  assert.deepEqual(res, { pushed: 6, parked: 0, remaining: 0 });
  // 5 master rows in batches of at most 2 -> 3 batch requests,
  // never one request per row.
  assert.equal(batchCalls.length, 3);
  assert.ok(batchCalls.every((c) => c.length <= 2));
  assert.equal(singleCalls, 1); // the sale kept the exact single-row path
  assert.ok(db.rows.every((r) => r.synced_at));
});

test("BATCH-2: one parked row inside a batch keeps its own outcome", async () => {
  const db = fakeDb();
  for (let i = 0; i < 3; i++) {
    await queueOutbox(db, { tenantId: "t1", branchId: "b1", entity: "master", entityId: `p-${i}`, payload: { table: "products" } });
  }
  const sendBatch = async (rows) =>
    rows.map((r) => (r.entity_id === "p-1" ? { ok: false, error: "clash", status: 422 } : { ok: true }));
  const res = await pushOutbox(db, async () => ({ ok: true }), 500, { sendBatch, batchSize: 200 });
  assert.equal(res.pushed, 2);
  assert.equal(res.remaining, 1);
  const bad = db.rows.find((r) => r.entity_id === "p-1");
  assert.equal(bad.synced_at, null);
  assert.equal(bad.attempts, 1);
  assert.equal(bad.last_error, "clash");
  assert.ok(db.rows.filter((r) => r.entity_id !== "p-1").every((r) => r.synced_at));
});

test("BATCH-3: a server without batch support falls back to one-by-one", async () => {
  const db = fakeDb();
  for (let i = 0; i < 3; i++) {
    await queueOutbox(db, { tenantId: "t1", branchId: "b1", entity: "master", entityId: `p-${i}`, payload: { table: "products" } });
  }
  const sendBatch = async () => ({ fallback: true, ok: false, error: "entity-not-yet-supported:undefined", status: 422 });
  let singleCalls = 0;
  const send = async () => { singleCalls++; return { ok: true }; };
  const res = await pushOutbox(db, send, 500, { sendBatch, batchSize: 200 });
  assert.deepEqual(res, { pushed: 3, parked: 0, remaining: 0 });
  assert.equal(singleCalls, 3);
  assert.ok(db.rows.every((r) => r.synced_at && !r.parked_at));
});

test("BATCH-4: a batch-level transient failure stops the run, stamps nothing", async () => {
  const db = fakeDb();
  for (let i = 0; i < 4; i++) {
    await queueOutbox(db, { tenantId: "t1", branchId: "b1", entity: "master", entityId: `p-${i}`, payload: { table: "products" } });
  }
  const sendBatch = async () => ({ ok: false, error: "http-502", status: 502 });
  const res = await pushOutbox(db, async () => ({ ok: true }), 500, { sendBatch, batchSize: 200 });
  assert.equal(res.pushed, 0);
  assert.equal(res.remaining, 4);
  assert.equal(res.error, "http-502");
  assert.ok(db.rows.every((r) => !r.synced_at));
  assert.equal(db.rows[0].last_error, "http-502");
});
