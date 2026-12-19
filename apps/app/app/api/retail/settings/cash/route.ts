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
  sessionRole,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import {
  parseRetailCashPatch,
  resolveRetailCashSettings,
  retailCashPatchIsEmpty,
  type RetailCashSettings,
  type RetailCashSettingsRow,
} from "@/lib/retail-cash-settings";
import { CASH_SETTINGS_COLS } from "@/lib/retail-cash-settings-store";

// /api/retail/settings/cash — cash-truth settings (165, Phase 2):
// cash drawer kick on/off, idle-lock minutes, count variance
// approval threshold, default opening float. Owner only, behind
// retail_catalog (the 035 gate runs first inside requireFeature).
// Fixed tenant_settings columns, upserted on tenant_id like the
// Wave 2 settings route.

async function readResolved(client: PoolClient, tenantId: string): Promise<RetailCashSettings> {
  const res = await client.query(`SELECT ${CASH_SETTINGS_COLS} FROM tenant_settings WHERE tenant_id = $1`, [tenantId]);
  return resolveRetailCashSettings((res.rows[0] ?? null) as RetailCashSettingsRow | null);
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
  const parsed = parseRetailCashPatch(body);
  if ("error" in parsed) return badRequest(parsed.error);
  if (retailCashPatchIsEmpty(parsed.patch)) {
    return badRequest("Provide at least one setting to update");
  }
  // (234) The opening-float lock is the owner's switch alone: a
  // supervisor may save the other cash settings, but only the
  // owner can turn the last-close float on or off. (252) The
  // held-bill close block is the owner's switch alone too —
  // counter/supervisor can never allow a close over pending
  // held bills, by UI or direct API.
  if (
    parsed.patch.retail_opening_float_from_last_close !== undefined ||
    parsed.patch.retail_block_close_with_held_bills !== undefined
  ) {
    const role = await sessionRole(session);
    if (role !== "owner") {
      return NextResponse.json(
        {
          error:
            parsed.patch.retail_block_close_with_held_bills !== undefined
              ? "Only the owner can change the held bill close setting."
              : "Only the owner can change the opening float setting.",
        },
        { status: 403 },
      );
    }
  }
  const patch = parsed.patch;
  const settings = await withTenant(session.tenantId, async (client) => {
    const current = await client.query(`SELECT ${CASH_SETTINGS_COLS} FROM tenant_settings WHERE tenant_id = $1`, [session.tenantId]);
    const cur = resolveRetailCashSettings((current.rows[0] ?? null) as RetailCashSettingsRow | null);
    const values: RetailCashSettings = {
      retail_cash_drawer_enabled: patch.retail_cash_drawer_enabled ?? cur.retail_cash_drawer_enabled,
      retail_idle_lock_minutes: patch.retail_idle_lock_minutes ?? cur.retail_idle_lock_minutes,
      retail_count_variance_threshold_paisa:
        patch.retail_count_variance_threshold_paisa ?? cur.retail_count_variance_threshold_paisa,
      retail_default_float_paisa: patch.retail_default_float_paisa ?? cur.retail_default_float_paisa,
      retail_opening_float_from_last_close:
        patch.retail_opening_float_from_last_close ?? cur.retail_opening_float_from_last_close,
      retail_block_close_with_held_bills:
        patch.retail_block_close_with_held_bills ?? cur.retail_block_close_with_held_bills,
    };
    await client.query(
      `INSERT INTO tenant_settings
         (tenant_id, retail_cash_drawer_enabled, retail_idle_lock_minutes,
          retail_count_variance_threshold_paisa, retail_default_float_paisa,
          retail_opening_float_from_last_close,
          retail_block_close_with_held_bills)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (tenant_id) DO UPDATE SET
         retail_cash_drawer_enabled = EXCLUDED.retail_cash_drawer_enabled,
         retail_idle_lock_minutes = EXCLUDED.retail_idle_lock_minutes,
         retail_count_variance_threshold_paisa = EXCLUDED.retail_count_variance_threshold_paisa,
         retail_default_float_paisa = EXCLUDED.retail_default_float_paisa,
         retail_opening_float_from_last_close = EXCLUDED.retail_opening_float_from_last_close,
         retail_block_close_with_held_bills = EXCLUDED.retail_block_close_with_held_bills,
         updated_at = now()`,
      [
        session.tenantId,
        values.retail_cash_drawer_enabled,
        values.retail_idle_lock_minutes,
        values.retail_count_variance_threshold_paisa,
        values.retail_default_float_paisa,
        values.retail_opening_float_from_last_close,
        values.retail_block_close_with_held_bills,
      ],
    );
    await audit(client, session, "retail.settings.cash.update", "tenant_settings", session.tenantId, { ...values });
    return readResolved(client, session.tenantId);
  });
  return NextResponse.json({ settings });
}
