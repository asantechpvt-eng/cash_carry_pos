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
import { pushOutbox, httpBatchSender, ensureOutboxQuarantineColumns, parkedOutboxCount, parkedOutboxBreakdown, unparkParkedOutbox, pendingOutboxByEntity, pendingCountForAllow, pruneStaleOutbox } from "./sync.mjs";
import {
  allCategoriesOn,
  decideSyncRun,
  firstSyncPendingForServer,
  loadSyncSettings,
  pendingByCategory,
  pushEnabled,
  syncServerOrigin,
} from "./sync-categories.mjs";
import {
  ensureMasterSyncTriggers,
  logSyncConflict,
  pruneStaleMasterOutbox,
  queueAllMasters,
  recentSyncConflicts,
  refreshMasterPayloads,
  settleMasterTombstones,
} from "./master-queue.mjs";
import { queueLocalRecords } from "./record-queue.mjs";
import {
  buildCompareResult,
  computeLocalCounts,
  fetchLiveCounts,
} from "./sync-compare.mjs";
import { reconcileSyncSettings } from "./sync-settings-sync.mjs";
import { buildSaleSyncPayload } from "./sale-payload.mjs";
import { queueLocalMoney } from "./money-queue.mjs";

export { queueLocalMoney };
import { importLiveData, importWasStarted } from "./live-import.mjs";
import {
  SYNC_HISTORY_FILE,
  SYNC_PROGRESS_FILE,
  appendSyncHistory,
  buildSyncHistoryEntry,
  categoryForPushedRow,
  parseSyncHistory,
  pullCountsByCategory,
  upsertSyncHistoryEntry,
} from "./sync-history.mjs";

export { loadSyncConfig } from "./sync-config.mjs";
import { loadSyncConfig } from "./sync-config.mjs";

/** Data movement report plumbing (owner Dec 24, 2026): tally
 *  what a run really sent, and persist one history entry per
 *  completed run to sync-history.json. The progress file is
 *  rewritten (throttled) while a run is in flight so the Sync
 *  popup's progress bar shows real counts, never a fake
 *  animation. All writes are best-effort — reporting must
 *  never break syncing. */
function makeRunReporter(dataDir, log, runMode = "selected") {
  const sent = {};
  let queuedTotal = 0;
  // Per-category queued totals for THIS run (owner Dec 27,
  // 2026): the popup shows every category's own Sent / Left
  // counts live while data moves, not only the one overall
  // line — the owner could not tell from the total alone
  // whether Products (the big one) was moving at all.
  let queuedByCategory = {};
  let lastPhase = "starting";
  let lastProgressWrite = 0;
  // Records a presence check proved were ALREADY on the live
  // server (owner Dec 27, 2026): not sent, not waiting — the
  // popup and the movement report show the figure so the
  // owner can see why "waiting" is only the real remainder.
  let alreadyOnLive = 0;
  // Incremental movement history (owner Dec 27, 2026): the
  // run's history entry is created on its FIRST real
  // movement and rewritten as the tallies grow, then
  // finalised at finish. Before this, an entry landed only
  // when a run finished cleanly — the interrupted big runs
  // left nothing, and the report showed an old small run's
  // counts ("Products: 19") beside thousands of products
  // already on live. A quiet run (nothing moved, nothing
  // checked) still leaves no entry, exactly as before.
  let entryAt = null;
  const writeHistory = (running, final = {}) => {
    if (!entryAt) return;
    try {
      const entry = buildSyncHistoryEntry({
        at: entryAt,
        mode: final.mode ?? runMode,
        ok: running ? true : final.ok,
        sent,
        received: final.received ?? {},
        pendingAfter: final.pendingAfter ?? null,
        error: running ? null : (final.error ?? null),
        running,
        alreadyOnLive,
      });
      let list = [];
      try {
        list = parseSyncHistory(readFileSync(join(dataDir, SYNC_HISTORY_FILE), "utf8"));
      } catch { /* first run */ }
      writeFileSync(
        join(dataDir, SYNC_HISTORY_FILE),
        JSON.stringify(upsertSyncHistoryEntry(list, entry), null, 2),
      );
    } catch (e) {
      log(`[sync] history write failed: ${e.message}`);
    }
  };
  const ensureEntry = () => {
    if (!entryAt) entryAt = new Date().toISOString();
  };
  const writeProgress = (phase, extra = {}, force = false) => {
    const now = Date.now();
    if (!force && now - lastProgressWrite < 1500) return;
    lastProgressWrite = now;
    lastPhase = phase;
    try {
      writeFileSync(
        join(dataDir, SYNC_PROGRESS_FILE),
        JSON.stringify({
          at: new Date().toISOString(),
          phase,
          queuedTotal,
          queuedByCategory: { ...queuedByCategory },
          sentSoFar: Object.values(sent).reduce((a, b) => a + b, 0),
          sent: { ...sent },
          alreadyOnLive,
          ...extra,
        }, null, 2),
      );
    } catch { /* progress is display only */ }
    if (entryAt && phase !== "done") writeHistory(true);
  };
  return {
    // Owner Dec 24, 2026: the progress line must exist from the
    // FIRST second of a run — before this, the progress file was
    // only written once rows started moving, so a slow queueing
    // phase (or an early failure) left the popup with no
    // progress line at all and the owner could not tell whether
    // anything was happening.
    start() {
      writeProgress("starting", {}, true);
    },
    setQueuedTotal(n) {
      queuedTotal = Math.max(0, Math.floor(Number(n) || 0));
      writeProgress("sending", {}, true);
    },
    setQueuedByCategory(map) {
      queuedByCategory = {};
      for (const [k, v] of Object.entries(map ?? {})) {
        const n = Math.max(0, Math.floor(Number(v) || 0));
        if (n > 0) queuedByCategory[k] = n;
      }
      writeProgress(lastPhase, {}, true);
    },
    setAlreadyOnLive(n) {
      alreadyOnLive = Math.max(0, Math.floor(Number(n) || 0));
      if (alreadyOnLive > 0) ensureEntry();
      writeProgress(lastPhase, {}, true);
    },
    onPushed(row) {
      const cat = categoryForPushedRow(row) ?? "settings";
      sent[cat] = (sent[cat] ?? 0) + 1;
      ensureEntry();
      writeProgress("sending");
    },
    receiving(receivedSoFar) {
      const n = Math.max(0, Math.floor(Number(receivedSoFar) || 0));
      if (n > 0) ensureEntry();
      writeProgress("receiving", { receivedSoFar: n }, true);
    },
    finish({ mode, ok, receivedCounts, pendingAfter, error }) {
      // The done stamp carries the outcome in full (owner
      // Dec 26, 2026): ok, how many records are still waiting,
      // and the plain-English reason when it did not finish —
      // the popup must never print "Sync finished" over a run
      // that stopped early.
      writeProgress("done", {
        ok: ok !== false,
        pendingAfter: Math.max(0, Math.floor(Number(pendingAfter) || 0)),
        ...(error ? { error: String(error) } : {}),
      }, true);
      const received = pullCountsByCategory(receivedCounts);
      if (entryAt) {
        // Finalise the entry this run has been updating while
        // it moved — same `at`, running flag cleared, final
        // tallies and outcome.
        writeHistory(false, {
          mode,
          ok,
          received,
          pendingAfter,
          error,
        });
        return;
      }
      // No movement ever started an entry: keep the old rule —
      // a quiet successful run leaves no noise, a failed or
      // receiving run still records itself.
      try {
        const entry = buildSyncHistoryEntry({
          mode,
          ok,
          sent,
          received,
          pendingAfter,
          error,
          alreadyOnLive,
        });
        let list = [];
        try {
          list = parseSyncHistory(readFileSync(join(dataDir, SYNC_HISTORY_FILE), "utf8"));
        } catch { /* first run */ }
        // Repeat dedupe (owner Dec 27, 2026): Auto Sync hitting
        // the same gate every few minutes (e.g. the first-import
        // wait) appended an identical "Needs attention" entry
        // every time, and the movement report filled with copies
        // of one line. The same outcome inside 10 minutes is ONE
        // entry — the newest copy already in the file stands.
        const newest = list[0];
        const duplicate =
          newest &&
          entry.error &&
          newest.error === entry.error &&
          newest.ok === entry.ok &&
          Date.now() - new Date(newest.at).getTime() < 10 * 60_000;
        if (!duplicate) {
          writeFileSync(
            join(dataDir, SYNC_HISTORY_FILE),
            JSON.stringify(appendSyncHistory(list, entry), null, 2),
          );
        }
      } catch (e) {
        log(`[sync] history write failed: ${e.message}`);
      }
    },
  };
}

export async function syncStatus(adminUrl) {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await ensureOutboxQuarantineColumns(client).catch(() => {});
    // Waiting means REAL missing data only (owner Dec 28,
    // 2026): queue entries whose local record is gone (a Data
    // Reset, a restored backup, a reconciled delete) are
    // settled/dropped BEFORE counting, every time the status
    // is computed — the number the owner reads can never again
    // be inflated by dead entries that would never travel.
    await pruneStaleMasterOutbox(client, () => {}).catch(() => {});
    await pruneStaleOutbox(client, () => {}).catch(() => {});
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
    // (Owner Dec 31, 2026) The set-aside records by category
    // and reason — the popup names them, never a bare count.
    const parkedBreakdown = await parkedOutboxBreakdown(client).catch(() => []);
    const state = await client.query(
      `SELECT last_push_at, last_pull_at, server_url,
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
      parkedBreakdown,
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
      serverUrl: state.rows[0]?.server_url ?? null,
    };
  } finally {
    await client.end();
  }
}

// Queue every completed local sale that has not synced yet.
// NOTE (Jan 1, 2027): offline_outbox.entity_id is uuid while
// retail_sales.client_ref is text — Postgres has no uuid = text
// operator, so every comparison below casts entity_id::text.
// Without the cast this query throws, the caller only logs it,
// and NO bill ever queues while the run can still claim success.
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
           WHERE o.entity = 'sale' AND o.entity_id::text = s.client_ref
             AND o.synced_at IS NOT NULL)
      -- New bills first, then bills already waiting, then parked
      -- bills (payload refresh only): 200 parked bills must never
      -- starve newer sales out of the queue (C2/C10).
      ORDER BY CASE
                 WHEN NOT EXISTS (
                   SELECT 1 FROM offline_outbox o
                    WHERE o.entity = 'sale' AND o.entity_id::text = s.client_ref)
                 THEN 0
                 WHEN EXISTS (
                   SELECT 1 FROM offline_outbox o
                    WHERE o.entity = 'sale' AND o.entity_id::text = s.client_ref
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
  const reporter = makeRunReporter(dataDir, log, mode);
  reporter.start();
  // login.txt (owner Dec 28, 2026): the end-of-import heal
  // judges the password against this file and protects its
  // owner entry; a login-name change is persisted
  // next to it so the login screen can announce the new name.
  const loginFileText = (() => {
    try { return readFileSync(join(dataDir, "login.txt"), "utf8"); } catch { return null; }
  })();
  const onLoginNameChanged = (loginName) => {
    writeFileSync(
      join(dataDir, "login-name-notice.json"),
      JSON.stringify({ loginName, at: new Date().toISOString() }),
      { mode: 0o600 },
    );
  };
  const base = cfg.serverUrl.replace(/\/$/, "");
  const client = new pg.Client({ connectionString: adminUrl });
  // Snapshot of the queue taken at run start — declared out
  // here so the failure path below can still report how much
  // was waiting when the run stopped.
  let before = {};
  try {
    await client.connect();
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

    // Batch sender for master rows (owner Dec 27, 2026 — sync
    // speed): up to 200 master rows per request instead of one
    // request per row. Conflicts ride back inside each row's
    // result and are logged exactly like a single push's.
    const rawBatchSend = httpBatchSender(base, cfg.deviceToken);
    const sendBatch = async (rows) => {
      const out = await rawBatchSend(rows);
      if (Array.isArray(out)) {
        for (const r of out) {
          if (r?.conflict) {
            await logSyncConflict(client, {
              category: null,
              entity: r.conflict.entity,
              entityId: r.conflict.entityId,
              winner: r.conflict.winner,
              winnerAt: r.conflict.winnerAt,
              loserAt: r.conflict.loserAt,
              detail: { direction: "push" },
            }).catch(() => {});
            log(`[sync] conflict on ${r.conflict.entity}: ${r.conflict.winner} change kept, loser logged`);
          }
        }
      }
      return out;
    };

    before = await syncStatus(adminUrl).catch(() => ({}));
    // (Owner Dec 31, 2026) Send Again means it: every set-aside
    // (parked) record gets one fresh attempt in this run. The
    // push's own attempts rule re-parks a record that still
    // cannot land, with its fresh reason — no loop, no loss.
    if (mode === "resend") {
      const unparked = await unparkParkedOutbox(client).catch(() => 0);
      if (unparked > 0) {
        log(`[sync] Send Again: ${unparked} set-aside record(s) will be tried again`);
      }
    }
    let imported = null;
    // Master change capture triggers (local DB only): installed
    // before anything else so no offline master edit is missed
    // from this sync onward.
    await ensureMasterSyncTriggers(client).catch((e) =>
      log(`[sync] master triggers: ${e.message}`),
    );
    // Stale queue sweep (owner Dec 27, 2026): entries whose
    // local record was cleared underneath them (a Data Reset
    // leaves the queue behind — the owner reset his offline
    // data and Waiting still showed 74,246) are settled/dropped
    // HERE, before any queueing, pushing or importing, so no
    // run ever starts by wading through tens of thousands of
    // dead entries and no reset record can ever travel. Rows
    // that still exist are never touched; the queue builders
    // below re-queue anything real from the current data.
    await pruneStaleMasterOutbox(client, log).catch((e) =>
      log(`[sync] stale master sweep: ${e.message}`),
    );
    await pruneStaleOutbox(client, log).catch((e) =>
      log(`[sync] stale queue sweep: ${e.message}`),
    );
    // Invoice series relabel (owner Dec 24, migration 260):
    // this worker only ever runs against the LOCAL database,
    // where a sale with no printed_invoice_no was punched on
    // this computer and belongs to the 'offline' series. Rows
    // pulled from live always carry printed_invoice_no
    // (live-import sets it), so they are never relabelled.
    // Idempotent; covers bills punched before the series
    // column existed.
    await client.query(
      `ALTER TABLE retail_sales ADD COLUMN IF NOT EXISTS invoice_series text NOT NULL DEFAULT 'live'`,
    ).catch(() => {});
    await client.query(
      `UPDATE retail_sales SET invoice_series = 'offline'
        WHERE printed_invoice_no IS NULL AND invoice_series = 'live'`,
    ).catch(() => {});
    // Session origin relabel (owner Dec 24, migration 261),
    // one time only: buckets this computer created before the
    // origin column existed are its own OFFLINE sessions (the
    // old model merged pulled live buckets into them, so they
    // carry this computer's session figures). Buckets pulled
    // after the migration arrive with their own origin stamp
    // and are never touched — the marker file makes this run
    // exactly once.
    const originMarker = join(dataDir, "cash-counts-origin-relabelled.json");
    if (!existsSync(originMarker)) {
      const flipped = await client.query(
        `ALTER TABLE retail_cash_counts ADD COLUMN IF NOT EXISTS origin text NOT NULL DEFAULT 'live'`,
      ).then(() => client.query(
        `UPDATE retail_cash_counts SET origin = 'offline' WHERE origin = 'live'`,
      )).catch(() => null);
      if (flipped) {
        writeFileSync(originMarker, JSON.stringify({ at: new Date().toISOString(), rows: flipped.rowCount ?? 0 }, null, 2));
        log(`[sync] relabelled ${flipped.rowCount ?? 0} local session bucket(s) as offline (one-time, migration 261)`);
      }
    }
    // First-sync state is per server (owner Dec 24): a full
    // import completed against a DIFFERENT sync address does
    // not count here — on a fresh subdomain nothing imports
    // automatically again, the owner chooses first (Sync Now /
    // Import All / Full Everything / Upload First Time).
    const firstSyncPending = firstSyncPendingForServer({
      fullImportCompletedAt: before.fullImportCompletedAt,
      stateServerUrl: before.serverUrl,
      serverUrl: cfg.serverUrl,
    });
    const effectiveFullImportCompletedAt = firstSyncPending
      ? null
      : before.fullImportCompletedAt;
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
      fullImportCompletedAt: effectiveFullImportCompletedAt,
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
        loginFileText, onLoginNameChanged,
      })
        .catch(() => null);
      settings = await reconcileSyncSettings(client, dataDir, log)
        .catch(() => settings);
      decision = decideSyncRun({
        mode,
        fullImportCompletedAt: effectiveFullImportCompletedAt,
        syncRequest: settings.syncRequest,
        handledRequestAt,
      });
    }
    if (decision.wait && mode === "auto") {
      // Auto-resume (owner Dec 28, 2026): a first import the
      // owner STARTED (he pressed Import All / Sync Now) and
      // that stopped mid-way — worker killed, app closed, PC
      // restarted — resumes BY ITSELF on the next automatic
      // run; it never sits at "Preparing" or at the choice
      // gate again. The choice was his; only the finishing
      // was interrupted. An import that was never started
      // still waits for his first choice, exactly as before.
      const progressRow = await client
        .query(`SELECT import_progress FROM offline_sync_state WHERE id = 1`)
        .catch(() => ({ rows: [] }));
      if (importWasStarted(progressRow.rows[0]?.import_progress)) {
        decision = { mode: "import-all", request: null };
        log("[sync] resuming the owner's unfinished import automatically — it continues where it left off");
      }
    }
    if (decision.wait) {
      // Truthful wait message (owner Dec 27, 2026): "waiting
      // for the owner's first sync choice" is only true when
      // no import was ever started. If a first import began and
      // stopped mid-way, its per-page progress is still saved —
      // the owner HAS chosen; what he needs is "press Import
      // All again, it resumes", not a message that says he
      // never chose (his movement report filled with the wrong
      // line while Auto Sync kept hitting this gate).
      const progressRow = await client
        .query(`SELECT import_progress FROM offline_sync_state WHERE id = 1`)
        .catch(() => ({ rows: [] }));
      const importInProgress = importWasStarted(
        progressRow.rows[0]?.import_progress,
      );
      const waitError = importInProgress
        ? "The first import did not finish — press Import All from Live in the Sync popup; it will resume where it stopped. Nothing was sent or imported by this automatic run."
        : "Waiting for the owner's first sync choice — nothing was sent or imported.";
      const result = {
        ok: false, reason: decision.reason, pushed: null, pulled: 0,
        importMode: null, pending: before.pending ?? 0,
        pendingByCategory: before.pendingByCategory ?? {},
        fullImportCompletedAt: null,
        firstSyncPending,
        importServerUrl: before.serverUrl ?? null,
      };
      writeFileSync(
        join(dataDir, "sync-status.json"),
        JSON.stringify({ ...before, lastRunAt: new Date().toISOString(), ...result }, null, 2),
      );
      reporter.finish({
        mode,
        ok: false,
        receivedCounts: null,
        pendingAfter: before.pending ?? 0,
        error: waitError,
      });
      log(importInProgress
        ? "[sync] first import unfinished — auto run waits; owner resumes it with Import All"
        : "[sync] waiting for owner import choice; nothing imported");
      return result;
    }
    const runMode = decision.mode;
    // Transient retry for every push in this run (owner
    // Dec 26, 2026): a brief live-server restart (an app
    // update swapping the container) answered 502 after 46 of
    // 74,336 records and the old code stopped the whole run
    // there. The same row now retries across ~76 seconds
    // before the run gives up — long enough to ride out a
    // restart — and only then stops with the reason kept.
    const pushRetryOpts = {
      retryDelaysMs: [3000, 8000, 20000, 45000],
      onRetry: (row, result, waitMs) =>
        log(`[sync] push paused (${result?.error || "server not answering"}) — retrying in ${Math.round(waitMs / 1000)}s`),
    };
    // Same-data check (owner Dec 26, 2026): count both sides
    // and diff them, so the popup can show Offline vs Live per
    // group instead of the owner having to guess whether the
    // data really matches. Best-effort: any failure returns
    // null (check not run), never a fake "same".
    const runCompare = async () => {
      try {
        const live = await fetchLiveCounts(base, cfg.deviceToken);
        if (!live) return null;
        const local = await computeLocalCounts(client);
        return buildCompareResult(local, live);
      } catch {
        return null;
      }
    };
    // Presence verdicts (owner Dec 27, 2026): ask the live
    // server, per master table, which of this computer's row
    // identities it already holds and at what updated_at.
    // queueAllMasters skips exactly the proven no-ops. Any
    // failure answers null for that table — the rows then
    // queue exactly as they always have, so the check can
    // never block or shrink a needed send.
    const fetchPresenceVerdicts = async (table, entries) => {
      if (!entries.length) return new Map();
      const out = new Map();
      for (let i = 0; i < entries.length; i += 1000) {
        const chunk = entries.slice(i, i + 1000);
        let body = null;
        try {
          const res = await fetch(`${base}/api/offline-sync/presence`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${cfg.deviceToken}`,
            },
            body: JSON.stringify({
              table,
              keys: chunk.map((e) => ({ pk: e.pk })),
            }),
            signal: AbortSignal.timeout(60_000),
          });
          body = await res.json().catch(() => ({}));
          if (!res.ok || body.ok === false || !Array.isArray(body.results)) {
            return null;
          }
        } catch {
          return null;
        }
        chunk.forEach((e, j) => {
          out.set(e.entityId, body.results[j] ?? { exists: false, updatedAt: null });
        });
      }
      return out;
    };
    // Non-master groups whose live count can prove this
    // computer holds records the server no longer has (a live
    // reset): only those entities' already-synced rows
    // re-queue. Everything else keeps its synced stamp, so a
    // Send Again resumes the real remainder instead of
    // restarting the whole shop's history.
    const NONMASTER_RESET_GROUPS = [
      { key: "sales", entities: ["sale", "sale_void"], totalsMatter: true },
      { key: "grns", entities: ["grn"] },
      { key: "purchaseReturns", entities: ["purchase_return"] },
      { key: "expenses", entities: ["expense"] },
      { key: "creditTransactions", entities: ["customer_entry"] },
      { key: "supplierTransactions", entities: ["supplier_entry"] },
      { key: "cashCounts", entities: ["session_open", "session_close"] },
      { key: "heldReceipts", entities: ["held_receipt"] },
    ];
    // Queue EVERYTHING this computer holds that live is
    // actually missing (upload-first and Send Again share
    // this): every local sale, money entry, record and master
    // row that has not provably arrived. Master rows are
    // presence-gated one by one; non-master rows re-queue
    // only for a fresh server or a group the counts check
    // proves is missing on live. Nothing already on live
    // travels again, and nothing is ever duplicated — the
    // receivers dedupe by identity as a second line.
    const queueEverything = async (cats, { freshServer = false } = {}) => {
      if (pushEnabled(cats, "sale")) {
        await queueLocalSales(client).catch((e) => log(`[sync] queue: ${e.message}`));
      }
      await queueLocalMoney(client, log, cats).catch((e) =>
        log(`[sync] queue money: ${e.message}`),
      );
      await queueLocalRecords(client, cats, log).catch((e) =>
        log(`[sync] queue records: ${e.message}`),
      );
      const masters = await queueAllMasters(client, log, {
        presence: fetchPresenceVerdicts,
      }).catch((e) => {
        log(`[sync] queue masters: ${e.message}`);
        return { queued: 0, alreadyOnLive: 0 };
      });
      let alreadyOnLive = masters.alreadyOnLive ?? 0;
      await refreshMasterPayloads(client, log).catch((e) =>
        log(`[sync] master refresh: ${e.message}`),
      );
      const settledDeletes = await settleMasterTombstones(
        client, fetchPresenceVerdicts, log,
      ).catch(() => 0);
      alreadyOnLive += settledDeletes;
      reporter.setAlreadyOnLive(alreadyOnLive);
      // Already-synced NON-master rows: re-queue only what
      // this run must prove again — everything for a server
      // this computer has never synced with, or just the
      // groups the counts check shows missing on this server
      // (a live reset emptied it). Same server, nothing
      // missing: no reset at all — the run resumes.
      let resetEntities = null;
      if (!freshServer) {
        resetEntities = [];
        const cmp = await runCompare().catch(() => null);
        if (cmp) {
          for (const g of NONMASTER_RESET_GROUPS) {
            const row = cmp.rows.find((r) => r.key === g.key);
            if (
              row &&
              (row.status === "offline-more" ||
                (g.totalsMatter && row.status === "different"))
            ) {
              resetEntities.push(...g.entities);
            }
          }
        }
      }
      if (freshServer || (resetEntities && resetEntities.length)) {
        await client.query(
          `UPDATE offline_outbox SET synced_at = NULL, attempts = 0
            WHERE synced_at IS NOT NULL AND parked_at IS NULL
              AND entity <> 'master'
              AND ($1::text[] IS NULL OR entity = ANY($1::text[]))`,
          [freshServer ? null : resetEntities],
        ).catch(() => {});
        log(freshServer
          ? "[sync] first sync with this server — all work queues for it"
          : `[sync] live is missing ${resetEntities.join(", ")} work — re-queued for this run`);
      }
      return { alreadyOnLive };
    };
    // Upload First Time (owner Dec 24, 2026): the first attach
    // to a FRESH sync server — this computer's data goes UP and
    // NOTHING is imported in this run. Every local sale, money
    // entry, record and master row that server is missing is
    // queued and pushed (presence-gated, owner Dec 27, 2026:
    // rows already on the server never re-queue, so a repeat
    // press resumes the real remainder instead of restarting
    // the catalog; the receivers dedupe by identity as a
    // second line, so nothing can double). Only when the queue
    // fully drains is this server's first sync marked complete
    // — from then on normal two-way delta sync runs. A
    // part-drained run keeps its progress in the outbox and
    // the next press resumes.
    if (runMode === "upload-first" || runMode === "resend") {
      // Send Again (owner Dec 26, 2026) runs the exact same
      // queue-everything + push-everything as Upload All, any
      // time the owner presses it — its job is to send whatever
      // live is missing (a live reset, a stopped run) and then
      // PROVE both sides match with the counts check below.
      // A server this computer has never completed a sync
      // with (a new subdomain, a replaced server) gets every
      // non-master row re-queued — it has never seen them.
      // The same server keeps every synced stamp: the run
      // resumes the real remainder (owner Dec 27, 2026).
      const freshServer = Boolean(
        firstSyncPending &&
        before.serverUrl &&
        syncServerOrigin(before.serverUrl) &&
        syncServerOrigin(before.serverUrl) !== syncServerOrigin(cfg.serverUrl),
      );
      const queuedAll = await queueEverything(categories, { freshServer });
      const allowUp = (row) => pushEnabled(categories, row.entity, row.payload);
      // Progress total must be counted AFTER queueing (owner
      // Dec 24, 2026): `before.pending` was read at run start,
      // before queueAllMasters queued this computer's rows, so
      // the progress line showed "Sent X of 0" while a full
      // upload was moving — the owner saw no real progress.
      const totalUp = await pendingCountForAllow(client, allowUp)
        .catch(() => before.pending ?? 0);
      reporter.setQueuedTotal(totalUp);
      const upCat = await syncStatus(adminUrl).catch(() => ({}));
      reporter.setQueuedByCategory(upCat.pendingByCategory ?? {});
      const pushedUp = await pushOutbox(client, send, 500, {
        allow: allowUp,
        sendBatch,
        batchSize: 200,
        onPushed: (row) => reporter.onPushed(row),
        ...pushRetryOpts,
      });
      // Drain = every row this run was ALLOWED to push is gone
      // (GAP-A3: push-OFF category rows stay queued by design
      // and must not block the stamp forever), no push error,
      // AND no parked rows (GAP-A2: a row parked in an earlier
      // era never reached the new server, so the first upload
      // is not complete while any parked row remains).
      const remainingAllowed = await pendingCountForAllow(client, allowUp).catch(() => pushedUp.remaining);
      const parkedNow = await parkedOutboxCount(client).catch(() => ({ parked: 0 }));
      const queueDrained = remainingAllowed === 0 && !pushedUp.error && parkedNow.parked === 0;
      // Prove it (owner Dec 26, 2026): a drained queue is not
      // enough — count both sides. If live is still missing
      // records this computer holds, the run is NOT finished,
      // whatever the queue says.
      const compare = await runCompare();
      const drained = queueDrained && !(compare && compare.missingOnLive);
      if (drained) {
        await client.query(
          `UPDATE offline_sync_state
              SET full_import_completed_at = now(), server_url = $1
            WHERE id = 1`,
          [cfg.serverUrl],
        ).catch(() => {});
      }
      const upStatus = await syncStatus(adminUrl).catch(() => ({}));
      const missingGroups = compare && compare.missingOnLive
        ? compare.rows
            .filter((r) => r.status === "offline-more" || r.status === "different")
            .map((r) => r.label)
            .join(", ")
        : null;
      const upResult = {
        ok: drained,
        reason: drained
          ? null
          : queueDrained
            ? "still-missing-on-live"
            : "upload-incomplete",
        pushed: pushedUp,
        pulled: 0,
        alreadyOnLive: queuedAll.alreadyOnLive ?? 0,
        importMode: runMode === "resend" ? "resend" : "upload-first",
        runMode,
        compare,
        importCounts: null,
        pending: upStatus.pending ?? pushedUp.remaining ?? 0,
        pendingByCategory: upStatus.pendingByCategory ?? {},
        categoryPullAt: upStatus.categoryPullAt ?? {},
        conflicts: upStatus.conflicts ?? [],
        skippedCategories: [],
        heldCategories: [],
        parked: upStatus.parked ?? pushedUp.parked ?? 0,
        lastError: pushedUp.error ?? null,
        fullImportCompletedAt: drained
          ? (upStatus.fullImportCompletedAt ?? new Date().toISOString())
          : null,
        firstSyncPending: !drained,
        importServerUrl: drained ? cfg.serverUrl : (before.serverUrl ?? null),
      };
      writeFileSync(
        join(dataDir, "sync-status.json"),
        JSON.stringify({ ...upStatus, lastRunAt: new Date().toISOString(), ...upResult }, null, 2),
      );
      reporter.finish({
        mode: runMode,
        ok: drained,
        receivedCounts: null,
        pendingAfter: upResult.pending,
        error: drained
          ? null
          : queueDrained
            ? `Some data is still only on this computer (${missingGroups ?? "see the check below"}) — press Send Again to send what is missing.`
            : (pushedUp.error
              ?? `${remainingAllowed} record(s) are still waiting to go to the live server — press Send Again to resume.`),
      });
      log(drained
        ? "[sync] upload complete and verified — offline and live counts match; nothing was imported"
        : `[sync] upload part-done: ${remainingAllowed} row(s) still queued${parkedNow.parked ? `, ${parkedNow.parked} parked` : ""}${missingGroups ? `; still missing on live: ${missingGroups}` : ""} — press Send Again to resume`);
      return upResult;
    }
    const forceFull = runMode === "import-all" || runMode === "full-everything";
    categories = runMode === "full-everything"
      ? allCategoriesOn()
      : settings.categories;
    // First sync: full live import BEFORE queueing bills, so bill
    // payloads carry live branch/product/customer UUIDs, never
    // demo-seed IDs. Then push, then a delta pull reconciles
    // stock with whatever those bills did on live. On a server
    // change the import is forced full even though the local
    // state still carries the old server's completion stamp —
    // the new server's data is imported whole, never delta-
    // guessed from the old server's watermarks.
    if (!effectiveFullImportCompletedAt) {
      imported = await importLiveData({
        client, fetchPage, log, categories,
        forceFull: firstSyncPending && Boolean(before.fullImportCompletedAt),
        // Per-page heartbeat: every committed page rewrites the
        // progress file, so the desktop shell's 15-minute
        // no-progress kill can never fire on a live import.
        onProgress: (n) => reporter.receiving(n),
        loginFileText, onLoginNameChanged,
      });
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
    // Same after-queueing total as the upload-first branch:
    // counted once this run's rows are actually in the outbox.
    const stTotal = await syncStatus(adminUrl).catch(() => ({}));
    reporter.setQueuedTotal(stTotal.pending ?? before.pending ?? 0);
    reporter.setQueuedByCategory(stTotal.pendingByCategory ?? {});
    const pushed = await pushOutbox(client, send, 500, {
      allow: (row) => pushEnabled(categories, row.entity, row.payload),
      sendBatch,
      batchSize: 200,
      onPushed: (row) => reporter.onPushed(row),
      ...pushRetryOpts,
    });
    reporter.receiving(imported?.imported ?? 0);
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
      onProgress: (n) => reporter.receiving((imported?.imported ?? 0) + n),
      loginFileText, onLoginNameChanged,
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
    // (GAP-B, sync audit Dec 24) Mark the live request handled
    // ONLY when this run actually ran in the request's mode —
    // a run in any other mode leaves the request fresh so the
    // next auto/manual run still honours it.
    if (decision.request && runMode === decision.request.mode) {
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
    // Honest finish (owner Dec 26, 2026): this run used to
    // report ok whenever the stock pull was not skipped —
    // even when the push had stopped on a server error with
    // thousands of records still waiting, so the popup and
    // the completion dialog said "finished" over data that
    // never left this computer. A run is finished ONLY when
    // the push had no error, nothing this run was allowed to
    // send is still waiting, no row is parked unsent, the
    // pull was not held back, AND the Offline vs Live compare
    // shows nothing missing on live (Jan 1, 2027).
    const pendingAllowed = await pendingCountForAllow(client, (row) =>
      pushEnabled(categories, row.entity, row.payload),
    ).catch(() => status.pending ?? 0);
    const parkedCount = status.parked ?? pushed.parked ?? 0;
    // Same-data check after the run (best-effort): the popup
    // shows Offline vs Live counts from the status file.
    const compare = await runCompare();
    // The compare is part of "finished" too (owner Jan 1, 2027):
    // a queue-phase failure (the sale queue query throwing on
    // uuid = text) leaves the outbox empty, so every queue-side
    // check passes while bills never left this computer — and
    // this run used to report ok over exactly that, with its own
    // compare showing sales missing on live. If the counts say
    // live is still missing records this computer holds, the run
    // is NOT finished, whatever the queue says — the same rule
    // the upload-first branch already applies.
    const compareBehind = Boolean(compare && compare.missingOnLive);
    const missingGroups = compareBehind
      ? compare.rows
          .filter((r) => r.status === "offline-more" || r.status === "different")
          .map((r) => r.label)
          .join(", ")
      : null;
    const runOk =
      !pushed.error && !pullSkipped && pendingAllowed === 0 && parkedCount === 0 && !compareBehind;
    const runReason = pullSkipped
      ?? (pushed.error
        ? "push-stopped"
        : pendingAllowed > 0
          ? "still-waiting"
          : parkedCount > 0
            ? "records-parked"
            : compareBehind
              ? "still-missing-on-live"
              : null);
    const runError = runOk
      ? null
      : pullSkipped
        ? "Stock quantities will refresh after the pending bills and work have synced."
        : pushed.error
          ? `Sync stopped: ${pushed.error}. ${pendingAllowed} record(s) are still waiting on this computer — press Send Again to send them. Nothing was lost.`
          : pendingAllowed > 0
            ? `${pendingAllowed} record(s) are still waiting to go to the live server — press Send Again to send them.`
            : parkedCount > 0
              ? `${parkedCount} record(s) could not be sent and are set aside. ${(status.parkedBreakdown ?? []).slice(0, 3).map((g) => `${g.count} × ${g.table ?? g.entity ?? "record"}: ${g.reason ?? "the live server refused it"}`).join("; ")} Press Send Again to try them once more — nothing was lost.`
              : `Some data is still only on this computer (${missingGroups ?? "see the check below"}) — press Send Again to send what is missing. Nothing was lost.`;
    const result = {
      ok: runOk,
      reason: runReason,
      compare,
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
      parkedBreakdown: status.parkedBreakdown ?? [],
      lastError: status.lastError ?? pushed.error ?? null,
      fullImportCompletedAt: status.fullImportCompletedAt ?? null,
      firstSyncPending: status.fullImportCompletedAt
        ? firstSyncPendingForServer({
            fullImportCompletedAt: status.fullImportCompletedAt,
            stateServerUrl: status.serverUrl,
            serverUrl: cfg.serverUrl,
          })
        : firstSyncPending,
      importServerUrl: status.serverUrl ?? null,
    };
    writeFileSync(
      join(dataDir, "sync-status.json"),
      JSON.stringify({ ...status, lastRunAt: new Date().toISOString(), ...result }, null, 2),
    );
    reporter.finish({
      mode: runMode,
      ok: result.ok,
      receivedCounts: imported?.counts ?? null,
      pendingAfter: result.pending,
      error: result.ok ? null : (runError ?? result.lastError ?? result.reason ?? "sync-incomplete"),
    });
    return result;
  } catch (e) {
    // A run must never die in silence (owner Dec 28, 2026):
    // an import page that failed to fetch or apply used to
    // throw straight out of this function — the worker process
    // exited, and the desktop shell stamped only the generic
    // "the sync worker stopped before finishing" line into the
    // progress file. The owner stood at "Preparing…" with no
    // reason on screen while the real error sat in a log file
    // he never sees. Now the REAL error is the run's result:
    // it is logged in full, written into sync-status.json, and
    // finished into the progress file + movement history, so
    // the Sync popup shows exactly what stopped the run (for
    // example "live import products: http-500") and what to do
    // next. Nothing is marked complete; the next press resumes.
    const msg = e?.message || String(e);
    log(`[sync] run stopped: ${e?.stack || msg}`);
    const failure = {
      ok: false,
      reason: "worker-error",
      error: msg,
      pushed: null,
      pulled: 0,
      importMode: null,
      pending: before.pending ?? 0,
      pendingByCategory: before.pendingByCategory ?? {},
      fullImportCompletedAt: before.fullImportCompletedAt ?? null,
      firstSyncPending: !before.fullImportCompletedAt,
      importServerUrl: before.serverUrl ?? null,
    };
    try {
      writeFileSync(
        join(dataDir, "sync-status.json"),
        JSON.stringify({ ...before, lastRunAt: new Date().toISOString(), ...failure }, null, 2),
      );
    } catch { /* the progress finish below still carries it */ }
    reporter.finish({
      mode,
      ok: false,
      receivedCounts: null,
      pendingAfter: failure.pending,
      error: `Sync stopped: ${msg} — press the sync button again; nothing was lost, unsynced work stays on this computer.`,
    });
    return failure;
  } finally {
    await client.end().catch(() => {});
  }
}
