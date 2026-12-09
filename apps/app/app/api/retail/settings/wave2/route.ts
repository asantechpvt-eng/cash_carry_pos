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
  parseRetailWave2Patch,
  resolveRetailWave2Settings,
  retailWave2PatchIsEmpty,
  type RetailWave2Settings,
  type RetailWave2SettingsRow,
} from "@/lib/retail-wave2-settings";
import { WAVE2_SETTINGS_COLS } from "@/lib/retail-wave2-settings-store";

// /api/retail/settings/wave2 — Wave 2 retail settings (061–064):
// schemes on/off, blind close on/off, loyalty on/off + rates, and
// salesman recovery on/off. Owner only, behind retail_catalog (the
// 035 gate runs first inside requireFeature). Fixed tenant_settings
// columns, upserted on tenant_id like the Wave 1 operations route.

async function readResolved(client: PoolClient, tenantId: string): Promise<RetailWave2Settings> {
  const res = await client.query(`SELECT ${WAVE2_SETTINGS_COLS} FROM tenant_settings WHERE tenant_id = $1`, [tenantId]);
  return resolveRetailWave2Settings((res.rows[0] ?? null) as RetailWave2SettingsRow | null);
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
  const parsed = parseRetailWave2Patch(body);
  if ("error" in parsed) return badRequest(parsed.error);
  if (retailWave2PatchIsEmpty(parsed.patch)) {
    return badRequest("Provide at least one setting to update");
  }
  const patch = parsed.patch;
  const settings = await withTenant(session.tenantId, async (client) => {
    const current = await client.query(`SELECT ${WAVE2_SETTINGS_COLS} FROM tenant_settings WHERE tenant_id = $1`, [session.tenantId]);
    const cur = resolveRetailWave2Settings((current.rows[0] ?? null) as RetailWave2SettingsRow | null);
    const values: RetailWave2Settings = {
      retail_schemes_enabled: patch.retail_schemes_enabled ?? cur.retail_schemes_enabled,
      retail_blind_close_enabled: patch.retail_blind_close_enabled ?? cur.retail_blind_close_enabled,
      retail_loyalty_enabled: patch.retail_loyalty_enabled ?? cur.retail_loyalty_enabled,
      retail_loyalty_points_per_100rs: patch.retail_loyalty_points_per_100rs ?? cur.retail_loyalty_points_per_100rs,
      retail_loyalty_paisa_per_point: patch.retail_loyalty_paisa_per_point ?? cur.retail_loyalty_paisa_per_point,
      retail_salesman_recovery_enabled: patch.retail_salesman_recovery_enabled ?? cur.retail_salesman_recovery_enabled,
      retail_customer_security_on: patch.retail_customer_security_on ?? cur.retail_customer_security_on,
    };
    await client.query(
      `INSERT INTO tenant_settings
         (tenant_id, retail_schemes_enabled, retail_blind_close_enabled, retail_loyalty_enabled,
          retail_loyalty_points_per_100rs, retail_loyalty_paisa_per_point, retail_salesman_recovery_enabled,
          retail_customer_security_on)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (tenant_id) DO UPDATE SET
         retail_schemes_enabled = EXCLUDED.retail_schemes_enabled,
         retail_blind_close_enabled = EXCLUDED.retail_blind_close_enabled,
         retail_loyalty_enabled = EXCLUDED.retail_loyalty_enabled,
         retail_loyalty_points_per_100rs = EXCLUDED.retail_loyalty_points_per_100rs,
         retail_loyalty_paisa_per_point = EXCLUDED.retail_loyalty_paisa_per_point,
         retail_salesman_recovery_enabled = EXCLUDED.retail_salesman_recovery_enabled,
         retail_customer_security_on = EXCLUDED.retail_customer_security_on,
         updated_at = now()`,
      [session.tenantId, values.retail_schemes_enabled, values.retail_blind_close_enabled, values.retail_loyalty_enabled,
       values.retail_loyalty_points_per_100rs, values.retail_loyalty_paisa_per_point, values.retail_salesman_recovery_enabled,
       values.retail_customer_security_on],
    );
    await audit(client, session, "retail.settings.wave2.update", "tenant_settings", session.tenantId, { ...values });
    return readResolved(client, session.tenantId);
  });
  return NextResponse.json({ settings });
}
