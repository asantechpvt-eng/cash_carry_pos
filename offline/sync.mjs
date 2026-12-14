// Offline POS sync — first slice (Phase 1).
//
// Contract (full design in offline/SYNC.md):
//   * Every local change is queued in offline_outbox with a
//     client-generated UUID (entity_id). For a sale that UUID is
//     the sale's client_ref, which the server already dedupes:
//     pushing the same sale twice returns the original bill, never
//     a duplicate.
//   * pushOutbox() sends pending rows in order to the sync
//     receiver and marks each row synced only after the receiver
//     accepts it. A failure stops the push; rows stay queued.
//   * Branch scoping: every row carries branch_id; staff are bound
//     to their branch, only the owner sees all branches. The
//     receiver must reject a row whose branch_id is not the
//     device's branch (owner devices excepted).
//   * Stock syncs as movements, never as an absolute overwrite.
//
// Phase 1 ships the queue + push client and proves them against a
// mock receiver (offline/sync.test.mjs). It does NOT connect to
// the live server.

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
    `SELECT id, tenant_id, branch_id, entity, entity_id, action, payload, created_at
       FROM offline_outbox WHERE synced_at IS NULL
      ORDER BY created_at LIMIT $1`,
    [limit],
  );
  return r.rows;
}

/**
 * Push pending rows through `send(row) -> { ok, duplicate? }`.
 * Stops at the first failure so order is preserved.
 */
export async function pushOutbox(client, send, limit = 100) {
  const rows = await pendingOutbox(client, limit);
  let pushed = 0;
  for (const row of rows) {
    let result;
    try {
      result = await send(row);
    } catch (e) {
      result = { ok: false, error: String(e?.message || e) };
    }
    if (!result?.ok) {
      await client.query(
        "UPDATE offline_outbox SET attempts = attempts + 1, last_error = $2 WHERE id = $1",
        [row.id, result?.error || "rejected"],
      );
      return { pushed, remaining: rows.length - pushed, error: result?.error || "rejected" };
    }
    await client.query(
      "UPDATE offline_outbox SET synced_at = now(), attempts = attempts + 1, last_error = NULL WHERE id = $1",
      [row.id],
    );
    pushed++;
  }
  await client.query("UPDATE offline_sync_state SET last_push_at = now() WHERE id = 1");
  return { pushed, remaining: 0 };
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
      : { ok: false, error: body.error || `http-${res.status}` };
  };
}
