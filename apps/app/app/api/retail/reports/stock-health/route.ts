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
import { resolveRetailWave1Settings } from "@/lib/retail-wave1-settings";

// GET /api/retail/reports/stock-health — dead stock, slow/fast
// movers, stock ageing and the rule-based suggested reorder
// (060, Wave 1 c6/c7). Owner + supervisor only, gated on
// retail_counter (the reports family gate, as in reports/sales).
const ROLES = ["owner", "supervisor"] as const;

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "reports");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...ROLES]);
  if (denied) return denied;
  const report = await withTenant(session.tenantId, async (client) => {
    const settingsRes = await client.query(
      `SELECT retail_tier_pricing_enabled, retail_blind_counts_enabled,
              retail_dead_stock_days, retail_forecast_lead_days
         FROM tenant_settings LIMIT 1`,
    );
    const settings = resolveRetailWave1Settings(settingsRes.rows[0] ?? null);
    return fetchStockHealth(client, settings);
  });
  return NextResponse.json({ report });
}
