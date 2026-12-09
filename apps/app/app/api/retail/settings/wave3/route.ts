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
  parseRetailWave3Patch,
  resolveRetailWave3Settings,
  retailWave3PatchIsEmpty,
  type RetailWave3Settings,
  type RetailWave3SettingsRow,
} from "@/lib/retail-wave3-settings";
import { WAVE3_SETTINGS_COLS } from "@/lib/retail-wave3-settings-store";
import { FBR_NOT_ACTIVE_MESSAGE } from "@/lib/retail-fbr";

// /api/retail/settings/wave3 — Wave 3 retail settings (065):
// weighing-scale barcode parsing, GST on bills, and the provincial
// tax authority label. Owner only, behind retail_catalog (the 035
// gate runs first inside requireFeature). Fixed tenant_settings
// columns, upserted on tenant_id like the Wave 1/2 routes.
//
// The GET also carries the exact FBR activation status: the
// machinery is built but INACTIVE (lib/retail-fbr.ts) — no
// credentials are configured anywhere, so nothing can transmit.

async function readResolved(client: PoolClient, tenantId: string): Promise<RetailWave3Settings> {
  const res = await client.query(`SELECT ${WAVE3_SETTINGS_COLS} FROM tenant_settings WHERE tenant_id = $1`, [tenantId]);
  return resolveRetailWave3Settings((res.rows[0] ?? null) as RetailWave3SettingsRow | null);
}

function payload(settings: RetailWave3Settings) {
  return { settings, fbr_status: FBR_NOT_ACTIVE_MESSAGE, fbr_active: false };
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
  return NextResponse.json(payload(settings));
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
  const parsed = parseRetailWave3Patch(body);
  if ("error" in parsed) return badRequest(parsed.error);
  if (retailWave3PatchIsEmpty(parsed.patch)) {
    return badRequest("Provide at least one setting to update");
  }
  const patch = parsed.patch;
  const settings = await withTenant(session.tenantId, async (client) => {
    const current = await client.query(`SELECT ${WAVE3_SETTINGS_COLS} FROM tenant_settings WHERE tenant_id = $1`, [session.tenantId]);
    const cur = resolveRetailWave3Settings((current.rows[0] ?? null) as RetailWave3SettingsRow | null);
    const values: RetailWave3Settings = {
      retail_scale_barcode_enabled: patch.retail_scale_barcode_enabled ?? cur.retail_scale_barcode_enabled,
      retail_scale_barcode_prefix: patch.retail_scale_barcode_prefix ?? cur.retail_scale_barcode_prefix,
      retail_gst_on_bills_enabled: patch.retail_gst_on_bills_enabled ?? cur.retail_gst_on_bills_enabled,
      retail_tax_authority: patch.retail_tax_authority ?? cur.retail_tax_authority,
    };
    await client.query(
      `INSERT INTO tenant_settings
         (tenant_id, retail_scale_barcode_enabled, retail_scale_barcode_prefix,
          retail_gst_on_bills_enabled, retail_tax_authority)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (tenant_id) DO UPDATE SET
         retail_scale_barcode_enabled = EXCLUDED.retail_scale_barcode_enabled,
         retail_scale_barcode_prefix = EXCLUDED.retail_scale_barcode_prefix,
         retail_gst_on_bills_enabled = EXCLUDED.retail_gst_on_bills_enabled,
         retail_tax_authority = EXCLUDED.retail_tax_authority,
         updated_at = now()`,
      [session.tenantId, values.retail_scale_barcode_enabled, values.retail_scale_barcode_prefix,
       values.retail_gst_on_bills_enabled, values.retail_tax_authority],
    );
    await audit(client, session, "retail.settings.wave3.update", "tenant_settings", session.tenantId, { ...values });
    return readResolved(client, session.tenantId);
  });
  return NextResponse.json(payload(settings));
}
