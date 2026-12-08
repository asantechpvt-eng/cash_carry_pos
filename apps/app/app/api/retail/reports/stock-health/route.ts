import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { fetchStockHealth } from "@/lib/retail-stock-health-store";
import {
  parseDeadDaysParam,
  parsePageParams,
} from "@/lib/retail-stock-health";
import { resolveRetailWave1Settings } from "@/lib/retail-wave1-settings";

// GET /api/retail/reports/stock-health — dead stock, slow/fast
// movers, stock ageing and the rule-based suggested reorder
// (060, Wave 1 c6/c7). Owner + supervisor only, gated on
// retail_counter (the reports family gate, as in reports/sales).
//
// (Owner Dec 8, dead-stock report) The dead-stock list is a
// working list: ?dead_days= picks the idle threshold (1..3650,
// default the tenant setting), ?category= narrows to one
// category ("" = all, "__none__" = no category), ?q= searches
// name/SKU, and ?page=&page_size= pages the dead list (100/page
// default) so a 46k-product catalog stays usable. The totals
// (dead_stock_total, dead_stock_value_paisa) and the chip-bar
// counts (category_counts) always describe the filtered dead
// set, not just the page. Movers, ageing and reorder ignore the
// filters — they describe the whole catalog.
const ROLES = ["owner", "supervisor"] as const;

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "reports");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...ROLES]);
  if (denied) return denied;
  const url = new URL(req.url);
  const report = await withTenant(session.tenantId, async (client) => {
    const settingsRes = await client.query(
      `SELECT retail_tier_pricing_enabled, retail_blind_counts_enabled,
              retail_dead_stock_days, retail_forecast_lead_days
         FROM tenant_settings LIMIT 1`,
    );
    const settings = resolveRetailWave1Settings(settingsRes.rows[0] ?? null);
    const deadDays = parseDeadDaysParam(
      url.searchParams.get("dead_days"),
      settings.retail_dead_stock_days,
    );
    const { page, pageSize } = parsePageParams(
      url.searchParams.get("page"),
      url.searchParams.get("page_size"),
    );
    return fetchStockHealth(client, settings, undefined, {
      deadDays,
      category: url.searchParams.get("category") ?? "",
      q: url.searchParams.get("q") ?? "",
      page: url.searchParams.get("page") === null ? undefined : page,
      pageSize,
    });
  });
  return NextResponse.json({ report });
}
