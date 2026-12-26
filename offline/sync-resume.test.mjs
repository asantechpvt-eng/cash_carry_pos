// Sync resume + presence (owner Dec 27, 2026): "live par
// pehle hi 7,662 products aa chuke thay, dobara sync start
// kia to counting phir start se shuru ho gayi... jo record
// pehle hi live par hai woh dobara na jaye, na waiting mein
// ginna jaye — sync resume ho, restart na ho."
//
// Pins:
//  * queueAllMasters with a presence verdict SKIPS rows the
//    server already holds at the same/newer version (never
//    queued, a pending outbox row settles in place) and
//    queues only what the server is missing or holds older.
//  * With the check unavailable (null), every row queues —
//    the old behaviour is the fallback, never a smaller send.
//  * A master tombstone for a row the server no longer holds
//    settles without travelling; one the server still holds
//    stays queued.
//  * History entries carry alreadyOnLive + running, and a
//    run's incremental entry replaces itself by timestamp.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  masterEntityId,
  queueAllMasters,
  settleMasterTombstones,
} from "./master-queue.mjs";
import {
  buildSyncHistoryEntry,
  parseSyncHistory,
  upsertSyncHistoryEntry,
} from "./sync-history.mjs";

const TENANT = "11111111-1111-4111-8111-111111111111";
const P = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Fake local DB: products p1 (old), p2 (edited after the
 *  server's copy), p3 (never sent). Everything else empty. */
function fakeDb() {
  const products = [
    { id: P(1), tenant_id: TENANT, sku: "A1", updated_at: "2026-12-20T10:00:00.000Z" },
    { id: P(2), tenant_id: TENANT, sku: "A2", updated_at: "2026-12-27T01:00:00.000Z" },
    { id: P(3), tenant_id: TENANT, sku: "A3", updated_at: "2026-12-27T01:30:00.000Z" },
  ];
  const inserted = [];
  const settled = [];
  const client = {
    async query(sql, params = []) {
      if (sql.includes("FROM tenants")) return { rows: [{ id: TENANT }] };
      if (sql.includes("SELECT * FROM products")) return { rows: products };
      if (sql.startsWith("SELECT * FROM")) return { rows: [] };
      if (sql.includes("INSERT INTO offline_outbox")) {
        inserted.push(params);
        return { rows: [] };
      }
      if (sql.includes("UPDATE offline_outbox") && sql.includes("synced_at = now()")) {
        settled.push(params[0]);
        return { rows: [] };
      }
      return { rows: [] };
    },
  };
  return { client, inserted, settled };
}

test("presence: already-on-live rows never queue, missing/older rows do", async () => {
  const { client, inserted, settled } = fakeDb();
  // Server verdicts: p1 held at the SAME version, p2 held
  // OLDER than the local edit, p3 not held at all.
  const presence = async (table, entries) => {
    if (table !== "products") return new Map();
    const m = new Map();
    for (const e of entries) {
      if (e.entityId === P(1)) m.set(e.entityId, { exists: true, updatedAt: "2026-12-20T10:00:00.000Z" });
      else if (e.entityId === P(2)) m.set(e.entityId, { exists: true, updatedAt: "2026-12-26T10:00:00.000Z" });
      else m.set(e.entityId, { exists: false, updatedAt: null });
    }
    return m;
  };
  const out = await queueAllMasters(client, () => {}, { presence });
  assert.equal(out.alreadyOnLive, 1, "only p1 was already on live at its version");
  assert.equal(out.queued, 2, "p2 (edited since) and p3 (new) queue");
  const queuedIds = inserted.map((p) => p[2]);
  assert.deepEqual(queuedIds.sort(), [P(2), P(3)].sort());
  assert.deepEqual(settled, [P(1)], "p1's pending row settles in place, unsent");
});

test("presence unavailable: every row queues, exactly the old behaviour", async () => {
  const { client, inserted } = fakeDb();
  const out = await queueAllMasters(client, () => {}, { presence: async () => null });
  assert.equal(out.alreadyOnLive, 0);
  assert.equal(out.queued, 3);
  assert.equal(inserted.length, 3);
});

test("no presence option at all: every row queues", async () => {
  const { client, inserted } = fakeDb();
  const out = await queueAllMasters(client, () => {});
  assert.equal(out.queued, 3);
  assert.equal(inserted.length, 3);
});

test("tombstones: gone-on-live settles, still-on-live stays queued", async () => {
  const rows = [
    { id: "ob-1", entity_id: P(9), payload: { table: "products", pk: { id: P(9) }, deleted: true } },
    { id: "ob-2", entity_id: P(10), payload: { table: "products", pk: { id: P(10) }, deleted: true } },
  ];
  const settledIds = [];
  const client = {
    async query(sql, params = []) {
      if (sql.includes("SELECT id, entity_id, payload FROM offline_outbox")) {
        return { rows };
      }
      if (sql.includes("UPDATE offline_outbox")) {
        settledIds.push(params[0]);
        return { rows: [] };
      }
      return { rows: [] };
    },
  };
  const presence = async (table, entries) => {
    const m = new Map();
    for (const e of entries) {
      m.set(e.entityId, e.entityId === P(9)
        ? { exists: false, updatedAt: null }
        : { exists: true, updatedAt: "2026-12-20T10:00:00.000Z" });
    }
    return m;
  };
  const settled = await settleMasterTombstones(client, presence, () => {});
  assert.equal(settled, 1);
  assert.deepEqual(settledIds, ["ob-1"]);
});

test("history: entry carries alreadyOnLive + running; upsert replaces by timestamp", () => {
  const e1 = buildSyncHistoryEntry({
    at: "2026-12-27T03:00:00.000Z",
    mode: "resend",
    ok: true,
    sent: { products: 10 },
    running: true,
    alreadyOnLive: 7662,
  });
  assert.equal(e1.running, true);
  assert.equal(e1.alreadyOnLive, 7662);
  const e2 = buildSyncHistoryEntry({
    at: "2026-12-27T03:00:00.000Z",
    mode: "resend",
    ok: true,
    sent: { products: 25 },
    running: false,
    alreadyOnLive: 7662,
    pendingAfter: 0,
  });
  const list = upsertSyncHistoryEntry(upsertSyncHistoryEntry([], e1), e2);
  assert.equal(list.length, 1, "the run's entry replaces itself, never duplicates");
  assert.equal(list[0].sent.products, 25);
  assert.equal(list[0].running, false);
  const parsed = parseSyncHistory(JSON.stringify(list));
  assert.equal(parsed[0].alreadyOnLive, 7662);
  assert.equal(parsed[0].running, false);
});

test("entity id derivation stays the trigger's (no double identity)", () => {
  assert.equal(masterEntityId("products", { id: P(1) }), P(1));
});
