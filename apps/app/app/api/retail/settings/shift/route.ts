import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import type { PoolClient } from "pg";
import {
  audit,
  badRequest,
  readJson,
  requireFeature,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import {
  currentShiftDate,
  parseShiftPatch,
  resolveShiftSettings,
  type ShiftSettings,
} from "@/lib/retail-shift-time";
import { SHIFT_SETTINGS_COLS } from "@/lib/retail-shift-settings-store";

// /api/retail/settings/shift — shift time (231, owner Dec 10, 2026:
// 07:00 AM to 03:00 AM). GET is open to any retail session so every
// screen's Today/Yesterday presets can use the same shift date the
// server buckets by; PATCH is owner settings only.

async function readResolved(
  client: PoolClient,
  tenantId: string,
): Promise<ShiftSettings> {
  const res = await client.query(
    `SELECT ${SHIFT_SETTINGS_COLS} FROM tenant_settings WHERE tenant_id = $1`,
    [tenantId],
  );
  return resolveShiftSettings(res.rows[0] ?? null);
}

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const settings = await withTenant(session.tenantId, (client) =>
    readResolved(client, session.tenantId),
  );
  return NextResponse.json({
    settings,
    current_shift_date: currentShiftDate(new Date(), settings),
  });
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
  const parsed = parseShiftPatch(body);
  if ("error" in parsed) return badRequest(parsed.error);
  if (Object.keys(parsed.patch).length === 0) {
    return badRequest("Provide at least one setting to update");
  }
  const settings = await withTenant(session.tenantId, async (client) => {
    const cur = await readResolved(client, session.tenantId);
    const values: ShiftSettings = {
      shift_start_time: parsed.patch.shift_start_time ?? cur.shift_start_time,
      shift_end_time: parsed.patch.shift_end_time ?? cur.shift_end_time,
    };
    if (values.shift_start_time === values.shift_end_time) {
      return null;
    }
    await client.query(
      `INSERT INTO tenant_settings
         (tenant_id, retail_shift_start_time, retail_shift_end_time)
       VALUES ($1, $2, $3)
       ON CONFLICT (tenant_id) DO UPDATE SET
         retail_shift_start_time = EXCLUDED.retail_shift_start_time,
         retail_shift_end_time = EXCLUDED.retail_shift_end_time,
         updated_at = now()`,
      [session.tenantId, values.shift_start_time, values.shift_end_time],
    );
    await audit(client, session, "retail.settings.shift.update", "tenant_settings", session.tenantId, { ...values });
    return readResolved(client, session.tenantId);
  });
  if (!settings) {
    return badRequest("Shift start time and shift end time cannot be the same");
  }
  return NextResponse.json({
    settings,
    current_shift_date: currentShiftDate(new Date(), settings),
  });
}
