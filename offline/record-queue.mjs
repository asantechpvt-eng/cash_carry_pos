// Record queue scans (owner Dec 22, 2026): purchase returns,
// stock adjustments/counts/transfers, held bills and session
// opens recorded offline queue in the same outbox as sales and
// money, gated by their category push toggle. Same rules as
// offline/money-queue.mjs: exact stored payload, same UUID
// dedupes on the server, a changed payload re-queues, an
// unchanged synced row never re-queues, and a bulk disappearance
// never queues deletes (live data stays protected).

import { ensureOutboxQuarantineColumns } from "./sync.mjs";
import { pushEnabled } from "./sync-categories.mjs";
import {
  buildHeldReceiptDeleteSyncPayload,
  buildHeldReceiptSyncPayload,
  buildPurchaseReturnSyncPayload,
  buildSessionOpenSyncPayload,
  buildStockAdjustmentSyncPayload,
  buildStockCountSyncPayload,
  buildStockTransferSyncPayload,
} from "./record-payload.mjs";

async function queueRows(client, entity, rows, log) {
  const existing = await client.query(
    `SELECT entity_id, payload, synced_at, parked_at
       FROM offline_outbox WHERE entity = $1 AND action = 'upsert'`,
    [entity],
  );
  const byId = new Map(existing.rows.map((r) => [String(r.entity_id), r]));
  let queued = 0;
  for (const row of rows) {
    if (queued >= 500) break;
    const prior = byId.get(String(row.id));
    const payload = JSON.stringify(row.payload);
    if (prior && JSON.stringify(prior.payload) === payload) continue;
    await client.query(
      `INSERT INTO offline_outbox (tenant_id, branch_id, entity, entity_id, payload)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (entity, entity_id, action) DO UPDATE
          SET payload = EXCLUDED.payload, synced_at = NULL,
              parked_at = NULL, park_reason = NULL, attempts = 0`,
      [row.tenantId, row.branchId ?? null, entity, row.id, payload],
    );
    queued++;
  }
  if (queued) log(`[sync] queued ${queued} ${entity} row(s)`);
  return queued;
}

async function queueHeldDeletes(client, log) {
  const gone = await client.query(
    `SELECT o.entity_id, o.tenant_id, o.branch_id
       FROM offline_outbox o
      WHERE o.entity = 'held_receipt' AND o.action = 'upsert'
        AND o.synced_at IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM retail_held_receipts t WHERE t.id = o.entity_id)
        AND NOT EXISTS (
          SELECT 1 FROM offline_outbox d
           WHERE d.entity = 'held_receipt' AND d.action = 'delete'
             AND d.entity_id = o.entity_id)`,
  ).catch(() => ({ rows: [] }));
  if (gone.rows.length > 20) {
    log(`[sync] ${gone.rows.length} synced held bills missing locally — bulk change, deletes NOT queued`);
    return 0;
  }
  let queued = 0;
  for (const row of gone.rows) {
    await client.query(
      `INSERT INTO offline_outbox (tenant_id, branch_id, entity, entity_id, action, payload)
       VALUES ($1,$2,'held_receipt',$3,'delete',$4)
       ON CONFLICT (entity, entity_id, action) DO UPDATE
          SET payload = EXCLUDED.payload, synced_at = NULL,
              parked_at = NULL, park_reason = NULL, attempts = 0`,
      [
        row.tenant_id, row.branch_id, row.entity_id,
        JSON.stringify(buildHeldReceiptDeleteSyncPayload(row.entity_id)),
      ],
    );
    queued++;
  }
  if (queued) log(`[sync] queued ${queued} held_receipt delete(s)`);
  return queued;
}

export async function queueLocalRecords(client, categories, log = console.log) {
  await ensureOutboxQuarantineColumns(client).catch(() => {});
  let total = 0;
  const run = async (entity, fn) => {
    if (!pushEnabled(categories, entity)) return;
    try {
      total += await fn();
    } catch (e) {
      log(`[sync] queue ${entity}: ${e.message}`);
    }
  };

  await run("purchase_return", async () => {
    const heads = await client.query(
      `SELECT r.*, s.phone AS sup_phone
         FROM retail_purchase_returns r
         LEFT JOIN suppliers s ON s.id = r.supplier_id
        WHERE r.status IN ('sent', 'cancelled')
        ORDER BY r.created_at`,
    );
    const rows = [];
    for (const h of heads.rows) {
      const lines = await client.query(
        `SELECT * FROM retail_purchase_return_lines
          WHERE return_id = $1 ORDER BY created_at, id`,
        [h.id],
      ).catch(() => ({ rows: [] }));
      rows.push({
        id: h.id, tenantId: h.tenant_id, branchId: h.branch_id ?? null,
        payload: buildPurchaseReturnSyncPayload(h, lines.rows),
      });
    }
    return queueRows(client, "purchase_return", rows, log);
  });

  await run("stock_adjustment", async () => {
    const res = await client.query(
      `SELECT * FROM retail_stock_adjustments ORDER BY created_at`,
    );
    return queueRows(client, "stock_adjustment", res.rows.map((r) => ({
      id: r.id, tenantId: r.tenant_id, branchId: null,
      payload: buildStockAdjustmentSyncPayload(r),
    })), log);
  });

  await run("stock_count", async () => {
    const heads = await client.query(
      `SELECT * FROM retail_stock_counts
        WHERE status = 'finalized' ORDER BY created_at`,
    );
    const rows = [];
    for (const h of heads.rows) {
      const lines = await client.query(
        `SELECT * FROM retail_stock_count_lines
          WHERE count_id = $1 ORDER BY created_at, id`,
        [h.id],
      ).catch(() => ({ rows: [] }));
      rows.push({
        id: h.id, tenantId: h.tenant_id, branchId: null,
        payload: buildStockCountSyncPayload(h, lines.rows),
      });
    }
    return queueRows(client, "stock_count", rows, log);
  });

  await run("stock_transfer", async () => {
    const heads = await client.query(
      `SELECT * FROM stock_transfers
        WHERE dispatched_at IS NOT NULL
           OR status IN ('in_transit', 'received')
        ORDER BY created_at`,
    );
    const rows = [];
    for (const h of heads.rows) {
      const items = await client.query(
        `SELECT i.*, i.expiry_date::text AS expiry_date_text
           FROM stock_transfer_items i
          WHERE i.transfer_id = $1 ORDER BY i.created_at, i.id`,
        [h.id],
      ).catch(() => ({ rows: [] }));
      const batches = await client.query(
        `SELECT b.*, b.expiry_date::text AS expiry_date_text
           FROM stock_transfer_batches b
           JOIN stock_transfer_items i ON i.id = b.transfer_item_id
          WHERE i.transfer_id = $1 ORDER BY b.created_at, b.id`,
        [h.id],
      ).catch(() => ({ rows: [] }));
      rows.push({
        id: h.id, tenantId: h.tenant_id, branchId: null,
        payload: buildStockTransferSyncPayload(h, items.rows, batches.rows),
      });
    }
    return queueRows(client, "stock_transfer", rows, log);
  });

  await run("held_receipt", async () => {
    const res = await client.query(
      `SELECT * FROM retail_held_receipts ORDER BY created_at`,
    );
    const queued = await queueRows(client, "held_receipt", res.rows.map((r) => ({
      id: r.id, tenantId: r.tenant_id, branchId: r.branch_id ?? null,
      payload: buildHeldReceiptSyncPayload(r),
    })), log);
    return queued + (await queueHeldDeletes(client, log));
  });

  await run("session_open", async () => {
    const res = await client.query(
      `SELECT c.*, c.business_date::text AS business_date_text
         FROM retail_cash_counts c
        WHERE c.counted_cash_paisa IS NULL
        ORDER BY c.business_date, c.created_at`,
    );
    return queueRows(client, "session_open", res.rows.map((r) => ({
      id: r.id, tenantId: r.tenant_id, branchId: r.branch_id ?? null,
      payload: buildSessionOpenSyncPayload(r),
    })), log);
  });

  return total;
}
