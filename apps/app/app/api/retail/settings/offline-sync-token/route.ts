import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { demoGuard } from "@/lib/demo-guard";

// Offline Sync connection status (owner Dec 16, 2026). Registration
// is token-free: the owner signs in once in the offline app's
// header Sync popup and the server issues the device credential
// directly to that app. This Settings card only shows the
// connected main computer and can disconnect it.

const NO_STORE = { "Cache-Control": "no-store" };

// Owner Dec 16: Sync connection is owner-only by default. The
// status read follows the "Sync connection popup" tick (owner
// always passes; a ticked role may see it). Disconnecting the
// main computer stays owner-only, tick or no tick.
async function gate(ownerOnly: boolean) {
  const session = await requireSession();
  if (!session) return { denied: unauthorized() };
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return { denied: featureDenied };
  const moduleDenied = await requireRetailModule(session, "settings");
  if (moduleDenied) return { denied: moduleDenied };
  const permDenied = await requirePermission(session, "sync_popup");
  if (permDenied) return { denied: permDenied };
  if (ownerOnly) {
    const roleDenied = await requireRole(session, ["owner"]);
    if (roleDenied) return { denied: roleDenied };
  }
  return { session };
}

export async function GET() {
  const demoBlockedRes = demoGuard();
  if (demoBlockedRes) return demoBlockedRes;
  const { session, denied } = await gate(false);
  if (denied) return denied;
  const row = await withTenant(session!.tenantId, async (client) => {
    const res = await client.query(
      `SELECT name, last_seen_at, created_at FROM offline_sync_devices
        WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [session!.tenantId],
    ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
    return res.rows[0] ?? null;
  });
  return NextResponse.json(
    {
      configured: Boolean(row),
      deviceName: row?.name ?? null,
      lastSeenAt: row?.last_seen_at ?? null,
      createdAt: row?.created_at ?? null,
    },
    { headers: NO_STORE },
  );
}

export async function DELETE() {
  const demoBlockedRes = demoGuard();
  if (demoBlockedRes) return demoBlockedRes;
  const { session, denied } = await gate(true);
  if (denied) return denied;
  await withTenant(session!.tenantId, async (client) => {
    await client.query("DELETE FROM offline_sync_devices WHERE tenant_id = $1", [
      session!.tenantId,
    ]);
    await audit(
      client,
      session!,
      "offline_sync_device_disconnected",
      "offline_sync_device",
      null,
      {},
    ).catch(() => {});
  });
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
