// Sync solid guarantee (owner Dec 28, 2026): chaaron points ek
// hi final build mein —
//  1. Waiting sirf asal missing data: the status count sweeps
//     stale queue entries BEFORE counting (pinned in
//     sync-worker.mjs's syncStatus).
//  2. Worker beech mein mare to import khud resume ho: a full
//     import writes its START marker before the first fetch,
//     so death at "Preparing…" leaves proof it began, and the
//     worker's auto run resumes it (importWasStarted).
//  3. First-choice gate: ONE completed manual import stamps
//     full_import_completed_at — the gate opens permanently
//     for that server (decideSyncRun then runs auto deltas).
//  4. Death before the first page must NOT stamp completion
//     and must NOT lose the started marker.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { importLiveData, importWasStarted } from "./live-import.mjs";
import { decideSyncRun } from "./sync-categories.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const workerSrc = readFileSync(join(here, "sync-worker.mjs"), "utf8");

const TENANT = "11111111-1111-4111-8111-111111111111";
const SRC = "22222222-2222-4222-8222-222222222222";
const SNAP = "2026-12-28T00:00:00.000Z";

test("importWasStarted: marker or any table progress counts, nothing else does", () => {
  assert.equal(importWasStarted(null), false);
  assert.equal(importWasStarted(undefined), false);
  assert.equal(importWasStarted({}), false);
  assert.equal(importWasStarted({ mode: "full", tables: {} }), false);
  assert.equal(importWasStarted({ mode: "full", tables: {}, startedAt: SNAP }), true);
  assert.equal(importWasStarted({ mode: "full", tables: { products: { done: false } } }), true);
});

test("worker auto-resumes a started import and sweeps stale entries before counting waiting", () => {
  // Auto-resume branch exists and keys off the started marker.
  assert.match(workerSrc, /resuming the owner's unfinished import automatically/);
  assert.match(workerSrc, /importWasStarted\(progressRow\.rows\[0\]\?\.import_progress\)/);
  assert.match(workerSrc, /decision = \{ mode: "import-all", request: null \}/);
  // Waiting honesty: syncStatus sweeps before it counts.
  const statusAt = workerSrc.indexOf("export async function syncStatus");
  assert.ok(statusAt > 0);
  const statusBody = workerSrc.slice(statusAt, statusAt + 2600);
  const sweepAt = statusBody.indexOf("pruneStaleMasterOutbox");
  const countAt = statusBody.indexOf("WHERE synced_at IS NULL AND parked_at IS NULL");
  assert.ok(sweepAt > 0 && countAt > sweepAt, "sweep must run before the pending count");
  assert.match(statusBody, /pruneStaleOutbox\(client, \(\) => \{\}\)/);
});

/** Fake local DB for importLiveData: a fresh shop, no import
 *  state. Records every offline_sync_state write. */
function fakeDb() {
  const stateWrites = [];
  let state = {
    last_pull_at: null,
    source_tenant_id: null,
    full_import_completed_at: null,
    import_progress: null,
    category_pull_at: {},
    tombstone_cursor: null,
  };
  const client = {
    async query(sql, params = []) {
      if (sql.includes("FROM tenants")) return { rows: [{ id: TENANT }], rowCount: 1 };
      if (sql.includes("SELECT last_pull_at, source_tenant_id")) {
        return { rows: [{ ...state }], rowCount: 1 };
      }
      if (sql.startsWith("UPDATE offline_sync_state")) {
        stateWrites.push({ sql, params });
        if (sql.includes("SET import_progress = $1")) {
          state = { ...state, import_progress: JSON.parse(params[0]) };
        }
        if (sql.includes("full_import_completed_at = CASE")) {
          // Final state write of a completed import run.
          state = {
            ...state,
            last_pull_at: params[3] ? (params[0] ?? state.last_pull_at) : state.last_pull_at,
            import_progress: params[3] ? null : state.import_progress,
            full_import_completed_at: params[3]
              ? (state.full_import_completed_at ?? params[0])
              : state.full_import_completed_at,
          };
        }
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
  };
  return { client, stateWrites, getState: () => state };
}

const emptyPage = async () => ({
  ok: true,
  snapshotAt: SNAP,
  sourceTenantId: SRC,
  rows: [],
  nextCursor: null,
  hasMore: false,
});

test("an import that dies at Preparing leaves the start marker and NO completion stamp", async () => {
  const db = fakeDb();
  const dyingFetch = async () => {
    throw new Error("socket hang up");
  };
  await assert.rejects(
    () => importLiveData({ client: db.client, fetchPage: dyingFetch, log: () => {} }),
    /socket hang up/,
  );
  const markerWrite = db.stateWrites.find(
    (w) => w.sql.includes("SET import_progress = $1") && w.params[0]?.includes("startedAt"),
  );
  assert.ok(markerWrite, "the start marker must be written before the first fetch");
  assert.equal(db.getState().full_import_completed_at, null);
  assert.equal(importWasStarted(db.getState().import_progress), true);
});

test("one completed manual import registers the first choice — the gate opens for good", async () => {
  const db = fakeDb();
  const out = await importLiveData({ client: db.client, fetchPage: emptyPage, log: () => {} });
  assert.equal(out.mode, "full");
  assert.ok(db.getState().full_import_completed_at, "completion stamp must be set");
  assert.equal(db.getState().import_progress, null, "progress clears on completion");
  // The gate itself: with the stamp, an auto run proceeds as a
  // delta instead of waiting for a choice that was already made.
  const decision = decideSyncRun({
    mode: "auto",
    fullImportCompletedAt: db.getState().full_import_completed_at,
    syncRequest: null,
    handledRequestAt: null,
  });
  assert.deepEqual(decision, { mode: "selected", request: null });
});

test("a resumed import adopts the saved progress instead of restarting", async () => {
  const db = fakeDb();
  // Simulate a first import that committed one table's page,
  // then died: saved progress with the tenants table done.
  const seeded = {
    mode: "full",
    forced: false,
    snapshotAt: SNAP,
    startedAt: "2026-12-27T14:05:00.000Z",
    tables: { tenants: { cursor: null, done: true, count: 1 } },
  };
  const inner = db.client;
  const client = {
    async query(sql, params = []) {
      if (sql.includes("SELECT last_pull_at, source_tenant_id")) {
        return {
          rows: [{
            last_pull_at: null,
            source_tenant_id: SRC,
            full_import_completed_at: null,
            import_progress: seeded,
            category_pull_at: {},
            tombstone_cursor: null,
          }],
          rowCount: 1,
        };
      }
      return inner.query(sql, params);
    },
  };
  const fetched = [];
  const fetchPage = async (table) => {
    fetched.push(table);
    return emptyPage();
  };
  const out = await importLiveData({ client, fetchPage, log: () => {} });
  assert.equal(out.mode, "full");
  assert.ok(!fetched.includes("tenants"), "a done table is never re-fetched on resume");
  assert.equal(out.counts.tenants, 1, "the saved count carries into the resumed run");
});
