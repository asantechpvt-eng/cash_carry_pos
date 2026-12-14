import { test } from "node:test";
import assert from "node:assert/strict";
import { queueOutbox, pushOutbox } from "./sync.mjs";

// In-memory stand-in for the offline_outbox table.
function fakeDb() {
  const rows = [];
  return {
    rows,
    async query(sql, params = []) {
      if (sql.includes("INSERT INTO offline_outbox")) {
        const [tenant_id, branch_id, entity, entity_id, action, payload] = params;
        const existing = rows.find((r) => r.entity === entity && r.entity_id === entity_id && r.action === action);
        if (existing) { existing.payload = JSON.parse(payload); return { rows: [existing] }; }
        const row = { id: `row-${rows.length + 1}`, tenant_id, branch_id, entity, entity_id, action, payload: JSON.parse(payload), synced_at: null, attempts: 0 };
        rows.push(row);
        return { rows: [row] };
      }
      if (sql.includes("FROM offline_outbox WHERE synced_at IS NULL")) {
        return { rows: rows.filter((r) => !r.synced_at).slice(0, params[0]) };
      }
      if (sql.includes("SET synced_at = now()")) {
        const row = rows.find((r) => r.id === params[0]);
        row.synced_at = new Date(); row.attempts++;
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
  assert.deepEqual(first, { pushed: 1, remaining: 0 });
  assert.equal(received.get("uuid-1").totalPaisa, 468000);
  const second = await pushOutbox(db, receiver);
  assert.deepEqual(second, { pushed: 0, remaining: 0 });

  await queueOutbox(db, { tenantId: "t1", branchId: "b1", entity: "sale", entityId: "uuid-2", payload: {} });
  const failed = await pushOutbox(db, async () => ({ ok: false, error: "offline" }));
  assert.equal(failed.pushed, 0);
  assert.equal(failed.remaining, 1);
  assert.equal(db.rows[1].synced_at, null);
  assert.equal(db.rows[1].attempts, 1);
});
