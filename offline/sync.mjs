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

export async function pendingOutbox(client, limit = 100) {
  const r = await client.query(
    `SELECT id, tenant_id, branch_id, entity, entity_id, action, payload,
            attempts, created_at
       FROM offline_outbox
      WHERE synced_at IS NULL AND parked_at IS NULL
      ORDER BY created_at LIMIT $1`,
    [limit],
  );
  return r.rows;
}

/** Every still-pending (unparked, unsynced) row — the pull guard
 *  counts ALL of them, never just the fetched page (C10: more
 *  than one page of bills used to read as "100 remaining" and,
 *  worse, a page that drained read as 0 while page 2 still held
 *  bills whose stock the pull would resurrect). */
export async function pendingOutboxCount(client) {
  const r = await client.query(
    `SELECT count(*)::int AS n FROM offline_outbox
      WHERE synced_at IS NULL AND parked_at IS NULL`,
  );
  return r.rows[0].n;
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
  await ensureOutboxQuarantineColumns(client).catch(() => {});
  let pushed = 0;
  let parked = 0;
  let error = null;
  for (;;) {
    const rows = await pendingOutbox(client, limit);
    if (!rows.length) break;
    let progress = 0;
    let stopped = false;
    for (const row of rows) {
      let result;
      try {
        result = await send(row);
      } catch (e) {
        result = { ok: false, error: String(e?.message || e), retryable: true };
      }
      if (result?.ok) {
        await client.query(
          "UPDATE offline_outbox SET synced_at = now(), attempts = attempts + 1, last_error = NULL WHERE id = $1",
          [row.id],
        );
        pushed++;
        progress++;
        continue;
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
        stopped = true;
        break;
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
    }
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
