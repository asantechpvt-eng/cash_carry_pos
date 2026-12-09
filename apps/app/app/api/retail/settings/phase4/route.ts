import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import type { PoolClient } from "pg";
import {
  audit,
  badRequest,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import {
  parseRetailPhase4Patch,
  resolveRetailPhase4Settings,
  retailPhase4PatchIsEmpty,
  type RetailPhase4Settings,
  type RetailPhase4SettingsRow,
} from "@/lib/retail-phase4-settings";
import { PHASE4_SETTINGS_COLS } from "@/lib/retail-phase4-settings-store";

// /api/retail/settings/phase4 — Phase 4 master switches (168):
// per-branch pricing, department tills, roles system. Owner only,
// behind retail_catalog (035 gate first). Stored as fixed
// tenant_settings columns, upserted on tenant_id like the other
// settings routes. All three default OFF, so turning a switch on is
// the only way any Phase 4 behaviour changes.

async function readResolved(client: PoolClient, tenantId: string): Promise<RetailPhase4Settings> {
  const res = await client.query(`SELECT ${PHASE4_SETTINGS_COLS} FROM tenant_settings WHERE tenant_id = $1`, [tenantId]);
  return resolveRetailPhase4Settings((res.rows[0] ?? null) as RetailPhase4SettingsRow | null);
}

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "settings");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "settings_manage");
  if (permDenied) return permDenied;
  const settings = await withTenant(session.tenantId, (client) => readResolved(client, session.tenantId));
  return NextResponse.json({ settings });
}

export async function PATCH(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "settings");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "settings_manage");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseRetailPhase4Patch(body);
  if ("error" in parsed) return badRequest(parsed.error);
  if (retailPhase4PatchIsEmpty(parsed.patch)) {
    return badRequest("Provide at least one setting to update");
  }
  const patch = parsed.patch;
  const settings = await withTenant(session.tenantId, async (client) => {
    const current = await client.query(`SELECT ${PHASE4_SETTINGS_COLS} FROM tenant_settings WHERE tenant_id = $1`, [session.tenantId]);
    const cur = resolveRetailPhase4Settings((current.rows[0] ?? null) as RetailPhase4SettingsRow | null);
    const values: RetailPhase4Settings = {
      retail_branch_pricing_enabled: patch.retail_branch_pricing_enabled ?? cur.retail_branch_pricing_enabled,
      retail_department_tills_enabled: patch.retail_department_tills_enabled ?? cur.retail_department_tills_enabled,
      retail_roles_enabled: patch.retail_roles_enabled ?? cur.retail_roles_enabled,
    };
    await client.query(
      `INSERT INTO tenant_settings
         (tenant_id, retail_branch_pricing_enabled, retail_department_tills_enabled, retail_roles_enabled)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id) DO UPDATE SET
         retail_branch_pricing_enabled = EXCLUDED.retail_branch_pricing_enabled,
         retail_department_tills_enabled = EXCLUDED.retail_department_tills_enabled,
         retail_roles_enabled = EXCLUDED.retail_roles_enabled,
         updated_at = now()`,
      [session.tenantId, values.retail_branch_pricing_enabled, values.retail_department_tills_enabled, values.retail_roles_enabled],
    );
    await audit(client, session, "retail.settings.phase4.update", "tenant_settings", session.tenantId, { ...values });
    return readResolved(client, session.tenantId);
  });
  return NextResponse.json({ settings });
}
