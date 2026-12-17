import { test } from "node:test";
import assert from "node:assert/strict";
import { queueLocalMoney } from "./money-queue.mjs";

// Queue scan guards (slice C): exact rows queue once, unchanged
// synced rows never re-queue, a re-close re-queues with
// supersedes, cancel-after-sync queues a delete, and a bulk
// disappearance (data reset) queues NO deletes.

const TENANT = "tenant-1";
const BRANCH = "11111111-1111-4111-8111-111111111111";

function fakeDb(seed = {}) {
  const outbox = seed.outbox ?? [];
  const db = {
    outbox,
    async query(sql, params = []) {
      if (sql.startsWith("ALTER TABLE")) return { rows: [], rowCount: 0 };
      if (sql.includes("INSERT INTO offline_outbox")) {
        const [tenant_id, branch_id, entity, entity_id, payloadJson] = params;
        const action = sql.includes("'delete'") ? "delete" : "upsert";
        const payload = JSON.parse(payloadJson);
        const existing = outbox.find(
          (r) => r.entity === entity && r.entity_id === entity_id && r.action === action,
        );
        if (existing) {
          if (action === "delete" && existing.synced_at) return { rows: [], rowCount: 0 };
          Object.assign(existing, {
            payload,
            branch_id,
            synced_at: action === "upsert" ? null : existing.synced_at,
            parked_at: null,
            attempts: 0,
          });
          return { rows: [existing], rowCount: 1 };
        }
        const row = {
          tenant_id, branch_id, entity, entity_id, action, payload,
          synced_at: null, parked_at: null, attempts: 0,
        };
        outbox.push(row);
        return { rows: [row], rowCount: 1 };
      }
      if (sql.includes("FROM offline_outbox WHERE entity = $1 AND action = 'upsert'") && !sql.includes("NOT EXISTS")) {
        return {
          rows: outbox.filter((r) => r.entity === params[0] && r.action === "upsert"),
          rowCount: 0,
        };
      }
      if (sql.includes("NOT EXISTS (SELECT 1 FROM")) {
        // Delete scan: synced upserts whose source row is gone.
        const table = sql.match(/NOT EXISTS \(SELECT 1 FROM (\w+)/)[1];
        const sourceIds = new Set((seed[table] ?? []).map((r) => r.id));
        return {
          rows: outbox.filter(
            (r) =>
              r.entity === params[0] &&
              r.action === "upsert" &&
              r.synced_at &&
              !sourceIds.has(r.entity_id) &&
              !outbox.some(
                (d) => d.entity === r.entity && d.entity_id === r.entity_id && d.action === "delete" && d.synced_at,
              ),
          ),
          rowCount: 0,
        };
      }
      for (const [table, rows] of Object.entries(seed)) {
        if (table === "outbox") continue;
        if (sql.includes(`FROM ${table}`) || sql.includes(`FROM ${table} `)) {
          return { rows, rowCount: rows.length };
        }
      }
      if (sql.includes("FROM retail_grn_items")) return { rows: seed.grnItems ?? [], rowCount: 0 };
      return { rows: [], rowCount: 0 };
    },
  };
  return db;
}

function expenseRow(id, amount) {
  return {
    id, tenant_id: TENANT, branch_id: BRANCH, amount_paisa: amount,
    expense_date_text: "2026-12-17", status: "active", paid_from: "cash",
    category_id: "cat-1", cat_name: "Diesel", account_id: "acc-1",
    acc_code: "5050", acc_name: "Diesel", acc_type: "expense",
    till_counter_no: 1, created_by: "user-1",
    created_at: "2026-12-17T10:00:00.000Z",
  };
}

test("queues expense once; unchanged synced row never re-queues", async () => {
  const db = fakeDb({ expenses: [expenseRow("exp-1", 125050)] });
  const logs = [];
  const first = await queueLocalMoney(db, (m) => logs.push(m));
  assert.equal(first, 1);
  assert.equal(db.outbox.length, 1);
  assert.equal(db.outbox[0].entity, "expense");
  assert.equal(db.outbox[0].payload.amountPaisa, 125050);
  // Simulate server ack, then re-scan: same figures, no re-queue.
  db.outbox[0].synced_at = "2026-12-17T11:00:00.000Z";
  const second = await queueLocalMoney(db, () => {});
  assert.equal(second, 0);
  assert.ok(db.outbox[0].synced_at, "synced row untouched");
});

test("edited expense re-queues with new exact figure", async () => {
  const db = fakeDb({ expenses: [expenseRow("exp-1", 130000)] });
  await queueLocalMoney(db, () => {});
  db.outbox[0].synced_at = "2026-12-17T11:00:00.000Z";
  db.outbox[0].payload.amountPaisa = 125050;
  const queued = await queueLocalMoney(db, () => {});
  assert.equal(queued, 1);
  assert.equal(db.outbox[0].payload.amountPaisa, 130000);
  assert.equal(db.outbox[0].synced_at, null);
});

test("re-close re-queues with supersedes figures", async () => {
  const close = {
    id: "count-1", tenant_id: TENANT, branch_id: BRANCH, counter_no: 1,
    business_date_text: "2026-12-17", float_paisa: 15700,
    counted_cash_paisa: 380000, expected_cash_paisa: 385000,
    variance_paisa: -5000, counted_by: "user-1", deposit_paisa: 10000,
    next_float_paisa: 11400,
  };
  const db = fakeDb({ retail_cash_counts: [close] });
  await queueLocalMoney(db, () => {});
  db.outbox[0].synced_at = "2026-12-17T21:00:00.000Z";
  close.counted_cash_paisa = 385000;
  close.variance_paisa = 0;
  const queued = await queueLocalMoney(db, () => {});
  assert.equal(queued, 1);
  assert.equal(db.outbox[0].payload.countedCashPaisa, 385000);
  assert.equal(db.outbox[0].payload.supersedes.countedCashPaisa, 380000);
  assert.equal(db.outbox[0].payload.supersedes.variancePaisa, -5000);
});

test("cancel-after-sync queues delete; bulk disappearance queues none", async () => {
  const synced = {
    tenant_id: TENANT, branch_id: BRANCH, entity: "cash_movement",
    entity_id: "mov-1", action: "upsert", synced_at: "2026-12-17T11:00:00.000Z",
    payload: { amountPaisa: 50000, kind: "receiving", branchId: BRANCH, businessDate: "2026-12-17", counterNo: 1 },
  };
  const db = fakeDb({ outbox: [synced], retail_cash_movements: [] });
  const queued = await queueLocalMoney(db, () => {});
  assert.equal(queued, 1);
  const del = db.outbox.find((r) => r.action === "delete");
  assert.ok(del);
  assert.equal(del.payload.amountPaisa, 50000);

  const many = Array.from({ length: 25 }, (_, i) => ({
    ...synced, entity_id: `mov-${i}`, payload: { ...synced.payload },
  }));
  const db2 = fakeDb({ outbox: many, retail_cash_movements: [] });
  const logs = [];
  const queued2 = await queueLocalMoney(db2, (m) => logs.push(m));
  assert.equal(queued2, 0);
  assert.ok(logs.some((l) => l.includes("bulk change")));
});
