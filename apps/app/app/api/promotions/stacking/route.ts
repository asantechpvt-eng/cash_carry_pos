import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";

// PUT /api/promotions/stacking — the tenant's campaign stacking
// rule. A money-shaping setting, so it carries the settings-write
// gate: owner only, PIN-verified session (same as /api/settings/*).
export async function PUT(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ["owner"], { pin: true });
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "promotions");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const stacking = body.stacking;
  if (stacking !== "highest" && stacking !== "combine") {
    return badRequest("stacking must be \"highest\" or \"combine\"");
  }
  await withTenant(session.tenantId, async (client) => {
    // The settings row may not exist yet (older tenants) — upsert.
    await client.query(
      `INSERT INTO tenant_settings (tenant_id, promotions_stacking)
       VALUES ($1, $2)
       ON CONFLICT (tenant_id) DO UPDATE SET promotions_stacking = EXCLUDED.promotions_stacking`,
      [session.tenantId, stacking],
    );
    await audit(client, session, "promotions.stacking.update", "tenant_settings", session.tenantId, {
      stacking,
    });
  });
  return NextResponse.json({ stacking });
}
