// Non-sale money queue (mix audit Dec 18, slice C) — extracted
// from sync-worker so the exact-figure tests drive it without
// the desktop pg dependency. queueLocalMoney(client) scans the
// local money tables and queues exact payloads in
// offline_outbox; sync-worker pushes them and the server
// receivers (lib/offline-money-sync) dedupe on the row UUID.

import { ensureOutboxQuarantineColumns } from "./sync.mjs";
import {
  buildCashMovementSyncPayload,
  buildCustomerEntrySyncPayload,
  buildExpenseSyncPayload,
  buildGrnSyncPayload,
  buildMoneyDeleteSyncPayload,
  buildSaleVoidSyncPayload,
  buildSessionCloseSyncPayload,
  buildSupplierEntrySyncPayload,
} from "./money-payload.mjs";
import { pushEnabled } from "./sync-categories.mjs";

// Exclusions are the double-count guards, each one a row another
// replay already creates on live:
//   * expenses with source_cash_count_id — the Cash Shortage hit
//     the session-close receiver re-creates via the variance hit;
//   * credit rows with sale_id — sale/void/return replay rows;
//   * manual-return credit reversals — the billReturns bill
//     replay creates them (mirror dropped on ack, C5);
//   * cash movements with source_cash_count_id — the close
//     deposit the session-close receiver recreates linked.

function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`)
    .join(",")}}`;
}

function payloadsEqual(a, b) {
  const strip = (p) => {
    if (!p || typeof p !== "object") return p;
    const { supersedes, ...rest } = p;
    return rest;
  };
  return stableStringify(strip(a)) === stableStringify(strip(b));
}

async function queueMoneyRows(client, entity, rows, log) {
  if (!rows.length) return 0;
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
    let payload = row.payload;
    if (prior && payloadsEqual(prior.payload, payload)) {
      // Already synced (or already queued/parked) with these
      // exact figures — nothing to send. A parked row with an
      // unchanged payload stays parked, never loops.
      continue;
    }
    if (prior?.synced_at && entity === "session_close") {
      const old = prior.payload ?? {};
      payload = {
        ...payload,
        supersedes: {
          countedCashPaisa: old.countedCashPaisa ?? null,
          expectedCashPaisa: old.expectedCashPaisa ?? null,
          variancePaisa: old.variancePaisa ?? null,
          depositPaisa: old.depositPaisa ?? 0,
          nextFloatPaisa: old.nextFloatPaisa ?? null,
        },
      };
    }
    await client.query(
      `INSERT INTO offline_outbox (tenant_id, branch_id, entity, entity_id, payload)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (entity, entity_id, action) DO UPDATE
          SET payload = EXCLUDED.payload, branch_id = EXCLUDED.branch_id,
              synced_at = NULL, parked_at = NULL, park_reason = NULL,
              attempts = 0, last_error = NULL`,
      [row.tenantId, row.branchId ?? null, entity, row.id, JSON.stringify(payload)],
    );
    queued++;
  }
  if (queued) log(`[sync] queued ${queued} ${entity} row(s)`);
  return queued;
}

/** Cancel-after-sync: a synced payment/receipt/receiving whose
 *  local row is gone was deleted/cancelled offline — queue the
 *  delete so live reverses it too. Bulk guard: more than 20
 *  vanished rows at once is a data reset / restore, never 20
 *  cancels — queue nothing and say so, live money stays safe. */
async function queueMoneyDeletes(client, entity, sourceTable, log) {
  const gone = await client.query(
    `SELECT o.entity_id, o.payload, o.tenant_id, o.branch_id
       FROM offline_outbox o
      WHERE o.entity = $1 AND o.action = 'upsert' AND o.synced_at IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM ${sourceTable} t WHERE t.id = o.entity_id)
        AND NOT EXISTS (
          SELECT 1 FROM offline_outbox d
           WHERE d.entity = $1 AND d.entity_id = o.entity_id
             AND d.action = 'delete' AND d.synced_at IS NOT NULL)`,
    [entity],
  ).catch(() => ({ rows: [] }));
  if (!gone.rows.length) return 0;
  if (gone.rows.length > 20) {
    log(
      `[sync] ${gone.rows.length} synced ${entity} rows are missing locally — bulk change, deletes NOT queued (live money protected)`,
    );
    return 0;
  }
  let queued = 0;
  for (const row of gone.rows) {
    const payload = buildMoneyDeleteSyncPayload(entity, row.entity_id, row.payload);
    await client.query(
      `INSERT INTO offline_outbox (tenant_id, branch_id, entity, entity_id, action, payload)
       VALUES ($1,$2,$3,$4,'delete',$5)
       ON CONFLICT (entity, entity_id, action) DO UPDATE
          SET payload = EXCLUDED.payload
          WHERE offline_outbox.synced_at IS NULL`,
      [row.tenant_id, row.branch_id, entity, row.entity_id, JSON.stringify(payload)],
    );
    queued++;
  }
  if (queued) log(`[sync] queued ${queued} ${entity} delete(s)`);
  return queued;
}

export async function queueLocalMoney(client, log = console.log, categories = null) {
  await ensureOutboxQuarantineColumns(client).catch(() => {});
  let total = 0;
  const run = async (entity, sql, build) => {
    if (!pushEnabled(categories, entity)) return;
    try {
      const res = await client.query(sql);
      const rows = res.rows.map((r) => ({
        id: r.id,
        tenantId: r.tenant_id,
        branchId: r.branch_id ?? null,
        payload: build(r),
      }));
      total += await queueMoneyRows(client, entity, rows, log);
    } catch (e) {
      log(`[sync] queue ${entity}: ${e.message}`);
    }
  };

  await run(
    "expense",
    `SELECT e.*, e.expense_date::text AS expense_date_text,
            c.name AS cat_name, a.code AS acc_code, a.name AS acc_name,
            a.type AS acc_type, b.name AS bank_name,
            h.name AS h_office_name, h.phone AS h_office_phone,
            h.note AS h_office_note,
            h.opening_balance_paisa AS h_office_opening_balance_paisa
       FROM expenses e
       LEFT JOIN expense_categories c ON c.id = e.category_id
       LEFT JOIN accounts a ON a.id = e.account_id
       LEFT JOIN retail_banks b ON b.id = e.bank_id
       LEFT JOIN h_office_accounts h ON h.id = e.h_office_account_id
      WHERE e.source_cash_count_id IS NULL
        AND (e.status = 'active' OR EXISTS (
          SELECT 1 FROM offline_outbox o
           WHERE o.entity = 'expense' AND o.entity_id = e.id
             AND o.action = 'upsert' AND o.synced_at IS NOT NULL))
      ORDER BY e.created_at`,
    buildExpenseSyncPayload,
  );

  await run(
    "supplier_entry",
    `SELECT t.*, s.name AS sup_name, s.phone AS sup_phone,
            s.contact_name AS sup_contact_name, s.email AS sup_email,
            s.address AS sup_address, b.name AS bank_name
       FROM supplier_transactions t
       LEFT JOIN suppliers s ON s.id = t.supplier_id
       LEFT JOIN retail_banks b ON b.id = t.bank_id
      ORDER BY t.created_at`,
    buildSupplierEntrySyncPayload,
  );

  await run(
    "customer_entry",
    `SELECT t.*, c.name AS cus_name, c.phone AS cus_phone,
            c.phone_normalized AS cus_phone_normalized,
            c.email AS cus_email, c.address AS cus_address,
            b.name AS bank_name
       FROM credit_transactions t
       LEFT JOIN customers c ON c.id = t.customer_id
       LEFT JOIN retail_banks b ON b.id = t.bank_id
      WHERE t.sale_id IS NULL
        AND t.kind IN ('payment', 'opening', 'adjustment')
        AND COALESCE(t.note, '') NOT LIKE 'Manual return %: credit reversed'
      ORDER BY t.created_at`,
    buildCustomerEntrySyncPayload,
  );

  await run(
    "cash_movement",
    `SELECT m.*, m.business_date::text AS business_date_text,
            b.name AS bank_name, a.code AS head_code, a.name AS head_name,
            a.type AS head_type, h.name AS h_office_name,
            h.phone AS h_office_phone, h.note AS h_office_note,
            h.opening_balance_paisa AS h_office_opening_balance_paisa
       FROM retail_cash_movements m
       LEFT JOIN retail_banks b ON b.id = m.bank_id
       LEFT JOIN accounts a ON a.id = m.account_head_id
       LEFT JOIN h_office_accounts h ON h.id = m.h_office_account_id
      WHERE m.source_cash_count_id IS NULL
      ORDER BY m.created_at`,
    buildCashMovementSyncPayload,
  );

  // Posted GRNs only: a draft/received GRN has moved no stock
  // and no payable yet. Lines ride the header payload.
  if (pushEnabled(categories, "grn")) try {
    const grns = await client.query(
      `SELECT g.*, g.bill_date::text AS bill_date_text,
              g.due_date::text AS due_date_text,
              s.name AS sup_name, s.phone AS sup_phone
         FROM retail_grns g
         LEFT JOIN suppliers s ON s.id = g.supplier_id
        WHERE g.status = 'posted'
        ORDER BY g.created_at`,
    );
    const rows = [];
    for (const g of grns.rows) {
      const items = await client.query(
        `SELECT i.*, i.expiry_date::text AS expiry_date_text,
                i.mfg_date::text AS mfg_date_text
           FROM retail_grn_items i WHERE i.grn_id = $1
          ORDER BY i.created_at, i.id`,
        [g.id],
      );
      rows.push({
        id: g.id,
        tenantId: g.tenant_id,
        branchId: g.branch_id ?? null,
        payload: buildGrnSyncPayload(g, items.rows),
      });
    }
    total += await queueMoneyRows(client, "grn", rows, log);
  } catch (e) {
    log(`[sync] queue grn: ${e.message}`);
  }

  await run(
    "session_close",
    `SELECT c.*, c.business_date::text AS business_date_text
       FROM retail_cash_counts c
      WHERE c.counted_cash_paisa IS NOT NULL
      ORDER BY c.business_date, c.created_at`,
    buildSessionCloseSyncPayload,
  );

  // Void of an already-synced bill only (see builder note).
  if (pushEnabled(categories, "sale_void")) try {
    const voids = await client.query(
      `SELECT s.client_ref AS id, s.tenant_id, s.branch_id, s.client_ref,
              s.counter_no, s.cashier_user_id, s.total_paisa,
              s.void_reason, s.updated_at
         FROM retail_sales s
        WHERE s.status = 'void' AND s.client_ref IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM offline_outbox o
             WHERE o.entity = 'sale' AND o.entity_id::text = s.client_ref
               AND o.synced_at IS NOT NULL)
        ORDER BY s.updated_at`,
    );
    const rows = voids.rows.map((r) => ({
      id: r.client_ref,
      tenantId: r.tenant_id,
      branchId: r.branch_id ?? null,
      payload: buildSaleVoidSyncPayload(r),
    }));
    total += await queueMoneyRows(client, "sale_void", rows, log);
  } catch (e) {
    log(`[sync] queue sale_void: ${e.message}`);
  }

  if (pushEnabled(categories, "supplier_entry")) {
    total += await queueMoneyDeletes(client, "supplier_entry", "supplier_transactions", log);
  }
  if (pushEnabled(categories, "customer_entry")) {
    total += await queueMoneyDeletes(client, "customer_entry", "credit_transactions", log);
  }
  if (pushEnabled(categories, "cash_movement")) {
    total += await queueMoneyDeletes(client, "cash_movement", "retail_cash_movements", log);
  }
  return total;
}

