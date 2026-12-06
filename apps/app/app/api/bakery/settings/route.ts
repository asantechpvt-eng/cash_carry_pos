import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  readJson,
  requireBakeryTenant,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
  type SessionClaims,
} from "@/lib/api";
import {
  fetchBakeryCustomFields,
  parseBakeryCustomFieldsPayload,
  saveBakeryCustomFields,
} from "@/lib/bakery-custom-fields";
import {
  bakeryP1SettingsPatchIsEmpty,
  parseBakeryP1SettingsPatch,
  resolveBakeryP1Settings,
  type BakeryP1Settings,
} from "@/lib/bakery-p1-settings";
import { fetchP1Settings } from "@/lib/bakery-p1-store";
import {
  parseBakeryDemandSettingsPatch,
  resolveBakeryDemandSettings,
  type BakeryDemandSettings,
} from "@/lib/bakery-demands";
import { fetchDemandSettings } from "@/lib/bakery-demand-store";
import { requireRetailModule } from "@/lib/retail-roles";
import { pgErrorResponse } from "@/lib/pg-errors";

// /api/bakery/settings — ONE route, three payloads (overnight merge,
// Nov 2026 — the karkhana-simplify and Bakery P1 branches each
// created this route; the merge combines them; 169 adds demand
// settings):
//   * Karkhana custom-field definitions (163): GET { fields },
//     PATCH { fields: {...} }.
//   * Bakery P1 settings (164): GET { settings },
//     PATCH { bakery_* }.
//   * Demand settings (169): GET { demandSettings },
//     PATCH { approvalMode / autoApproveLimitRupees /
//             shortfallRedemand / sectionStockVisibleToKarigar }.
// GET returns ALL THREE { fields, settings, demandSettings }; each
// settings section reads its own key. PATCH dispatches on the body:
// a `fields` key takes the custom-fields path, a demand key takes
// the demand path, anything else takes the P1 path.
// Gates are per-operation, exactly as each branch had them:
//   * custom fields — bakery tenant + bakery_karkhana feature,
//     module gate via requireRetailModule (roles OFF today = full access);
//   * P1 settings — owner only (changing a setting changes what
//     the whole bakery sees), behind requireBakeryTenant;
//   * demand settings — owner only, same reason.
// GET uses the looser (feature) gate and returns all read-only
// payloads; the page itself is signed-in + PIN-verified, and the
// P1 / demand values are non-sensitive feature toggles/defaults.
export const BAKERY_P1_SETTINGS_COLS =
  "bakery_bake_plan_enabled, bakery_bake_plan_lookback_days, bakery_cake_matrix_enabled, bakery_cake_pricing_basis, bakery_daily_cake_limit, bakery_delivery_enabled, bakery_labour_rate_paisa_per_hour, bakery_overhead_percent, bakery_leftover_enabled";

async function gateFields(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "settings");
}

async function gateP1(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  return requireRole(session, ["owner"]);
}

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gateFields(session);
  if (denied) return denied;
  const [fields, settings, demandSettings] = await Promise.all([
    withTenant(session.tenantId, (client) =>
      fetchBakeryCustomFields(client, session.tenantId),
    ),
    withTenant(session.tenantId, (client) =>
      fetchP1Settings(client, session.tenantId),
    ),
    withTenant(session.tenantId, (client) =>
      fetchDemandSettings(client, session.tenantId),
    ),
  ]);
  return NextResponse.json({ fields, settings, demandSettings });
}

export async function PATCH(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");

  // Karkhana custom fields: body carries a `fields` key.
  if (Object.prototype.hasOwnProperty.call(body, "fields")) {
    const denied = await gateFields(session);
    if (denied) return denied;
    const parsed = parseBakeryCustomFieldsPayload(body);
    if ("error" in parsed) return badRequest(parsed.error);
    await withTenant(session.tenantId, async (client) => {
      await saveBakeryCustomFields(client, session.tenantId, parsed.fields);
      await audit(client, session, "bakery.settings.update", "tenant_settings", session.tenantId, {
        types: Object.keys(parsed.fields),
      });
    });
    return NextResponse.json({ fields: parsed.fields });
  }

  // Demand settings (169): body carries a demand key.
  const DEMAND_KEYS = [
    "approvalMode",
    "autoApproveLimitRupees",
    "shortfallRedemand",
    "sectionStockVisibleToKarigar",
  ];
  if (DEMAND_KEYS.some((key) => Object.prototype.hasOwnProperty.call(body, key))) {
    const denied = await gateP1(session);
    if (denied) return denied;
    const parsed = parseBakeryDemandSettingsPatch(body);
    if (parsed.error) return badRequest(parsed.error);
    const patch = parsed.patch;
    if (Object.keys(patch).length === 0) {
      return badRequest("Provide at least one setting to update");
    }
    try {
      const demandSettings = await withTenant(session.tenantId, async (client) => {
        const cur = await fetchDemandSettings(client, session.tenantId);
        const values: BakeryDemandSettings = {
          approvalMode: patch.approvalMode ?? cur.approvalMode,
          autoApproveLimitPaisa:
            patch.autoApproveLimitPaisa !== undefined
              ? patch.autoApproveLimitPaisa
              : cur.autoApproveLimitPaisa,
          shortfallRedemand: patch.shortfallRedemand ?? cur.shortfallRedemand,
          sectionStockVisibleToKarigar:
            patch.sectionStockVisibleToKarigar ?? cur.sectionStockVisibleToKarigar,
        };
        await client.query(
          `INSERT INTO tenant_settings
             (tenant_id, bakery_demand_approval_mode,
              bakery_demand_auto_approve_limit_paisa,
              bakery_demand_shortfall_redemand,
              bakery_section_stock_visible_to_karigar)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (tenant_id) DO UPDATE SET
             bakery_demand_approval_mode = EXCLUDED.bakery_demand_approval_mode,
             bakery_demand_auto_approve_limit_paisa = EXCLUDED.bakery_demand_auto_approve_limit_paisa,
             bakery_demand_shortfall_redemand = EXCLUDED.bakery_demand_shortfall_redemand,
             bakery_section_stock_visible_to_karigar = EXCLUDED.bakery_section_stock_visible_to_karigar,
             updated_at = now()`,
          [
            session.tenantId,
            values.approvalMode,
            values.autoApproveLimitPaisa,
            values.shortfallRedemand,
            values.sectionStockVisibleToKarigar,
          ],
        );
        await audit(client, session, "bakery.settings.demand.update", "tenant_settings", session.tenantId, { ...values });
        return resolveBakeryDemandSettings({
          bakery_demand_approval_mode: values.approvalMode,
          bakery_demand_auto_approve_limit_paisa: values.autoApproveLimitPaisa,
          bakery_demand_shortfall_redemand: values.shortfallRedemand,
          bakery_section_stock_visible_to_karigar: values.sectionStockVisibleToKarigar,
        });
      });
      return NextResponse.json({ demandSettings });
    } catch (err) {
      const mapped = pgErrorResponse(err);
      if (mapped) return mapped;
      throw err;
    }
  }

  // Bakery P1 settings: body carries bakery_* keys.
  const denied = await gateP1(session);
  if (denied) return denied;
  const parsed = parseBakeryP1SettingsPatch(body);
  if ("error" in parsed) return badRequest(parsed.error);
  if (bakeryP1SettingsPatchIsEmpty(parsed.patch)) {
    return badRequest("Provide at least one setting to update");
  }
  const patch = parsed.patch;
  try {
    const settings = await withTenant(session.tenantId, async (client) => {
      const cur = await fetchP1Settings(client, session.tenantId);
      const values: BakeryP1Settings = {
        bakery_bake_plan_enabled:
          patch.bakery_bake_plan_enabled ?? cur.bakery_bake_plan_enabled,
        bakery_bake_plan_lookback_days:
          patch.bakery_bake_plan_lookback_days ?? cur.bakery_bake_plan_lookback_days,
        bakery_cake_matrix_enabled:
          patch.bakery_cake_matrix_enabled ?? cur.bakery_cake_matrix_enabled,
        bakery_cake_pricing_basis:
          patch.bakery_cake_pricing_basis ?? cur.bakery_cake_pricing_basis,
        bakery_daily_cake_limit:
          patch.bakery_daily_cake_limit ?? cur.bakery_daily_cake_limit,
        bakery_delivery_enabled:
          patch.bakery_delivery_enabled ?? cur.bakery_delivery_enabled,
        bakery_labour_rate_paisa_per_hour:
          patch.bakery_labour_rate_paisa_per_hour ??
          cur.bakery_labour_rate_paisa_per_hour,
        bakery_overhead_percent:
          patch.bakery_overhead_percent ?? cur.bakery_overhead_percent,
        bakery_leftover_enabled:
          patch.bakery_leftover_enabled ?? cur.bakery_leftover_enabled,
      };
      await client.query(
        `INSERT INTO tenant_settings
           (tenant_id, ${BAKERY_P1_SETTINGS_COLS})
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (tenant_id) DO UPDATE SET
           bakery_bake_plan_enabled = EXCLUDED.bakery_bake_plan_enabled,
           bakery_bake_plan_lookback_days = EXCLUDED.bakery_bake_plan_lookback_days,
           bakery_cake_matrix_enabled = EXCLUDED.bakery_cake_matrix_enabled,
           bakery_cake_pricing_basis = EXCLUDED.bakery_cake_pricing_basis,
           bakery_daily_cake_limit = EXCLUDED.bakery_daily_cake_limit,
           bakery_delivery_enabled = EXCLUDED.bakery_delivery_enabled,
           bakery_labour_rate_paisa_per_hour = EXCLUDED.bakery_labour_rate_paisa_per_hour,
           bakery_overhead_percent = EXCLUDED.bakery_overhead_percent,
           bakery_leftover_enabled = EXCLUDED.bakery_leftover_enabled,
           updated_at = now()`,
        [
          session.tenantId,
          values.bakery_bake_plan_enabled,
          values.bakery_bake_plan_lookback_days,
          values.bakery_cake_matrix_enabled,
          values.bakery_cake_pricing_basis,
          values.bakery_daily_cake_limit,
          values.bakery_delivery_enabled,
          values.bakery_labour_rate_paisa_per_hour,
          values.bakery_overhead_percent,
          values.bakery_leftover_enabled,
        ],
      );
      await audit(client, session, "bakery.settings.p1.update", "tenant_settings", session.tenantId, { ...values });
      return resolveBakeryP1Settings(values);
    });
    return NextResponse.json({ settings });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
