// Master-data change capture for offline -> live sync (owner
// Dec 22, 2026: products/prices, customers, suppliers, users/
// permissions and settings/themes edited offline must reach
// live, exactly like live edits already reach offline).
//
// How it works, without touching every app write path: the sync
// worker installs a small trigger on each master table in the
// LOCAL database only (never on live). Every local insert/
// update/delete queues one outbox row (entity "master") in the
// same transaction as the change itself, so nothing can be
// missed and re-editing the same row coalesces into one pending
// row carrying the latest state. Rows arriving from live during
// an import set app.sync_import=1 and are NOT re-queued — pulled
// data never echoes back. Before pushing, the worker refreshes
// each payload from the current row (or a tombstone when the row
// is gone), so the server always receives the newest state and
// applies newer-wins with a conflict log.

import { createHash } from "node:crypto";
import { DEVICE_SETTING_COLUMNS, MASTER_SYNC_TABLES } from "./sync-categories.mjs";

/** Primary-key columns per master table (default: id). */
export const MASTER_TABLE_PK = {
  user_credentials: ["user_id"],
  retail_role_permissions: ["tenant_id", "role", "module"],
  retail_user_permissions: ["tenant_id", "user_id", "permission"],
  retail_receipt_designs: ["tenant_id", "kind"],
  loyalty_settings: ["tenant_id"],
  tenant_settings: ["tenant_id"],
  offline_sync_settings: ["tenant_id"],
};

export function masterPk(table) {
  return MASTER_TABLE_PK[table] ?? ["id"];
}

const CAPTURE_FUNCTION = `
CREATE OR REPLACE FUNCTION offline_sync_master_capture() RETURNS trigger AS $fn$
DECLARE
  row_json jsonb;
  pk_json jsonb := '{}'::jsonb;
  pk_text text := '';
  col text;
  entity_uuid uuid;
BEGIN
  IF current_setting('app.sync_import', true) = '1' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  -- Data Reset stays per-side (owner Dec 27, 2026): the reset
  -- store mutes capture for its whole transaction, so a local
  -- reset never queues tombstones that would wipe live.
  IF current_setting('app.sync_tombstone_mute', true) = '1' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  row_json := to_jsonb(COALESCE(NEW, OLD));
  FOREACH col IN ARRAY TG_ARGV[1:array_length(TG_ARGV, 1) - 1] LOOP
    pk_json := pk_json || jsonb_build_object(col, row_json -> col);
    pk_text := pk_text || '|' || COALESCE(row_json ->> col, '');
  END LOOP;
  IF array_length(TG_ARGV, 1) = 2 AND TG_ARGV[1] IN ('id', 'user_id', 'tenant_id') THEN
    entity_uuid := (row_json ->> TG_ARGV[1])::uuid;
  ELSE
    entity_uuid := md5(TG_ARGV[0] || pk_text)::uuid;
  END IF;
  INSERT INTO offline_outbox (tenant_id, branch_id, entity, entity_id, action, payload)
  VALUES (
    COALESCE((row_json ->> 'tenant_id')::uuid,
             (SELECT id FROM tenants WHERE slug IN ('cashcarry', 'offline-demo')
               ORDER BY slug LIMIT 1)),
    NULLIF(row_json ->> 'branch_id', '')::uuid,
    'master',
    entity_uuid,
    'upsert',
    jsonb_build_object(
      'table', TG_ARGV[0],
      'pk', pk_json,
      'deleted', TG_OP = 'DELETE',
      'changedAt', now()
    )
  )
  ON CONFLICT (entity, entity_id, action) DO UPDATE
    SET payload = EXCLUDED.payload,
        synced_at = NULL,
        parked_at = NULL,
        park_reason = NULL,
        attempts = 0,
        last_error = NULL;
  RETURN COALESCE(NEW, OLD);
EXCEPTION WHEN OTHERS THEN
  -- Capture must never break punching: a queue failure leaves
  -- the change local and visible via the next full check, it
  -- never rolls back the owner's own edit.
  RETURN COALESCE(NEW, OLD);
END;
$fn$ LANGUAGE plpgsql;
`;

/** Install/refresh the capture triggers in the local database. */
export async function ensureMasterSyncTriggers(client) {
  await client.query(CAPTURE_FUNCTION);
  for (const table of MASTER_SYNC_TABLES) {
    const pk = masterPk(table);
    const args = [table, ...pk].map((a) => `'${a}'`).join(", ");
    await client.query(
      `DROP TRIGGER IF EXISTS offline_sync_master_${table} ON ${table}`,
    ).catch(() => {});
    await client.query(
      `CREATE TRIGGER offline_sync_master_${table}
         AFTER INSERT OR UPDATE OR DELETE ON ${table}
         FOR EACH ROW EXECUTE FUNCTION offline_sync_master_capture(${args})`,
    ).catch(() => {
      // Table missing on an older local schema: that category
      // simply has nothing to capture until the app updates.
    });
  }
}

/** Local-only conflict log (visible in the Sync popup). */
export async function ensureSyncConflictLog(client) {
  await client.query(
    `CREATE TABLE IF NOT EXISTS offline_sync_conflicts (
       id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
       category text,
       entity text NOT NULL,
       entity_id text NOT NULL,
       winner text NOT NULL,
       winner_at timestamptz,
       loser_at timestamptz,
       detail jsonb,
       created_at timestamptz NOT NULL DEFAULT now()
     )`,
  );
}

export async function logSyncConflict(client, entry) {
  await ensureSyncConflictLog(client).catch(() => {});
  await client.query(
    `INSERT INTO offline_sync_conflicts
       (category, entity, entity_id, winner, winner_at, loser_at, detail)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [
      entry.category ?? null,
      entry.entity,
      String(entry.entityId),
      entry.winner,
      entry.winnerAt ?? null,
      entry.loserAt ?? null,
      entry.detail ? JSON.stringify(entry.detail) : null,
    ],
  ).catch(() => {});
}

export async function recentSyncConflicts(client, limit = 10) {
  await ensureSyncConflictLog(client).catch(() => {});
  const r = await client.query(
    `SELECT category, entity, entity_id, winner, winner_at, loser_at, created_at
       FROM offline_sync_conflicts ORDER BY created_at DESC LIMIT $1`,
    [limit],
  ).catch(() => ({ rows: [] }));
  return r.rows;
}

/** The outbox entity id the capture trigger derives for a
 *  master row: the single uuid pk itself, or md5(table|pk…)
 *  as a uuid for composite keys. Must match the trigger in
 *  offline_sync_master_capture() exactly, or one row would
 *  queue twice under two identities. */
export function masterEntityId(table, pk) {
  const cols = masterPk(table);
  if (cols.length === 1 && ["id", "user_id", "tenant_id"].includes(cols[0])) {
    return String(pk[cols[0]]);
  }
  const pkText = cols.map((c) => `|${pk[c] ?? ""}`).join("");
  const hex = createHash("md5").update(`${table}${pkText}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Upload-first (owner Dec 24, 2026): queue EVERY local master
 * row for the first attach to a fresh sync server — not only
 * rows edited since the triggers were installed. Masters that
 * arrived here by import were never trigger-queued, and a
 * fresh server has none of them. Payloads carry the full row
 * (device columns stripped, demo rows skipped), in the exact
 * shape the capture trigger + refresh produce.
 *
 * Presence first (owner Dec 27, 2026): re-sending rows the
 * server already holds was the old behaviour — the server
 * deduped them, but the owner watched the whole catalog count
 * as "waiting" again on every Upload All / Send Again, the
 * counting restarted from zero and the run took hours over
 * no-op upserts. When the worker passes opts.presence, each
 * table's rows are checked against the live server first
 * (POST /api/offline-sync/presence): a row the server holds
 * at the same or a newer updated_at is a PROVEN no-op under
 * the receiver's newer-wins rule, so it is never queued and
 * never sent — a pending outbox row for it is simply marked
 * synced, and the row counts as alreadyOnLive, never as
 * waiting. Only rows the server is missing, or holds older,
 * queue and travel. When the check is unavailable (an older
 * server, a network failure) presence answers null for that
 * table and every row queues exactly as before — the check
 * can only ever skip a proven no-op, never a needed send.
 */
export async function queueAllMasters(client, log = console.log, opts = {}) {
  const tenant = await client
    .query(
      `SELECT id FROM tenants WHERE slug IN ('cashcarry', 'offline-demo')
        ORDER BY slug LIMIT 1`,
    )
    .catch(() => ({ rows: [] }));
  const fallbackTenantId = tenant.rows[0]?.id ?? null;
  let queued = 0;
  let alreadyOnLive = 0;
  const presence = typeof opts.presence === "function" ? opts.presence : null;
  for (const table of MASTER_SYNC_TABLES) {
    const cols = masterPk(table);
    const res = await client
      .query(`SELECT * FROM ${table}`)
      .catch(() => ({ rows: [] }));
    // One presence verdict per table (the fetcher chunks and
    // may answer null = check unavailable for this table).
    let verdicts = null;
    if (presence && res.rows.length) {
      const entries = [];
      for (const row of res.rows) {
        if (isDemoMasterRow(table, row)) continue;
        const pk = {};
        for (const c of cols) pk[c] = row[c];
        entries.push({
          entityId: masterEntityId(table, pk),
          pk,
          updatedAt: row.updated_at ?? null,
        });
      }
      verdicts = await presence(table, entries).catch(() => null);
    }
    for (const row of res.rows) {
      if (isDemoMasterRow(table, row)) continue;
      const pk = {};
      for (const c of cols) pk[c] = row[c];
      const entityId = masterEntityId(table, pk);
      const verdict = verdicts?.get(entityId) ?? null;
      const localAt = Date.parse(row.updated_at ?? "");
      const serverAt = Date.parse(verdict?.updatedAt ?? "");
      if (
        verdict?.exists &&
        Number.isFinite(localAt) &&
        Number.isFinite(serverAt) &&
        serverAt >= localAt
      ) {
        // Already on live at this version or newer: sending
        // is a proven no-op, so the row never travels and
        // never counts as waiting. A pending outbox row for
        // it (a trigger caught an edit the server already
        // has) settles in place.
        alreadyOnLive++;
        await client.query(
          `UPDATE offline_outbox
              SET synced_at = now(), last_error = NULL
            WHERE entity = 'master' AND entity_id = $1
              AND synced_at IS NULL AND parked_at IS NULL`,
          [entityId],
        ).catch(() => {});
        continue;
      }
      const payload = {
        table,
        pk,
        deleted: false,
        changedAt: new Date().toISOString(),
        row: stripDeviceColumns(table, row),
      };
      await client.query(
        `INSERT INTO offline_outbox (tenant_id, branch_id, entity, entity_id, action, payload)
         VALUES ($1,$2,'master',$3,'upsert',$4)
         ON CONFLICT (entity, entity_id, action) DO UPDATE
            SET payload = EXCLUDED.payload, synced_at = NULL,
                parked_at = NULL, park_reason = NULL, attempts = 0,
                last_error = NULL`,
        [
          row.tenant_id ?? fallbackTenantId,
          row.branch_id ?? null,
          entityId,
          JSON.stringify(payload),
        ],
      );
      queued++;
    }
  }
  if (queued) log(`[sync] queued ${queued} master row(s) for upload`);
  if (alreadyOnLive) {
    log(`[sync] ${alreadyOnLive} master row(s) already on live — not sent again`);
  }
  return { queued, alreadyOnLive };
}

/**
 * Tombstone settle (owner Dec 27, 2026): a master row deleted
 * on this computer queues a delete for live. When the live
 * server no longer holds that row either (it never arrived,
 * or a live reset removed it), the delete has nothing to do —
 * with a presence verdict of "absent" the outbox row is
 * marked synced instead of travelling as a send that can only
 * ever answer duplicate. When the server still holds the row
 * the tombstone stays queued and the delete travels exactly
 * as before. Runs AFTER refreshMasterPayloads, so payloads
 * carry the current truth (deleted / row: null).
 */
export async function settleMasterTombstones(client, presence, log = console.log) {
  if (typeof presence !== "function") return 0;
  const pending = await client.query(
    `SELECT id, entity_id, payload FROM offline_outbox
      WHERE entity = 'master' AND synced_at IS NULL AND parked_at IS NULL
        AND (payload ->> 'deleted')::boolean IS TRUE`,
  ).catch(() => ({ rows: [] }));
  if (!pending.rows.length) return 0;
  const byTable = new Map();
  for (const item of pending.rows) {
    const table = item.payload?.table;
    if (!MASTER_SYNC_TABLES.includes(table)) continue;
    if (!byTable.has(table)) byTable.set(table, []);
    byTable.get(table).push(item);
  }
  let settled = 0;
  for (const [table, items] of byTable) {
    const verdicts = await presence(
      table,
      items.map((item) => ({
        entityId: String(item.entity_id),
        pk: item.payload?.pk ?? {},
        updatedAt: null,
      })),
    ).catch(() => null);
    if (!verdicts) continue;
    for (const item of items) {
      const verdict = verdicts.get(String(item.entity_id));
      if (verdict && !verdict.exists) {
        await client.query(
          `UPDATE offline_outbox
              SET synced_at = now(), last_error = NULL
            WHERE id = $1 AND synced_at IS NULL AND parked_at IS NULL`,
          [item.id],
        ).catch(() => {});
        settled++;
      }
    }
  }
  if (settled) {
    log(`[sync] ${settled} delete(s) already gone on live — settled without sending`);
  }
  return settled;
}

/**
 * Stale master sweep (owner Dec 27, 2026): a pending master
 * UPSERT whose local row no longer exists is stale queue, not
 * work. It appears when the local data was cleared underneath
 * the queue (a Data Reset deletes the rows; the reset is
 * per-side, so its deletes never queue — but the entries that
 * were ALREADY waiting for those rows stayed behind: the owner
 * reset his offline data and "Waiting" still showed 74,246).
 * Left alone, every run first wades through the dead entries —
 * refreshMasterPayloads rewrites them into delete tombstones
 * 1,000 at a time, and the push then tries to send deletes for
 * rows the reset deliberately kept per-side. The sweep settles
 * them locally, set-based, one UPDATE per table: the entry is
 * marked synced WITHOUT travelling, exactly like the presence
 * settle for rows already on live. Entries already carrying
 * deleted=true keep the normal tombstone flow (a real local
 * delete the owner made outside a reset still travels), and
 * entries whose row still exists are never touched.
 */
export async function pruneStaleMasterOutbox(client, log = console.log) {
  let settled = 0;
  for (const table of MASTER_SYNC_TABLES) {
    const cols = masterPk(table);
    const exists = cols
      .map((c) => `t.${c}::text = o.payload -> 'pk' ->> '${c}'`)
      .join(" AND ");
    const r = await client
      .query(
        `UPDATE offline_outbox o
            SET synced_at = now(), last_error = NULL
          WHERE o.entity = 'master'
            AND o.synced_at IS NULL AND o.parked_at IS NULL
            AND o.payload ->> 'table' = $1
            AND COALESCE((o.payload ->> 'deleted')::boolean, false) IS NOT TRUE
            AND NOT EXISTS (SELECT 1 FROM ${table} t WHERE ${exists})`,
        [table],
      )
      .catch(() => ({ rowCount: 0 }));
    settled += r.rowCount ?? 0;
  }
  if (settled) {
    log(`[sync] ${settled} stale master queue entr(ies) settled — their records are no longer on this computer (not sent)`);
  }
  return settled;
}

/** Demo-seed identities never travel to live. */
export function isDemoMasterRow(table, row) {
  if (!row) return false;
  if (table === "users" && String(row.email ?? "").endsWith("@offline.local")) return true;
  if (table === "products" && String(row.sku ?? "").endsWith("-OFFLINE-DEMO")) return true;
  return false;
}

/** Strip per-PC device columns before a row leaves this PC. */
export function stripDeviceColumns(table, row) {
  if (!row) return row;
  const cols = DEVICE_SETTING_COLUMNS[table] ?? [];
  if (!cols.length) return row;
  const out = { ...row };
  for (const c of cols) delete out[c];
  return out;
}

/**
 * Refresh pending master payloads from the current local rows.
 * A row that no longer exists becomes a tombstone carrying the
 * delete time, so the server can apply newer-wins on deletes
 * too. Demo-seed rows are dropped from the queue entirely.
 */
export async function refreshMasterPayloads(client, log = console.log) {
  const pending = await client.query(
    `SELECT id, entity_id, payload FROM offline_outbox
      WHERE entity = 'master' AND synced_at IS NULL AND parked_at IS NULL
      ORDER BY created_at LIMIT 1000`,
  ).catch(() => ({ rows: [] }));
  let refreshed = 0;
  for (const item of pending.rows) {
    const table = item.payload?.table;
    const pk = item.payload?.pk ?? {};
    if (!MASTER_SYNC_TABLES.includes(table)) continue;
    const cols = masterPk(table);
    const where = cols.map((c, i) => `${c}::text = $${i + 1}`).join(" AND ");
    const found = await client.query(
      `SELECT * FROM ${table} WHERE ${where} LIMIT 1`,
      cols.map((c) => String(pk[c] ?? "")),
    ).catch(() => ({ rows: [] }));
    const row = found.rows[0] ?? null;
    if (row && isDemoMasterRow(table, row)) {
      await client.query("DELETE FROM offline_outbox WHERE id = $1", [item.id])
        .catch(() => {});
      continue;
    }
    const payload = {
      table,
      pk,
      deleted: !row,
      changedAt: item.payload?.changedAt ?? new Date().toISOString(),
      row: row ? stripDeviceColumns(table, row) : null,
    };
    await client.query(
      "UPDATE offline_outbox SET payload = $2 WHERE id = $1",
      [item.id, JSON.stringify(payload)],
    ).catch(() => {});
    refreshed++;
  }
  if (refreshed) log(`[sync] refreshed ${refreshed} master change(s)`);
  return refreshed;
}
