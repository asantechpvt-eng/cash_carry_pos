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
  parseRetailWave1Patch,
  resolveRetailWave1Settings,
  retailWave1PatchIsEmpty,
  type RetailWave1Settings,
  type RetailWave1SettingsRow,
} from "@/lib/retail-wave1-settings";

// /api/retail/settings/operations — Wave 1 retail settings
// (056/057/060, 089): tier pricing on/off, blind counts on/off, dead
// stock window, suggested-reorder lead days, and the low-stock alert
// level (089, Xona parity P3 — default 5 base units). Plus the
// negative-stock mode (Dec 8 2026, sell without stock — the
// Operations card's "Sell without stock" toggle writes allow/block
// onto the same column the Counter Behaviour card owns as a 3-way
// choice). Owner only, behind retail_catalog (035 gate first).
// Stored as fixed tenant_settings columns, upserted on tenant_id
// like the tax settings route.

const COLS =
  "retail_tier_pricing_enabled, retail_blind_counts_enabled, retail_dead_stock_days, retail_forecast_lead_days, retail_low_stock_threshold, retail_negative_stock_mode";

async function readResolved(client: PoolClient, tenantId: string): Promise<RetailWave1Settings> {
  const res = await client.query(`SELECT ${COLS} FROM tenant_settings WHERE tenant_id = $1`, [tenantId]);
  return resolveRetailWave1Settings((res.rows[0] ?? null) as RetailWave1SettingsRow | null);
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
  const parsed = parseRetailWave1Patch(body);
  if ("error" in parsed) return badRequest(parsed.error);
  if (retailWave1PatchIsEmpty(parsed.patch)) {
    return badRequest("Provide at least one setting to update");
  }
  const patch = parsed.patch;
  const settings = await withTenant(session.tenantId, async (client) => {
    const current = await client.query(`SELECT ${COLS} FROM tenant_settings WHERE tenant_id = $1`, [session.tenantId]);
    const cur = resolveRetailWave1Settings((current.rows[0] ?? null) as RetailWave1SettingsRow | null);
    const values: RetailWave1Settings = {
      retail_tier_pricing_enabled: patch.retail_tier_pricing_enabled ?? cur.retail_tier_pricing_enabled,
      retail_blind_counts_enabled: patch.retail_blind_counts_enabled ?? cur.retail_blind_counts_enabled,
      retail_dead_stock_days: patch.retail_dead_stock_days ?? cur.retail_dead_stock_days,
      retail_forecast_lead_days: patch.retail_forecast_lead_days ?? cur.retail_forecast_lead_days,
      retail_low_stock_threshold: patch.retail_low_stock_threshold ?? cur.retail_low_stock_threshold,
      retail_negative_stock_mode: patch.retail_negative_stock_mode ?? cur.retail_negative_stock_mode,
    };
    await client.query(
      `INSERT INTO tenant_settings
         (tenant_id, retail_tier_pricing_enabled, retail_blind_counts_enabled, retail_dead_stock_days, retail_forecast_lead_days, retail_low_stock_threshold, retail_negative_stock_mode)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (tenant_id) DO UPDATE SET
         retail_tier_pricing_enabled = EXCLUDED.retail_tier_pricing_enabled,
         retail_blind_counts_enabled = EXCLUDED.retail_blind_counts_enabled,
         retail_dead_stock_days = EXCLUDED.retail_dead_stock_days,
         retail_forecast_lead_days = EXCLUDED.retail_forecast_lead_days,
         retail_low_stock_threshold = EXCLUDED.retail_low_stock_threshold,
         retail_negative_stock_mode = EXCLUDED.retail_negative_stock_mode,
         updated_at = now()`,
      [session.tenantId, values.retail_tier_pricing_enabled, values.retail_blind_counts_enabled, values.retail_dead_stock_days, values.retail_forecast_lead_days, values.retail_low_stock_threshold, values.retail_negative_stock_mode],
    );
    await audit(client, session, "retail.settings.operations.update", "tenant_settings", session.tenantId, { ...values });
    return readResolved(client, session.tenantId);
  });
  return NextResponse.json({ settings });
}
