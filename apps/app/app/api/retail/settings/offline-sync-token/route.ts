import { createHash, randomBytes } from "node:crypto";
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

// Offline Sync device token (owner Dec 15, 2026). The owner
// generates the token here on the live site (owner account only),
// then pastes it once into the offline app on the main computer
// (Sync panel > Sync setup). Only the SHA-256 hash is stored on
// the server (offline_sync_devices); the token itself is shown
// once in this response and never stored or sent anywhere else.
// Generating a new token replaces the old one immediately.

const NO_STORE = { "Cache-Control": "no-store" };

async function gate() {
  const session = await requireSession();
  if (!session) return { denied: unauthorized() };
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return { denied: featureDenied };
  const moduleDenied = await requireRetailModule(session, "settings");
  if (moduleDenied) return { denied: moduleDenied };
  const permDenied = await requirePermission(session, "settings_manage");
  if (permDenied) return { denied: permDenied };
  const roleDenied = await requireRole(session, ["owner"]);
  if (roleDenied) return { denied: roleDenied };
  return { session };
}

export async function GET() {
  const { session, denied } = await gate();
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

export async function POST() {
  const { session, denied } = await gate();
  if (denied) return denied;
  const token = randomBytes(32).toString("base64url");
  const tokenSha256 = createHash("sha256").update(token).digest("hex");
  await withTenant(session!.tenantId, async (client) => {
    await client.query(
      `DELETE FROM offline_sync_devices WHERE tenant_id = $1`,
      [session!.tenantId],
    );
    await client.query(
      `INSERT INTO offline_sync_devices (tenant_id, name, token_sha256)
       VALUES ($1, 'Main Computer', $2)`,
      [session!.tenantId, tokenSha256],
    );
    await audit(client, session!, "offline_sync_token_generated", "offline_sync_device", null, {
      device: "Main Computer",
    }).catch(() => {});
  });
  return NextResponse.json(
    { ok: true, token, serverUrl: "https://cashcarry.asanaipos.com" },
    { headers: NO_STORE },
  );
}
