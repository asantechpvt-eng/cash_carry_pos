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
  parseRetailCounterPatch,
  resolveRetailCounterSettings,
  retailCounterPatchIsEmpty,
  type RetailCounterSettings,
  type RetailCounterSettingsRow,
} from "@/lib/retail-counter-settings";
import { COUNTER_SETTINGS_COLS } from "@/lib/retail-counter-settings-store";

// /api/retail/settings/counter — counter behaviour settings (187,
// Candela completion T4; 188, T5): the cashier price-edit right
// (Candela D5), the negative-stock mode (O5), auto invoice holding
// on New (O1), the default salesperson (I2) and item-wise
// salesperson / SP Code (D3/I3). Owner only, behind retail_catalog
// (the 035 gate runs first inside requireFeature). Fixed
// tenant_settings columns, upserted on tenant_id like the Wave 2
// route.

async function readResolved(client: PoolClient, tenantId: string): Promise<RetailCounterSettings> {
  const res = await client.query(`SELECT ${COUNTER_SETTINGS_COLS} FROM tenant_settings WHERE tenant_id = $1`, [tenantId]);
  return resolveRetailCounterSettings((res.rows[0] ?? null) as RetailCounterSettingsRow | null);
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
  const parsed = parseRetailCounterPatch(body);
  if ("error" in parsed) return badRequest(parsed.error);
  if (retailCounterPatchIsEmpty(parsed.patch)) {
    return badRequest("Provide at least one setting to update");
  }
  const patch = parsed.patch;
  const settings = await withTenant(session.tenantId, async (client) => {
    const current = await client.query(`SELECT ${COUNTER_SETTINGS_COLS} FROM tenant_settings WHERE tenant_id = $1`, [session.tenantId]);
    const cur = resolveRetailCounterSettings((current.rows[0] ?? null) as RetailCounterSettingsRow | null);
    const values: RetailCounterSettings = {
      retail_cashier_price_edit_enabled: patch.retail_cashier_price_edit_enabled ?? cur.retail_cashier_price_edit_enabled,
      retail_negative_stock_mode: patch.retail_negative_stock_mode ?? cur.retail_negative_stock_mode,
      retail_auto_hold_on_new_enabled: patch.retail_auto_hold_on_new_enabled ?? cur.retail_auto_hold_on_new_enabled,
      retail_default_salesperson_id:
        "retail_default_salesperson_id" in patch
          ? patch.retail_default_salesperson_id ?? null
          : cur.retail_default_salesperson_id,
      retail_item_wise_salesperson_enabled:
        patch.retail_item_wise_salesperson_enabled ?? cur.retail_item_wise_salesperson_enabled,
      retail_separate_line_per_scan:
        patch.retail_separate_line_per_scan ?? cur.retail_separate_line_per_scan,
      retail_cashier_backdate_enabled:
        patch.retail_cashier_backdate_enabled ?? cur.retail_cashier_backdate_enabled,
      retail_negative_stock_popup_enabled:
        patch.retail_negative_stock_popup_enabled ?? cur.retail_negative_stock_popup_enabled,
    };
    // A default salesperson must be one of this tenant's own
    // (RLS confines the lookup; a foreign or deleted id is a
    // clean 400, never a raw FK error).
    if (values.retail_default_salesperson_id !== null) {
      const sp = await client.query("SELECT id FROM retail_salespersons WHERE id = $1", [
        values.retail_default_salesperson_id,
      ]);
      if (sp.rowCount === 0) {
        return { error: "retail_default_salesperson_id is not a salesperson of this shop" };
      }
    }
    await client.query(
      `INSERT INTO tenant_settings
         (tenant_id, retail_cashier_price_edit_enabled, retail_negative_stock_mode,
          retail_auto_hold_on_new_enabled, retail_default_salesperson_id,
          retail_item_wise_salesperson_enabled, retail_separate_line_per_scan,
          retail_cashier_backdate_enabled, retail_negative_stock_popup_enabled)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (tenant_id) DO UPDATE SET
         retail_cashier_price_edit_enabled = EXCLUDED.retail_cashier_price_edit_enabled,
         retail_negative_stock_mode = EXCLUDED.retail_negative_stock_mode,
         retail_auto_hold_on_new_enabled = EXCLUDED.retail_auto_hold_on_new_enabled,
         retail_default_salesperson_id = EXCLUDED.retail_default_salesperson_id,
         retail_item_wise_salesperson_enabled = EXCLUDED.retail_item_wise_salesperson_enabled,
         retail_separate_line_per_scan = EXCLUDED.retail_separate_line_per_scan,
         retail_cashier_backdate_enabled = EXCLUDED.retail_cashier_backdate_enabled,
         retail_negative_stock_popup_enabled = EXCLUDED.retail_negative_stock_popup_enabled,
         updated_at = now()`,
      [session.tenantId, values.retail_cashier_price_edit_enabled, values.retail_negative_stock_mode,
       values.retail_auto_hold_on_new_enabled, values.retail_default_salesperson_id,
       values.retail_item_wise_salesperson_enabled, values.retail_separate_line_per_scan,
       values.retail_cashier_backdate_enabled, values.retail_negative_stock_popup_enabled],
    );
    await audit(client, session, "retail.settings.counter.update", "tenant_settings", session.tenantId, { ...values });
    return readResolved(client, session.tenantId);
  });
  if ("error" in settings) return badRequest(settings.error);
  return NextResponse.json({ settings });
}
