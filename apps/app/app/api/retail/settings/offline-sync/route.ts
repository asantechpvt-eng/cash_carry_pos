import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { normalizeOfflineSyncSettings } from "@/lib/offline-sync-settings";

// Live header Sync popup (owner Dec 22, 2026): the same sync
// categories/directions/auto/interval as the offline main
// computer, settable from live too. Owner only — counters and
// other roles never see or change sync settings. The newer
// change wins: saving here stamps updated_at, the offline main
// adopts it on the next sync; a newer offline change arriving
// by sync replaces what this popup shows.
//
// Status shown here is what live knows: the connected offline
// main computer and when it last synced (device last seen).
// Waiting-work counts live in the offline outbox, so they are
// counted on the offline main computer's Sync popup.

const NO_STORE = { "Cache-Control": "no-store" };

async function gate() {
  const session = await requireSession();
  if (!session) return { denied: unauthorized() };
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return { denied: featureDenied };
  const roleDenied = await requireRole(session, ["owner"]);
  if (roleDenied) return { denied: roleDenied };
  return { session };
}

export async function GET() {
  const { session, denied } = await gate();
  if (denied) return denied;
  const data = await withTenant(session!.tenantId, async (client) => {
    const settings = await client.query(
      `SELECT settings, updated_at FROM offline_sync_settings
        WHERE tenant_id = $1 LIMIT 1`,
      [session!.tenantId],
    ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
    const device = await client.query(
      `SELECT name, last_seen_at, created_at FROM offline_sync_devices
        WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [session!.tenantId],
    ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
    const conflicts = await client.query(
      `SELECT entity, entity_id, winner_device, winner_at, loser_at, created_at
         FROM sync_conflicts WHERE tenant_id = $1
        ORDER BY created_at DESC LIMIT 5`,
      [session!.tenantId],
    ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
    return {
      settings: settings.rows[0] ?? null,
      device: device.rows[0] ?? null,
      conflicts: conflicts.rows,
    };
  });
  return NextResponse.json(
    {
      settings: normalizeOfflineSyncSettings(data.settings?.settings ?? {}),
      settingsUpdatedAt: data.settings?.updated_at ?? null,
      configured: Boolean(data.device),
      deviceName: data.device?.name ?? null,
      lastSyncAt: data.device?.last_seen_at ?? null,
      conflicts: data.conflicts.map((c) => ({
        entity: c.entity,
        entityId: c.entity_id,
        winner: c.winner_device === "live" ? "live" : "offline",
        winnerAt: c.winner_at,
        loserAt: c.loser_at,
        createdAt: c.created_at,
      })),
    },
    { headers: NO_STORE },
  );
}

export async function PUT(req: Request) {
  const { session, denied } = await gate();
  if (denied) return denied;
  const body = (await req.json().catch(() => null)) as
    | Record<string, unknown>
    | null;
  if (!body) {
    return NextResponse.json(
      { ok: false, error: "bad-json" },
      { status: 400, headers: NO_STORE },
    );
  }
  const settings = normalizeOfflineSyncSettings(body.settings ?? body);
  const saved = await withTenant(session!.tenantId, async (client) => {
    const res = await client.query(
      `INSERT INTO offline_sync_settings (tenant_id, settings, updated_by, updated_at)
       VALUES ($1,$2,$3,now())
       ON CONFLICT (tenant_id) DO UPDATE
          SET settings = EXCLUDED.settings,
              updated_by = EXCLUDED.updated_by,
              updated_at = now()
       RETURNING updated_at`,
      [session!.tenantId, JSON.stringify(settings), session!.userId],
    );
    await audit(
      client,
      session!,
      "offline_sync_settings_updated",
      "offline_sync_settings",
      null,
      { settings },
    ).catch(() => {});
    return res.rows[0];
  });
  return NextResponse.json(
    { ok: true, settings, settingsUpdatedAt: saved?.updated_at ?? null },
    { headers: NO_STORE },
  );
}
