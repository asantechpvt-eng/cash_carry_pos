// Offline POS sync worker — runs inside the desktop app/launcher.
// When internet is available: first sync imports ALL live master
// data (products, stock, prices, customers, suppliers, users,
// settings — paginated full snapshot, resumable), later syncs pull
// delta only. Offline bills push up idempotently (sale client_ref
// dedupe, re-sync never duplicates) before each delta pull, so
// live stock coming down already reflects those bills and stock
// is never double-counted or resurrected.
//
// Config lives ONLY on this PC: %APPDATA%\CashCarryOfflinePOS\
// sync-config.json  { "serverUrl": "https://pos.akcc.pk",
//                     "deviceToken": "<owner-issued token>" }
// serverUrl is the owner's own sync address, chosen in the Sync
// popup and written by registration (owner Dec 24, 2026) — it is
// never baked into the app.
// No password or token is baked into the app files. Without the
// config file the POS simply stays offline and selling continues.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { pushOutbox, ensureOutboxQuarantineColumns, parkedOutboxCount, pendingOutboxByEntity } from "./sync.mjs";
import {
  allCategoriesOn,
  decideSyncRun,
  loadSyncSettings,
  pendingByCategory,
  pushEnabled,
} from "./sync-categories.mjs";
import {
  ensureMasterSyncTriggers,
  logSyncConflict,
  recentSyncConflicts,
  refreshMasterPayloads,
} from "./master-queue.mjs";
import { queueLocalRecords } from "./record-queue.mjs";
import { reconcileSyncSettings } from "./sync-settings-sync.mjs";
import { buildSaleSyncPayload } from "./sale-payload.mjs";
import { queueLocalMoney } from "./money-queue.mjs";

export { queueLocalMoney };
import { importLiveData } from "./live-import.mjs";

export { loadSyncConfig } from "./sync-config.mjs";
import { loadSyncConfig } from "./sync-config.mjs";

export async function syncStatus(adminUrl) {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await ensureOutboxQuarantineColumns(client).catch(() => {});
    const pending = await client.query(
      `SELECT count(*)::int AS n FROM offline_outbox
        WHERE synced_at IS NULL AND parked_at IS NULL`,
    );
    // Quarantined bills (C2): parked with their reason, visible
    // here and in sync-status.json, never silently dropped.
    const parked = await parkedOutboxCount(client).catch(() => ({
      parked: 0,
      lastError: null,
    }));
    const state = await client.query(
      `SELECT last_push_at, last_pull_at,
              to_jsonb(offline_sync_state) ->> 'full_import_completed_at' AS full_import_completed_at,
              to_jsonb(offline_sync_state) -> 'category_pull_at' AS category_pull_at
         FROM offline_sync_state WHERE id = 1`,
    ).catch(() => ({ rows: [] }));
    const byEntity = await pendingOutboxByEntity(client).catch(() => []);
    const conflicts = await recentSyncConflicts(client).catch(() => []);
    return {
      pending: pending.rows[0].n,
      pendingByCategory: pendingByCategory(
        byEntity.map((r) => ({
          entity: r.entity,
          payload: { table: r.table_name },
          n: r.n,
        })),
      ),
      parked: parked.parked,
      lastError: parked.lastError,
      lastPushAt: state.rows[0]?.last_push_at ?? null,
      lastPullAt: state.rows[0]?.last_pull_at ?? null,
      categoryPullAt: state.rows[0]?.category_pull_at ?? {},
      conflicts: conflicts.map((c) => ({
        category: c.category,
        entity: c.entity,
        entityId: c.entity_id,
        winner: c.winner,
        winnerAt: c.winner_at,
        loserAt: c.loser_at,
        createdAt: c.created_at,
      })),
      fullImportCompletedAt: state.rows[0]?.full_import_completed_at ?? null,
    };
  } finally {
    await client.end();
  }
}

// Queue every completed local sale that has not synced yet.
// Payload is the exact stored bill (offline/sale-payload.mjs):
// original discount components + syncSnapshot, sale date,
// partial/split/bank, receipt adjustment and return lines, so
// the server replays it paisa-exact and dedupes on clientRef.
// An already-queued unsynced row gets its payload rebuilt; when
// the rebuilt payload differs (a fixed build), a parked row
// un-parks for one fresh attempt — an identical payload never
// un-parks, so a poison bill cannot loop.
export async function queueLocalSales(client) {
  await ensureOutboxQuarantineColumns(client).catch(() => {});
  const sales = await client.query(
    `SELECT s.*, s.sale_date::text AS sale_date_text,
            c.name AS cus_name, c.phone AS cus_phone,
            c.phone_normalized AS cus_phone_normalized,
            c.email AS cus_email, c.address AS cus_address
       FROM retail_sales s
       LEFT JOIN customers c ON c.id = s.customer_id
      WHERE s.status = 'completed' AND s.client_ref IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM offline_outbox o
           WHERE o.entity = 'sale' AND o.entity_id = s.client_ref
             AND o.synced_at IS NOT NULL)
      -- New bills first, then bills already waiting, then parked
      -- bills (payload refresh only): 200 parked bills must never
      -- starve newer sales out of the queue (C2/C10).
      ORDER BY CASE
                 WHEN NOT EXISTS (
                   SELECT 1 FROM offline_outbox o
                    WHERE o.entity = 'sale' AND o.entity_id = s.client_ref)
                 THEN 0
                 WHEN EXISTS (
                   SELECT 1 FROM offline_outbox o
                    WHERE o.entity = 'sale' AND o.entity_id = s.client_ref
                      AND o.synced_at IS NULL AND o.parked_at IS NULL)
                 THEN 1
                 ELSE 2
               END,
               s.created_at
      LIMIT 200`,
  );
  let queued = 0;
  for (const s of sales.rows) {
    const items = await client.query(
      `SELECT * FROM retail_sale_items
        WHERE sale_id = $1 ORDER BY created_at, id`,
      [s.id],
    );
    const returnRows = await client.query(
      `SELECT r.*, os.client_ref AS original_client_ref
         FROM retail_sale_returns r
         LEFT JOIN retail_sales os ON os.id = r.sale_id
        WHERE r.new_sale_id = $1
        ORDER BY r.created_at, r.id`,
      [s.id],
    ).catch(() => ({ rows: [] }));
    const returns = [];
    for (const ret of returnRows.rows) {
      const lines = await client.query(
        `SELECT ri.*,
                oi.product_id AS orig_product_id,
                oi.unit_id AS orig_unit_id,
                oi.qty AS orig_qty,
                oi.unit_price_paisa AS orig_unit_price_paisa,
                oi.line_total_paisa AS orig_line_total_paisa,
                pu.id AS resolved_unit_id
           FROM retail_sale_return_items ri
           LEFT JOIN retail_sale_items oi ON oi.id = ri.sale_item_id
           LEFT JOIN product_units pu
             ON pu.product_id = ri.product_id
            AND pu.unit_name = ri.unit_label
            AND pu.factor_to_base = ri.factor_to_base
          WHERE ri.return_id = $1
          ORDER BY ri.created_at, ri.id`,
        [ret.id],
      ).catch(() => ({ rows: [] }));
      returns.push({ ...ret, items: lines.rows });
    }
    const payload = buildSaleSyncPayload(s, items.rows, returns);
    await client.query(
      `INSERT INTO offline_outbox (tenant_id, branch_id, entity, entity_id, payload)
       VALUES ($1,$2,'sale',$3,$4)
       ON CONFLICT (entity, entity_id, action) DO UPDATE
          SET payload = EXCLUDED.payload,
              parked_at = CASE
                WHEN offline_outbox.payload IS DISTINCT FROM EXCLUDED.payload
                THEN NULL ELSE offline_outbox.parked_at END,
              park_reason = CASE
                WHEN offline_outbox.payload IS DISTINCT FROM EXCLUDED.payload
                THEN NULL ELSE offline_outbox.park_reason END,
              attempts = CASE
                WHEN offline_outbox.payload IS DISTINCT FROM EXCLUDED.payload
                THEN 0 ELSE offline_outbox.attempts END
        WHERE offline_outbox.synced_at IS NULL`,
      [s.tenant_id, s.branch_id, s.client_ref, JSON.stringify(payload)],
    );
    queued++;
  }
  return queued;
}

export async function runSync({ adminUrl, dataDir, log = console.log, mode = "selected" }) {
  const cfg = loadSyncConfig(dataDir);
  if (!cfg) return { ok: false, reason: "sync-not-configured" };
  // Owner sync customization (Dec 22): per-category direction
  // toggles gate queueing, pushing and pulling below. Default
  // is everything ON both ways.
  let settings = loadSyncSettings(dataDir);
  let categories = settings.categories;
  const base = cfg.serverUrl.replace(/\/$/, "");
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    const fetchPage = async (table, { since, until, cursor, limit }) => {
      const q = new URLSearchParams({ table, limit: String(limit) });
      if (since) q.set("since", since);
      if (until) q.set("until", until);
      if (cursor) q.set("cursor", cursor);
      const res = await fetch(`${base}/api/offline-sync/pull?${q}`, {
        headers: { Authorization: `Bearer ${cfg.deviceToken}` },
        signal: AbortSignal.timeout(60_000),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, error: body.error || `http-${res.status}` };
      return body;
    };
    const send = async (row) => {
      const res = await fetch(`${base}/api/offline-sync/push`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.deviceToken}`,
        },
        body: JSON.stringify({
          entity: row.entity,
          entityId: row.entity_id,
          branchId: row.branch_id,
          action: row.action,
          payload: row.payload,
        }),
        signal: AbortSignal.timeout(60_000),
      });
      const body = await res.json().catch(() => ({}));
      if (!(res.ok && body.ok !== false)) {
        return { ok: false, error: body.error || `http-${res.status}`, status: res.status };
      }
      // Khata mirror (C5): a bill-less return's credit reversal
      // is a local adjustment row with no sale link, so the pull
      // cannot recognise the live copy as a mirror. On the push
      // ack, drop the one local mirror; the live row then pulls
      // down as the single record in this same sync. Sale-linked
      // credit rows need no delete — the importer skips their
      // live copies by client_ref.
      const payload = row.payload ?? {};
      const reversed = Number(payload.syncSnapshot?.returnCreditReversedPaisa || 0);
      if (payload.billReturns && payload.customerId && reversed > 0) {
        await client.query(
          `DELETE FROM credit_transactions
            WHERE id = (
              SELECT id FROM credit_transactions
               WHERE customer_id = $1 AND kind = 'adjustment'
                 AND amount_paisa = $2 AND sale_id IS NULL
                 AND note LIKE 'Manual return %'
               ORDER BY created_at LIMIT 1)`,
          [payload.customerId, -reversed],
        ).catch(() => {});
      }
      // GRN stock mirror (slice C): posting the GRN on live put
      // its quantity into live batches; the local batch the
      // offline post created is the same stock. Mark matching
      // local batches imported so the stock snapshot reconcile
      // in this same sync replaces them with the live batches —
      // never local + live double stock. A batch merged into an
      // imported pile already carries the flag and the snapshot
      // upsert sets its exact live quantity.
      if (row.entity === "grn" && Array.isArray(payload.items)) {
        for (const item of payload.items) {
          await client.query(
            `UPDATE stock_batches SET offline_imported = true
              WHERE product_id = $1
                AND batch_no = COALESCE(NULLIF(btrim($2), ''), 'NO-BATCH')
                AND expiry_date IS NOT DISTINCT FROM $3::date
                AND mfg_date IS NOT DISTINCT FROM $4::date`,
            [
              item.productId,
              item.batchNo ?? "",
              item.expiryDate ?? null,
              item.mfgDate ?? null,
            ],
          ).catch(() => {});
        }
      }
      // Invoice mapping (249): when live renumbered the bill
      // (printed number already used on live), keep the mapping
      // on the outbox row so the local printed number and the
      // live number can always be tied together. The local sale
      // keeps its printed number; nothing is rewritten.
      if (body.renumbered && body.invoiceNo) {
        await client.query(
          `UPDATE offline_outbox
              SET payload = payload || $2::jsonb
            WHERE entity = $1 AND entity_id = $3`,
          [row.entity, JSON.stringify({
            liveInvoiceNo: body.invoiceNo,
            printedInvoiceNo: body.printedInvoiceNo ?? null,
          }), row.entity_id],
        ).catch(() => {});
        log(`[sync] invoice renumbered on live: printed ${body.printedInvoiceNo} -> live ${body.invoiceNo} (printed reference kept)`);
      }
      if (body.conflict) {
        await logSyncConflict(client, {
          category: null,
          entity: body.conflict.entity,
          entityId: body.conflict.entityId,
          winner: body.conflict.winner,
          winnerAt: body.conflict.winnerAt,
          loserAt: body.conflict.loserAt,
          detail: { direction: "push" },
        }).catch(() => {});
        log(`[sync] conflict on ${body.conflict.entity}: ${body.conflict.winner} change kept, loser logged`);
      }
      return { ok: true, duplicate: body.duplicate === true };
    };

    const before = await syncStatus(adminUrl).catch(() => ({}));
    let imported = null;
    // Master change capture triggers (local DB only): installed
    // before anything else so no offline master edit is missed
    // from this sync onward.
    await ensureMasterSyncTriggers(client).catch((e) =>
      log(`[sync] master triggers: ${e.message}`),
    );
    // Sync settings newer-wins (owner Dec 22): adopt whichever
    // side changed last before gating this sync with them.
    settings = await reconcileSyncSettings(client, dataDir, log)
      .catch(() => settings);
    // Explicit-choice rule (owner Dec 22): popup/connect/auto
    // never start the first import. Auto waits until the owner
    // presses Sync Now / Import All / Full Everything (here or
    // on live); after that auto is delta-only.
    const handledFile = join(dataDir, "sync-request-handled.json");
    let handledRequestAt = null;
    try {
      handledRequestAt = JSON.parse(readFileSync(handledFile, "utf8")).requestedAt ?? null;
    } catch { /* no live request handled yet */ }
    let decision = decideSyncRun({
      mode,
      fullImportCompletedAt: before.fullImportCompletedAt,
      syncRequest: settings.syncRequest,
      handledRequestAt,
    });
    if (decision.wait) {
      // The owner may have pressed Import All on LIVE. Fetch only
      // the sync-settings row (shop identity + settings, no shop
      // data) so that explicit choice is seen; still no import
      // without it.
      const noneOn = Object.fromEntries(
        Object.keys(settings.categories).map((id) => [id, { pull: false, push: false }]),
      );
      await importLiveData({
        client, fetchPage, log, categories: noneOn, markFullComplete: false,
      })
        .catch(() => null);
      settings = await reconcileSyncSettings(client, dataDir, log)
        .catch(() => settings);
      decision = decideSyncRun({
        mode,
        fullImportCompletedAt: before.fullImportCompletedAt,
        syncRequest: settings.syncRequest,
        handledRequestAt,
      });
    }
    if (decision.wait) {
      const result = {
        ok: false, reason: decision.reason, pushed: null, pulled: 0,
        importMode: null, pending: before.pending ?? 0,
        pendingByCategory: before.pendingByCategory ?? {},
        fullImportCompletedAt: null,
      };
      writeFileSync(
        join(dataDir, "sync-status.json"),
        JSON.stringify({ ...before, lastRunAt: new Date().toISOString(), ...result }, null, 2),
      );
      log("[sync] waiting for owner import choice; nothing imported");
      return result;
    }
    const runMode = decision.mode;
    const forceFull = runMode === "import-all" || runMode === "full-everything";
    categories = runMode === "full-everything"
      ? allCategoriesOn()
      : settings.categories;
    // First sync: full live import BEFORE queueing bills, so bill
    // payloads carry live branch/product/customer UUIDs, never
    // demo-seed IDs. Then push, then a delta pull reconciles
    // stock with whatever those bills did on live.
    if (!before.fullImportCompletedAt) {
      imported = await importLiveData({ client, fetchPage, log, categories });
    }
    if (pushEnabled(categories, "sale")) {
      await queueLocalSales(client).catch((e) => log(`[sync] queue: ${e.message}`));
    }
    await queueLocalMoney(client, log, categories).catch((e) =>
      log(`[sync] queue money: ${e.message}`),
    );
    await queueLocalRecords(client, categories, log).catch((e) =>
      log(`[sync] queue records: ${e.message}`),
    );
    await refreshMasterPayloads(client, log).catch((e) =>
      log(`[sync] master refresh: ${e.message}`),
    );
    const pushed = await pushOutbox(client, send, 100, {
      allow: (row) => pushEnabled(categories, row.entity, row.payload),
    });
    // Pull guards per category (owner Dec 22): pending offline
    // work protects its own surfaces without blocking the rest.
    // Stock quantities wait while sales/purchases/stock work is
    // still queued (live qty would resurrect moved stock);
    // ledger/held reconcile waits while their entries are queued
    // (a local row missing from live is unpushed, not deleted).
    const afterPush = await syncStatus(adminUrl).catch(() => ({}));
    const pendingCat = afterPush.pendingByCategory ?? {};
    const skipStockSnapshot =
      (pendingCat.sales ?? 0) > 0 ||
      (pendingCat.purchases ?? 0) > 0 ||
      (pendingCat.stock ?? 0) > 0;
    const delta = await importLiveData({
      client,
      fetchPage,
      log,
      categories,
      reconcileLedgers: (pendingCat.money ?? 0) === 0,
      reconcileHeld: (pendingCat.held ?? 0) === 0,
      skipStockSnapshot,
      // Import All / Full Everything after the first import:
      // push already happened above, now pull everything again.
      forceFull: forceFull && Boolean(before.fullImportCompletedAt),
    });
    imported = imported
      ? { ...delta, mode: "full+delta", imported: imported.imported + delta.imported, counts: delta.counts }
      : delta;
    if (decision.request) {
      try {
        writeFileSync(handledFile, JSON.stringify({
          requestedAt: decision.request.requestedAt, mode: decision.request.mode,
        }, null, 2));
      } catch { /* request would simply run again, upserts dedupe */ }
    }
    // Live may have sent newer Sync settings in this pull.
    settings = await reconcileSyncSettings(client, dataDir, log)
      .catch(() => settings);
    categories = settings.categories;
    const pullSkipped = skipStockSnapshot && categories.stock.pull
      ? "stock-waiting-for-pending"
      : null;
    await client.query(
      "UPDATE offline_sync_state SET server_url = $1 WHERE id = 1",
      [cfg.serverUrl],
    ).catch(() => {});
    const status = await syncStatus(adminUrl).catch(() => ({}));
    const result = {
      ok: !pullSkipped,
      reason: pullSkipped,
      pushed,
      pulled: imported?.imported ?? 0,
      importMode: imported?.mode ?? null,
      runMode,
      importCounts: imported?.counts ?? null,
      pending: status.pending,
      pendingByCategory: status.pendingByCategory ?? {},
      categoryPullAt: status.categoryPullAt ?? {},
      conflicts: status.conflicts ?? [],
      skippedCategories: imported?.skippedCategories ?? [],
      heldCategories: imported?.heldCategories ?? [],
      parked: status.parked ?? pushed.parked ?? 0,
      lastError: status.lastError ?? pushed.error ?? null,
      fullImportCompletedAt: status.fullImportCompletedAt ?? null,
    };
    writeFileSync(
      join(dataDir, "sync-status.json"),
      JSON.stringify({ ...status, lastRunAt: new Date().toISOString(), ...result }, null, 2),
    );
    return result;
  } finally {
    await client.end();
  }
}
