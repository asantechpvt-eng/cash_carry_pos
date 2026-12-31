// Offline POS sync — first slice (Phase 1).
//
// Contract (full design in offline/SYNC.md):
//   * Every local change is queued in offline_outbox with a
//     client-generated UUID (entity_id). For a sale that UUID is
//     the sale's client_ref, which the server already dedupes:
//     pushing the same sale twice returns the original bill, never
//     a duplicate.
//   * pushOutbox() sends pending rows to the sync receiver and
//     marks each row synced only after the receiver accepts it.
//   * Branch scoping: every row carries branch_id; staff are bound
//     to their branch, only the owner sees all branches. The
//     receiver must reject a row whose branch_id is not the
//     device's branch (owner devices excepted).
//   * Stock syncs as movements, never as an absolute overwrite.
//
// Quarantine (mix audit Dec 17, C2): one poison bill (a product
// deleted on live, a validation the server will never accept)
// must not block every later bill or the stock pull forever. A
// permanent rejection is counted, and after MAX_ATTEMPTS the row
// is PARKED with its reason (parked_at / park_reason): it stays
// in the outbox, visible in the sync status, out of the push and
// out of the pull guard, while the rest of the queue drains.
// Transient failures (network, 5xx, auth/config, rate limit)
// stop the push WITHOUT counting towards parking — an internet
// outage must never park good bills. A parked row un-parks when
// its payload is rebuilt differently (queueLocalSales refresh),
// so a fixed build retries it exactly once per payload change.

export const OUTBOX_MAX_ATTEMPTS = 5;

export async function ensureOutboxQuarantineColumns(client) {
  await client.query(
    `ALTER TABLE offline_outbox
       ADD COLUMN IF NOT EXISTS parked_at timestamptz,
       ADD COLUMN IF NOT EXISTS park_reason text`,
  );
}

export async function queueOutbox(client, { tenantId, branchId, entity, entityId, action = "upsert", payload }) {
  const r = await client.query(
    `INSERT INTO offline_outbox (tenant_id, branch_id, entity, entity_id, action, payload)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (entity, entity_id, action) DO UPDATE SET payload = EXCLUDED.payload
     RETURNING id, synced_at`,
    [tenantId, branchId ?? null, entity, entityId, action, JSON.stringify(payload)],
  );
  return r.rows[0];
}

// Push order (owner Dec 22): master rows first (a product or
// customer created offline must exist on live before the bill
// or payment that names it), then purchases/stock, sales,
// money, held/session-open, and session close last (its figures
// include the bills). Within master, parents before children.
const PUSH_ORDER = `
  CASE entity
    WHEN 'master' THEN 0
    WHEN 'grn' THEN 1
    WHEN 'purchase_return' THEN 1
    WHEN 'stock_adjustment' THEN 1
    WHEN 'stock_count' THEN 1
    WHEN 'stock_transfer' THEN 1
    WHEN 'sale' THEN 2
    WHEN 'sale_void' THEN 2
    WHEN 'expense' THEN 3
    WHEN 'supplier_entry' THEN 3
    WHEN 'customer_entry' THEN 3
    WHEN 'cash_movement' THEN 3
    WHEN 'held_receipt' THEN 4
    WHEN 'session_open' THEN 4
    WHEN 'session_close' THEN 5
    ELSE 6
  END,
  CASE payload ->> 'table'
    WHEN 'branches' THEN 0
    WHEN 'roles' THEN 1
    WHEN 'departments' THEN 2
    WHEN 'retail_line_items' THEN 2
    WHEN 'retail_subcategories' THEN 2
    WHEN 'retail_product_groups' THEN 2
    WHEN 'stock_locations' THEN 2
    WHEN 'retail_customer_types' THEN 2
    WHEN 'suppliers' THEN 3
    WHEN 'customers' THEN 3
    WHEN 'users' THEN 4
    WHEN 'user_credentials' THEN 5
    WHEN 'retail_salespersons' THEN 5
    WHEN 'products' THEN 6
    WHEN 'product_units' THEN 7
    WHEN 'product_barcodes' THEN 7
    WHEN 'retail_branch_prices' THEN 8
    WHEN 'retail_customer_prices' THEN 8
    WHEN 'retail_schemes' THEN 8
    WHEN 'retail_banks' THEN 9
    WHEN 'accounts' THEN 9
    WHEN 'expense_categories' THEN 9
    WHEN 'h_office_accounts' THEN 9
    ELSE 10
  END,
  created_at`;

export async function pendingOutbox(client, limit = 100, entities = null) {
  const r = await client.query(
    `SELECT id, tenant_id, branch_id, entity, entity_id, action, payload,
            attempts, created_at
       FROM offline_outbox
      WHERE synced_at IS NULL AND parked_at IS NULL
        AND ($2::text[] IS NULL OR entity = ANY($2::text[]))
      ORDER BY ${PUSH_ORDER} LIMIT $1`,
    [limit, entities],
  );
  return r.rows;
}

/** Every still-pending (unparked, unsynced) row — the pull guard
 *  counts ALL of them, never just the fetched page (C10: more
 *  than one page of bills used to read as "100 remaining" and,
 *  worse, a page that drained read as 0 while page 2 still held
 *  bills whose stock the pull would resurrect). */
export async function pendingOutboxCount(client, entities = null) {
  const r = await client.query(
    `SELECT count(*)::int AS n FROM offline_outbox
      WHERE synced_at IS NULL AND parked_at IS NULL
        AND ($1::text[] IS NULL OR entity = ANY($1::text[]))`,
    [entities],
  );
  return r.rows[0].n;
}

/** Pending count of only the rows an allow() filter would push
 *  (sync audit Dec 24, GAP-A3): rows whose category push is OFF
 *  stay queued by design and must not block a drain check — the
 *  Upload First Time stamp waits only for rows this run was
 *  actually allowed to send. */
export async function pendingCountForAllow(client, allow) {
  if (typeof allow !== "function") return pendingOutboxCount(client);
  const scan = await client.query(
    `SELECT entity, payload ->> 'table' AS table_name
       FROM offline_outbox
      WHERE synced_at IS NULL AND parked_at IS NULL`,
  );
  return scan.rows.filter((r) =>
    allow({ entity: r.entity, payload: { table: r.table_name } }),
  ).length;
}

/** Pending counts per entity (+ master table) for the popup. */
export async function pendingOutboxByEntity(client) {
  const r = await client.query(
    `SELECT entity, payload ->> 'table' AS table_name, count(*)::int AS n
       FROM offline_outbox
      WHERE synced_at IS NULL AND parked_at IS NULL
      GROUP BY entity, payload ->> 'table'`,
  ).catch(() => ({ rows: [] }));
  return r.rows;
}

export async function parkedOutboxCount(client) {
  const r = await client.query(
    `SELECT count(*)::int AS n,
            (SELECT park_reason FROM offline_outbox
              WHERE parked_at IS NOT NULL
              ORDER BY parked_at DESC LIMIT 1) AS last_error
       FROM offline_outbox WHERE parked_at IS NOT NULL AND synced_at IS NULL`,
  );
  return { parked: r.rows[0].n, lastError: r.rows[0].last_error ?? null };
}

/** (Owner Dec 31, 2026) WHAT is set aside and WHY, in groups:
 *  the owner saw only "83 records could not be sent" with no
 *  way to know which records or what blocked them. The popup
 *  now lists each group — category/table, how many, and the
 *  exact reason the server gave — so a parked day (sessions,
 *  cash counts) is visible by name, never a bare count. */
export async function parkedOutboxBreakdown(client) {
  const r = await client.query(
    `SELECT entity, payload ->> 'table' AS table_name, park_reason,
            count(*)::int AS n
       FROM offline_outbox
      WHERE parked_at IS NOT NULL AND synced_at IS NULL
      GROUP BY entity, payload ->> 'table', park_reason
      ORDER BY n DESC
      LIMIT 20`,
  ).catch(() => ({ rows: [] }));
  return r.rows.map((row) => ({
    entity: row.entity,
    table: row.table_name ?? null,
    reason: row.park_reason ?? null,
    count: row.n,
  }));
}

/** (Owner Dec 31, 2026) Send Again gives every set-aside record
 *  ONE fresh attempt: the park is lifted and the attempt count
 *  reset, so the push below retries them like new. A record
 *  that still cannot land re-parks through the push's own
 *  attempts rule with its fresh reason — Send Again can never
 *  spin a poison record in a loop inside one run, and nothing
 *  is ever deleted here. */
export async function unparkParkedOutbox(client) {
  const r = await client.query(
    `UPDATE offline_outbox
        SET parked_at = NULL, park_reason = NULL, attempts = 0
      WHERE parked_at IS NOT NULL AND synced_at IS NULL`,
  ).catch(() => ({ rowCount: 0 }));
  return r.rowCount ?? 0;
}

/** Source table + identity column for every non-master outbox
 *  entity: the local row a pending upsert was queued from. */
export const OUTBOX_ENTITY_SOURCES = {
  sale: ["retail_sales", "client_ref"],
  sale_void: ["retail_sales", "client_ref"],
  expense: ["expenses", "id"],
  cash_movement: ["retail_cash_movements", "id"],
  customer_entry: ["credit_transactions", "id"],
  supplier_entry: ["supplier_transactions", "id"],
  session_open: ["retail_cash_counts", "id"],
  session_close: ["retail_cash_counts", "id"],
  held_receipt: ["retail_held_receipts", "id"],
  grn: ["retail_grns", "id"],
  purchase_return: ["retail_purchase_returns", "id"],
  stock_adjustment: ["retail_stock_adjustments", "id"],
  stock_count: ["retail_stock_counts", "id"],
  stock_transfer: ["stock_transfers", "id"],
};

/**
 * Stale queue sweep, non-master entities (owner Dec 27, 2026):
 * a pending UPSERT whose source row no longer exists on this
 * computer is dead weight from a local Data Reset (the reset
 * is per-side: its rows leave quietly, but queue entries made
 * before the reset stayed and kept "Waiting" in the tens of
 * thousands, and every run had to wade through them before
 * real work). Sending one would resurrect data the owner
 * deliberately cleared on this side, so the entry is dropped
 * — the queue functions rebuild entries from live local rows
 * every run, so anything that still exists re-queues itself
 * exact. Delete-action rows are NEVER touched (an intentional
 * delete still travels), parked rows are left for the owner
 * to see, and an entity whose source table is missing on an
 * older local schema is skipped, never an error.
 */
export async function pruneStaleOutbox(client, log = console.log) {
  let dropped = 0;
  for (const [entity, [table, keyCol]] of Object.entries(OUTBOX_ENTITY_SOURCES)) {
    const r = await client
      .query(
        `DELETE FROM offline_outbox o
          WHERE o.entity = $1 AND o.action = 'upsert'
            AND o.synced_at IS NULL AND o.parked_at IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM ${table} s WHERE s.${keyCol}::text = o.entity_id::text
            )`,
        [entity],
      )
      .catch(() => ({ rowCount: 0 }));
    dropped += r.rowCount ?? 0;
  }
  if (dropped) {
    log(`[sync] dropped ${dropped} stale queue entr(ies) — their records are no longer on this computer (not sent)`);
  }
  return dropped;
}

/** Is this send failure one the server will keep giving for this
 *  exact payload (park after attempts), or a transient/config
 *  failure that must stop the push and retry later untouched? */
export function isPermanentPushFailure(result) {
  if (!result || result.ok) return false;
  if (result.retryable === true) return false;
  if (result.permanent === true) return true;
  const status = Number(result.status);
  if (Number.isFinite(status) && status > 0) {
    // Auth/config (401/403), timeout (408) and rate limit (429)
    // are never the bill's fault; 5xx is the server's moment.
    if (status === 401 || status === 403 || status === 408 || status === 429) return false;
    if (status >= 500) return false;
    return status >= 400;
  }
  // No status (older sender / plain rejection): count it towards
  // parking so a poison row cannot block the queue forever, but
  // only after the full attempt budget.
  return true;
}

/**
 * Push pending rows through `send(row) -> { ok, duplicate?,
 * error?, status?, permanent?, retryable? }`, page by page until
 * the queue is empty, a transient failure stops the push, or a
 * whole page makes no progress. Permanent failures continue with
 * the next row and park after `maxAttempts`.
 *
 * Returns { pushed, parked, remaining, error? } where remaining
 * is the TRUE pending count after the push (all pages, parked
 * excluded) — the figure the pull guard must use.
 */
export async function pushOutbox(client, send, limit = 100, opts = {}) {
  const maxAttempts = opts.maxAttempts ?? OUTBOX_MAX_ATTEMPTS;
  // Transient retry (owner Dec 26, 2026): one brief server
  // hiccup — the live app container restarting for an update,
  // a 502 from the proxy — used to stop the whole run on the
  // first failed row, leaving thousands of records "waiting"
  // until the owner pressed sync again and guessed. The worker
  // now passes retryDelaysMs: the SAME row is retried after
  // each delay before the run gives up on it. Permanent
  // rejections never retry (they park on the attempt budget,
  // exactly as before), and with no delays passed the behaviour
  // is the old stop-at-once — unit tests pin both.
  const retryDelays = Array.isArray(opts.retryDelaysMs) ? opts.retryDelaysMs : [];
  const sleep = typeof opts.sleep === "function"
    ? opts.sleep
    : (ms) => new Promise((r) => setTimeout(r, ms));
  // Category push toggles (owner Dec 22): only entities whose
  // category push is ON leave this computer. The rest stay
  // queued, counted in the popup, and push exact when turned
  // back ON. opts.allow(row) decides per row (master rows are
  // gated by their table's category).
  const allow = typeof opts.allow === "function" ? opts.allow : null;
  await ensureOutboxQuarantineColumns(client).catch(() => {});
  let pushed = 0;
  let parked = 0;
  let error = null;
  for (;;) {
    let rows;
    if (allow) {
      // Lightweight scan of the whole queue so a large backlog
      // in an OFF category can never starve allowed rows behind
      // it; full payloads load only for the page being pushed.
      const scan = await client.query(
        `SELECT id, entity, payload ->> 'table' AS table_name
           FROM offline_outbox
          WHERE synced_at IS NULL AND parked_at IS NULL
          ORDER BY ${PUSH_ORDER}`,
      );
      const ids = scan.rows
        .filter((r) => allow({ entity: r.entity, payload: { table: r.table_name } }))
        .slice(0, limit)
        .map((r) => r.id);
      if (!ids.length) break;
      const full = await client.query(
        `SELECT id, tenant_id, branch_id, entity, entity_id, action, payload,
                attempts, created_at
           FROM offline_outbox WHERE id = ANY($1::uuid[])
          ORDER BY ${PUSH_ORDER}`,
        [ids],
      );
      rows = full.rows;
    } else {
      rows = await pendingOutbox(client, limit);
    }
    if (!rows.length) break;
    let progress = 0;
    let stopped = false;
    // One row's outcome, applied exactly as the single-row path
    // always has. Returns false when the run must stop here
    // (transient failure — this row goes first next sync).
    const applyResult = async (row, result) => {
      if (result?.ok) {
        await client.query(
          "UPDATE offline_outbox SET synced_at = now(), attempts = attempts + 1, last_error = NULL WHERE id = $1",
          [row.id],
        );
        pushed++;
        progress++;
        // Movement tally (owner Dec 24, 2026): the worker
        // counts every row that really left this computer, by
        // category, for the Sync popup's data movement report.
        if (typeof opts.onPushed === "function") {
          try { opts.onPushed(row, pushed); } catch { /* tally never blocks a push */ }
        }
        return true;
      }
      const reason = result?.error || "rejected";
      if (!isPermanentPushFailure(result)) {
        // Transient / auth / server-down: record why, stop here,
        // count nothing towards parking. The next sync retries
        // this row first, exactly as before.
        await client.query(
          "UPDATE offline_outbox SET last_error = $2 WHERE id = $1",
          [row.id, reason],
        );
        error = reason;
        return false;
      }
      const attempts = Number(row.attempts || 0) + 1;
      const parkNow = result.permanent === true || attempts >= maxAttempts;
      if (parkNow) {
        await client.query(
          `UPDATE offline_outbox
              SET attempts = attempts + 1, last_error = $2,
                  parked_at = now(), park_reason = $2
            WHERE id = $1`,
          [row.id, reason],
        );
        parked++;
      } else {
        await client.query(
          "UPDATE offline_outbox SET attempts = attempts + 1, last_error = $2 WHERE id = $1",
          [row.id, reason],
        );
      }
      error = reason;
      progress++;
      // Continue with the rest of the queue — this bill no longer
      // blocks the bills behind it.
      return true;
    };
    const sendRowWithRetry = async (row) => {
      let result;
      let retryIdx = 0;
      for (;;) {
        try {
          result = await send(row);
        } catch (e) {
          result = { ok: false, error: String(e?.message || e), retryable: true };
        }
        if (result?.ok || isPermanentPushFailure(result)) break;
        if (retryIdx >= retryDelays.length) break;
        const waitMs = retryDelays[retryIdx++];
        if (typeof opts.onRetry === "function") {
          try { opts.onRetry(row, result, waitMs); } catch { /* logging only */ }
        }
        await sleep(waitMs);
      }
      return applyResult(row, result);
    };
    // Batch master push (owner Dec 27, 2026 — sync speed): the
    // backlog that hurts (74k Products & Prices rows) is master
    // rows, and one HTTP request + one server transaction per
    // row made a full upload take hours. When the worker passes
    // opts.sendBatch, consecutive master rows travel together
    // (up to batchSize per request, one outcome per row from
    // the server) and each outcome lands through the SAME
    // applyResult as a single push — synced stamp, parking,
    // transient stop, tally, all identical. Money/sale/record
    // rows never batch: their replay stays one by one. A server
    // too old for batches answers without a results array —
    // the sender flags fallback and those rows go one by one.
    const sendBatch = typeof opts.sendBatch === "function" ? opts.sendBatch : null;
    const batchSize = Math.max(1, Math.floor(Number(opts.batchSize) || 200));
    let batchBuffer = [];
    const flushBatch = async () => {
      if (!batchBuffer.length) return true;
      const batch = batchBuffer;
      batchBuffer = [];
      let results = null;
      let batchFailure = null;
      let retryIdx = 0;
      for (;;) {
        let out;
        try {
          out = await sendBatch(batch);
        } catch (e) {
          out = { ok: false, error: String(e?.message || e), retryable: true };
        }
        if (Array.isArray(out)) { results = out; break; }
        if (out?.fallback) {
          for (const row of batch) {
            if (!(await sendRowWithRetry(row))) return false;
          }
          return true;
        }
        batchFailure = out;
        if (isPermanentPushFailure(out)) break;
        if (retryIdx >= retryDelays.length) break;
        const waitMs = retryDelays[retryIdx++];
        if (typeof opts.onRetry === "function") {
          try { opts.onRetry(batch[0], out, waitMs); } catch { /* logging only */ }
        }
        await sleep(waitMs);
      }
      if (!results) {
        // The batch as a whole failed: the first row carries
        // the outcome (transient stop, or the parking path) and
        // the rest stay pending for the next run — nothing is
        // stamped that the server did not confirm.
        return applyResult(batch[0], batchFailure ?? { ok: false, error: "batch-failed" });
      }
      for (let i = 0; i < batch.length; i++) {
        const proceed = await applyResult(
          batch[i],
          results[i] ?? { ok: false, error: "missing-batch-result", status: 422 },
        );
        if (!proceed) return false;
      }
      return true;
    };
    for (const row of rows) {
      if (sendBatch && row.entity === "master") {
        batchBuffer.push(row);
        if (batchBuffer.length >= batchSize) {
          if (!(await flushBatch())) { stopped = true; break; }
        }
        continue;
      }
      if (!(await flushBatch())) { stopped = true; break; }
      if (!(await sendRowWithRetry(row))) { stopped = true; break; }
    }
    if (!stopped && !(await flushBatch())) stopped = true;
    if (stopped || progress === 0) break;
    if (rows.length < limit) break;
  }
  const remaining = await pendingOutboxCount(client);
  if (remaining === 0) {
    await client.query("UPDATE offline_sync_state SET last_push_at = now() WHERE id = 1");
    if (parked === 0) error = null;
  }
  return { pushed, parked, remaining, ...(error ? { error } : {}) };
}

/** HTTP sender for the real receiver (not used against live in Phase 1). */
export function httpSender(serverUrl, deviceToken) {
  return async (row) => {
    const res = await fetch(`${serverUrl.replace(/\/$/, "")}/api/offline-sync/push`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(deviceToken ? { Authorization: `Bearer ${deviceToken}` } : {}),
      },
      body: JSON.stringify({
        entity: row.entity,
        entityId: row.entity_id,
        branchId: row.branch_id,
        action: row.action,
        payload: row.payload,
      }),
    });
    const body = await res.json().catch(() => ({}));
    return res.ok && body.ok !== false
      ? { ok: true, duplicate: body.duplicate === true }
      : { ok: false, error: body.error || `http-${res.status}`, status: res.status };
  };
}

/** Batch HTTP sender for master rows (owner Dec 27, 2026):
 *  sends up to a page of master rows in ONE request and maps
 *  the server's per-row results back onto the outbox rows.
 *  Returns an array of per-row results, a batch-level failure
 *  object, or { fallback: true } when the server is too old to
 *  batch (its answer carries no results array) — pushOutbox
 *  then sends those rows one by one, so a mixed-version pair
 *  can never wedge on the new path. */
export function httpBatchSender(serverUrl, deviceToken) {
  return async (rows) => {
    const res = await fetch(`${serverUrl.replace(/\/$/, "")}/api/offline-sync/push`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(deviceToken ? { Authorization: `Bearer ${deviceToken}` } : {}),
      },
      body: JSON.stringify({
        records: rows.map((row) => ({
          entity: row.entity,
          entityId: row.entity_id,
          branchId: row.branch_id,
          action: row.action,
          payload: row.payload,
        })),
      }),
      signal: AbortSignal.timeout(120_000),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok && body.ok !== false && Array.isArray(body.results)) {
      return body.results.map((r) =>
        r?.ok
          ? { ok: true, duplicate: r.duplicate === true, ...(r.conflict ? { conflict: r.conflict } : {}) }
          : { ok: false, error: r?.error || "rejected", status: r?.status ?? 422 },
      );
    }
    // No results array: this server does not speak batch (an
    // older build reads {records} as one odd record and refuses
    // it). Fall back to the one-by-one sender for these rows —
    // that path surfaces the real per-row outcome (success, a
    // park reason, or the transient stop), so the batch attempt
    // can never stamp or park a row the server never judged.
    return {
      fallback: true,
      ok: false,
      error: body.error || `http-${res.status}`,
      status: res.status,
    };
  };
}
