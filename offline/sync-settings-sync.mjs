// Sync settings reconcile (owner Dec 22, 2026): the header
// Sync popup exists on live AND on the offline main computer,
// showing the same categories/directions/auto/interval.
// Whichever side the owner changed last wins:
//   * offline popup writes sync-settings.json (updatedAt now)
//   * live popup writes offline_sync_settings (updated_at now)
//   * the row travels down by pull and up by master capture
// This reconcile runs before push and after pull: if the file
// is newer, the local row adopts it (and the capture trigger
// queues it for live); if the row is newer, the file adopts it
// so the desktop schedule and the worker gates follow live.
// A change overwritten by a newer one is conflict-logged.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadSyncSettings, normalizeSyncSettings } from "./sync-categories.mjs";
import { logSyncConflict } from "./master-queue.mjs";

export function settingsPayload(settings) {
  const s = normalizeSyncSettings(settings);
  return {
    syncEnabled: s.syncEnabled,
    autoSync: s.autoSync,
    intervalMinutes: s.intervalMinutes,
    categories: s.categories,
    syncRequest: s.syncRequest ?? null,
  };
}

export function sameSettings(a, b) {
  return JSON.stringify(settingsPayload(a)) === JSON.stringify(settingsPayload(b));
}

/** Pure decision: which side's settings win. */
export function decideSettingsWinner(fileSettings, rowSettings, rowUpdatedAt) {
  const fileAt = Date.parse(fileSettings?.updatedAt ?? "");
  const rowAt = Date.parse(rowUpdatedAt ?? "");
  if (!rowSettings) return fileSettings?.updatedAt ? "file" : "none";
  if (!Number.isFinite(fileAt)) return "row";
  if (!Number.isFinite(rowAt)) return "file";
  if (fileAt > rowAt) return "file";
  if (rowAt > fileAt) return "row";
  return "none";
}

export async function reconcileSyncSettings(client, dataDir, log = console.log) {
  const fileSettings = loadSyncSettings(dataDir);
  const tenant = await client.query(
    `SELECT id FROM tenants WHERE slug IN ('cashcarry', 'offline-demo')
      ORDER BY slug LIMIT 1`,
  ).catch(() => ({ rows: [] }));
  const tenantId = tenant.rows[0]?.id;
  if (!tenantId) return fileSettings;
  const rowRes = await client.query(
    `SELECT settings, updated_at FROM offline_sync_settings
      WHERE tenant_id = $1 LIMIT 1`,
    [tenantId],
  ).catch(() => ({ rows: [] }));
  const row = rowRes.rows[0] ?? null;
  const rowSettings = row ? normalizeSyncSettings(row.settings ?? {}) : null;
  const winner = decideSettingsWinner(
    fileSettings,
    rowSettings,
    row?.updated_at ? new Date(row.updated_at).toISOString() : null,
  );

  if (winner === "file") {
    if (rowSettings && !sameSettings(fileSettings, rowSettings)) {
      await logSyncConflict(client, {
        category: "settings",
        entity: "offline_sync_settings",
        entityId: tenantId,
        winner: "offline",
        winnerAt: fileSettings.updatedAt,
        loserAt: row?.updated_at ? new Date(row.updated_at).toISOString() : null,
        detail: { direction: "settings", note: "offline Sync settings are newer" },
      }).catch(() => {});
    }
    // Writing the row fires the master capture trigger, so the
    // newer offline settings push to live in this same sync.
    await client.query(
      `INSERT INTO offline_sync_settings (tenant_id, settings, updated_at)
       VALUES ($1,$2,$3::timestamptz)
       ON CONFLICT (tenant_id) DO UPDATE
          SET settings = EXCLUDED.settings, updated_at = EXCLUDED.updated_at`,
      [tenantId, JSON.stringify(settingsPayload(fileSettings)), fileSettings.updatedAt],
    ).catch((e) => log(`[sync] settings row: ${e.message}`));
    return fileSettings;
  }

  if (winner === "row") {
    const adopted = {
      ...settingsPayload(rowSettings),
      updatedAt: new Date(row.updated_at).toISOString(),
    };
    if (!sameSettings(fileSettings, adopted)) {
      await logSyncConflict(client, {
        category: "settings",
        entity: "offline_sync_settings",
        entityId: tenantId,
        winner: "live",
        winnerAt: adopted.updatedAt,
        loserAt: fileSettings.updatedAt,
        detail: { direction: "settings", note: "live Sync settings are newer" },
      }).catch(() => {});
      log("[sync] adopted newer Sync settings from live");
    }
    try {
      writeFileSync(
        join(dataDir, "sync-settings.json"),
        JSON.stringify(adopted, null, 2),
      );
    } catch (e) {
      log(`[sync] settings file: ${e.message}`);
    }
    return normalizeSyncSettings(adopted);
  }

  return fileSettings;
}
