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
import {
  SHIFT_SETTINGS_COLS,
  resolveAutoCloseEnabled,
} from "@/lib/retail-shift-settings-store";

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

/** (Owner Dec 31, 2026 — migrations 266 + 267) Auto Close flag:
 *  ON by default — no row / no value reads as ON, and only the
 *  owner's own explicit OFF reads as OFF (the one shared rule in
 *  resolveAutoCloseEnabled, so this route and the sweep can
 *  never disagree). */
async function readAutoClose(
  client: PoolClient,
  tenantId: string,
): Promise<boolean> {
  try {
    const res = await client.query(
      `SELECT retail_shift_auto_close_enabled FROM tenant_settings WHERE tenant_id = $1`,
      [tenantId],
    );
    return resolveAutoCloseEnabled(
      res.rows[0]?.retail_shift_auto_close_enabled,
    );
  } catch {
    return true;
  }
}

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const { settings, autoClose } = await withTenant(session.tenantId, async (client) => ({
    settings: await readResolved(client, session.tenantId),
    autoClose: await readAutoClose(client, session.tenantId),
  }));
  return NextResponse.json({
    settings: { ...settings, shift_auto_close_enabled: autoClose },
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
  // (Owner Dec 31, 2026) Shift Auto Close rides the same card:
  // a boolean the owner alone flips (this PATCH is already
  // settings_manage-gated). Absent = leave it as it is.
  const autoCloseRaw =
    body.shiftAutoCloseEnabled !== undefined
      ? body.shiftAutoCloseEnabled
      : body.shift_auto_close_enabled;
  if (autoCloseRaw !== undefined && typeof autoCloseRaw !== "boolean") {
    return badRequest("shiftAutoCloseEnabled must be true or false");
  }
  if (Object.keys(parsed.patch).length === 0 && autoCloseRaw === undefined) {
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
    const curAutoClose = await readAutoClose(client, session.tenantId);
    const autoClose = autoCloseRaw !== undefined ? autoCloseRaw : curAutoClose;
    await client.query(
      `INSERT INTO tenant_settings
         (tenant_id, retail_shift_start_time, retail_shift_end_time, retail_shift_auto_close_enabled)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id) DO UPDATE SET
         retail_shift_start_time = EXCLUDED.retail_shift_start_time,
         retail_shift_end_time = EXCLUDED.retail_shift_end_time,
         retail_shift_auto_close_enabled = EXCLUDED.retail_shift_auto_close_enabled,
         updated_at = now()`,
      [session.tenantId, values.shift_start_time, values.shift_end_time, autoClose],
    );
    await audit(client, session, "retail.settings.shift.update", "tenant_settings", session.tenantId, { ...values, shift_auto_close_enabled: autoClose });
    return { resolved: await readResolved(client, session.tenantId), autoClose };
  });
  if (!settings) {
    return badRequest("Shift start time and shift end time cannot be the same");
  }
  return NextResponse.json({
    settings: { ...settings.resolved, shift_auto_close_enabled: settings.autoClose },
    current_shift_date: currentShiftDate(new Date(), settings.resolved),
  });
}
