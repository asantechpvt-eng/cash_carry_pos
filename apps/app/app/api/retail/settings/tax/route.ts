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
  parseRetailTaxPatch,
  resolveRetailTaxSettings,
  retailTaxPatchIsEmpty,
  type RetailTaxSettings,
  type RetailTaxSettingsRow,
} from "@/lib/retail-tax-settings";

// /api/retail/settings/tax — retail Tax & FBR readiness settings
// (Retail POS C3, migration 040).
//
// Storage: tenant_settings is a FIXED-COLUMN table (003), not a
// key/value store, so 040 added real columns — retail_tax_inclusive,
// retail_gst_rate (NULL = fall back to the default tax profile rate),
// fbr_enabled, fbr_pos_id, fbr_invoice_prefix. Reads/writes go
// through those columns with the codebase's settings conventions:
// an absent PATCH key keeps the stored value, and the row is upserted
// on tenant_id (the receipt-logo / promotions-stacking pattern).
//
// Owner only, behind requireFeature("retail_catalog") (which runs
// the 035 business-type gate first, so a restaurant tenant is a 403).
//
// READINESS ONLY: this route stores configuration. It never calls an
// FBR endpoint, holds no credential, and enabling fbr_enabled does
// not transmit anything — the settings screen states the status
// plainly, including the missing-POS-ID warning.

const COLS =
  "retail_tax_inclusive, retail_gst_rate, fbr_enabled, fbr_pos_id, fbr_invoice_prefix";

/** The stored row + the default tax profile rate, resolved into the
 *  effective settings the API returns. */
async function readResolved(
  client: PoolClient,
  tenantId: string,
): Promise<RetailTaxSettings> {
  const settingsRes = await client.query(
    `SELECT ${COLS} FROM tenant_settings WHERE tenant_id = $1`,
    [tenantId],
  );
  const profileRes = await client.query(
    "SELECT rate_percent FROM tax_profiles WHERE is_default = true AND is_active = true LIMIT 1",
  );
  const row = (settingsRes.rows[0] ?? null) as RetailTaxSettingsRow | null;
  const profile = profileRes.rows[0] as { rate_percent?: string } | undefined;
  return resolveRetailTaxSettings(row, profile?.rate_percent ?? null);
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
  const settings = await withTenant(session.tenantId, (client) =>
    readResolved(client, session.tenantId),
  );
  return NextResponse.json({ settings });
}

// PATCH /api/retail/settings/tax — partial update; body keys may be
// the snake_case column names or their camelCase spellings
// (retailTaxInclusive, retailGstRate, fbrEnabled, fbrPosId,
// fbrInvoicePrefix). A nullable field sent as null (or an empty
// string) clears it. Saving fbr_enabled = true with no POS ID is
// allowed — this is readiness configuration, and the screen warns
// "FBR POS ID is required before activation can complete." until one
// is saved; nothing is activated or transmitted by saving.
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
  const parsed = parseRetailTaxPatch(body);
  if ("error" in parsed) return badRequest(parsed.error);
  if (retailTaxPatchIsEmpty(parsed.patch)) {
    return badRequest("Provide at least one setting to update");
  }
  const patch = parsed.patch;

  const settings = await withTenant(session.tenantId, async (client) => {
    const current = await client.query(
      `SELECT ${COLS} FROM tenant_settings WHERE tenant_id = $1`,
      [session.tenantId],
    );
    const cur = (current.rows[0] ?? null) as RetailTaxSettingsRow | null;
    // Resolve the new STORED values: a patched key wins (null clears),
    // an absent key keeps the stored value. The GST rate stores only
    // an explicit retail rate — an unset rate stays NULL so the
    // default tax profile fallback keeps flowing through.
    const storedGstRate =
      "retail_gst_rate" in patch
        ? patch.retail_gst_rate
        : cur?.retail_gst_rate === null || cur?.retail_gst_rate === undefined
          ? null
          : Number(cur.retail_gst_rate);
    const values = {
      retail_tax_inclusive:
        patch.retail_tax_inclusive ?? cur?.retail_tax_inclusive ?? false,
      retail_gst_rate: storedGstRate,
      fbr_enabled: patch.fbr_enabled ?? cur?.fbr_enabled ?? false,
      fbr_pos_id:
        "fbr_pos_id" in patch ? patch.fbr_pos_id : (cur?.fbr_pos_id ?? null),
      fbr_invoice_prefix:
        "fbr_invoice_prefix" in patch
          ? patch.fbr_invoice_prefix
          : (cur?.fbr_invoice_prefix ?? null),
    };
    await client.query(
      `INSERT INTO tenant_settings
         (tenant_id, retail_tax_inclusive, retail_gst_rate, fbr_enabled, fbr_pos_id, fbr_invoice_prefix)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (tenant_id) DO UPDATE SET
         retail_tax_inclusive = EXCLUDED.retail_tax_inclusive,
         retail_gst_rate = EXCLUDED.retail_gst_rate,
         fbr_enabled = EXCLUDED.fbr_enabled,
         fbr_pos_id = EXCLUDED.fbr_pos_id,
         fbr_invoice_prefix = EXCLUDED.fbr_invoice_prefix,
         updated_at = now()`,
      [
        session.tenantId,
        values.retail_tax_inclusive,
        values.retail_gst_rate,
        values.fbr_enabled,
        values.fbr_pos_id,
        values.fbr_invoice_prefix,
      ],
    );
    await audit(client, session, "retail.settings.tax.update", "tenant_settings", session.tenantId, {
      retail_tax_inclusive: values.retail_tax_inclusive,
      retail_gst_rate: values.retail_gst_rate,
      fbr_enabled: values.fbr_enabled,
      fbr_pos_id: values.fbr_pos_id,
      fbr_invoice_prefix: values.fbr_invoice_prefix,
    });
    return readResolved(client, session.tenantId);
  });
  return NextResponse.json({ settings });
}
