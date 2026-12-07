import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  optInt,
  readJson,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { requirePayrollRole } from "@/lib/payroll-gate";
import {
  getPayrollSettings,
  type PayrollSettings,
} from "@/lib/payroll";

// /api/payroll/settings — the tenant's payroll rules (191): the
// advanced-payroll master gate, duty defaults, duty start + late
// grace, weekly off, overtime multiplier, refreshment default and
// the advance recovery cap. The payroll gate + PIN session
// (lib/payroll-gate, like employees/sheets). Fixed tenant_settings
// columns, upserted on tenant_id (the 187 pattern). Every save is
// audit-logged with before/after.

const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
// Weekly off "none" (210): no weekly off at all.
const WEEKLY_OFF_DAYS = [...WEEKDAYS, "none"];

/** Monthly off days (210): day-of-month numbers 1-31, unique,
 *  ascending. An empty list means no monthly offs. */
function parseMonthlyOffDays(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  const days = new Set<number>();
  for (const v of value) {
    if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 31) return null;
    days.add(v);
  }
  return [...days].sort((a, b) => a - b);
}

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requirePayrollRole(session);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const settings = await withTenant(session.tenantId, (client) =>
    getPayrollSettings(client, session.tenantId),
  );
  return NextResponse.json({ settings });
}

export async function PUT(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requirePayrollRole(session);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");

  const advancedEnabled = body.advancedEnabled;
  if (typeof advancedEnabled !== "boolean") {
    return badRequest("advancedEnabled must be true or false");
  }
  const dutyHours = body.dutyHours;
  if (typeof dutyHours !== "number" || !Number.isFinite(dutyHours) || dutyHours <= 0 || dutyHours > 24) {
    return badRequest("dutyHours must be a number of hours between 0 and 24");
  }
  const breakMinutes = optInt(body.breakMinutes, -1, 0, 1439);
  if (breakMinutes === null || breakMinutes < 0) {
    return badRequest("breakMinutes must be a whole number of minutes");
  }
  const dutyStartTime = body.dutyStartTime;
  if (typeof dutyStartTime !== "string" || !/^\d{2}:\d{2}$/.test(dutyStartTime)) {
    return badRequest("dutyStartTime must be HH:MM");
  }
  const lateGrace = optInt(body.lateGraceMinutes, -1, 0, 240);
  if (lateGrace === null || lateGrace < 0) {
    return badRequest("lateGraceMinutes must be between 0 and 240");
  }
  const weeklyOff = body.weeklyOffDay;
  if (typeof weeklyOff !== "string" || !WEEKLY_OFF_DAYS.includes(weeklyOff)) {
    return badRequest(`weeklyOffDay must be one of: ${WEEKLY_OFF_DAYS.join(", ")}`);
  }
  const monthlyOffDays = parseMonthlyOffDays(body.monthlyOffDays);
  if (monthlyOffDays === null) {
    return badRequest("monthlyOffDays must be a list of days of the month (1-31)");
  }
  const multiplier = body.otMultiplier;
  if (typeof multiplier !== "number" || !Number.isFinite(multiplier) || multiplier <= 0 || multiplier > 5) {
    return badRequest("otMultiplier must be a number between 0 and 5");
  }
  const refreshmentDefault = optInt(body.refreshmentDefaultPaisa, -1, 0, 1_000_000_000);
  if (refreshmentDefault === null || refreshmentDefault < 0) {
    return badRequest("refreshmentDefaultPaisa must be a non-negative integer");
  }
  const refreshmentMode = body.refreshmentMode;
  if (refreshmentMode !== "per_day" && refreshmentMode !== "monthly") {
    return badRequest("refreshmentMode must be 'per_day' or 'monthly'");
  }
  const capPercent = optInt(body.advanceCapPercent, -1, 0, 100);
  if (capPercent === null || capPercent < 0) {
    return badRequest("advanceCapPercent must be between 0 and 100");
  }

  const settings = await withTenant(session.tenantId, async (client) => {
    const before = await getPayrollSettings(client, session.tenantId);
    await client.query(
      `INSERT INTO tenant_settings
         (tenant_id, payroll_advanced_enabled, payroll_duty_hours,
          payroll_break_minutes, payroll_duty_start_time,
          payroll_late_grace_minutes, payroll_weekly_off_day,
          payroll_monthly_off_days,
          payroll_ot_multiplier, payroll_refreshment_default_paisa,
          payroll_refreshment_mode, payroll_advance_cap_percent)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (tenant_id) DO UPDATE SET
         payroll_advanced_enabled = EXCLUDED.payroll_advanced_enabled,
         payroll_duty_hours = EXCLUDED.payroll_duty_hours,
         payroll_break_minutes = EXCLUDED.payroll_break_minutes,
         payroll_duty_start_time = EXCLUDED.payroll_duty_start_time,
         payroll_late_grace_minutes = EXCLUDED.payroll_late_grace_minutes,
         payroll_weekly_off_day = EXCLUDED.payroll_weekly_off_day,
         payroll_monthly_off_days = EXCLUDED.payroll_monthly_off_days,
         payroll_ot_multiplier = EXCLUDED.payroll_ot_multiplier,
         payroll_refreshment_default_paisa = EXCLUDED.payroll_refreshment_default_paisa,
         payroll_refreshment_mode = EXCLUDED.payroll_refreshment_mode,
         payroll_advance_cap_percent = EXCLUDED.payroll_advance_cap_percent,
         updated_at = now()`,
      [
        session.tenantId, advancedEnabled, dutyHours, breakMinutes,
        dutyStartTime, lateGrace, weeklyOff, monthlyOffDays, multiplier,
        refreshmentDefault, refreshmentMode, capPercent,
      ],
    );
    const after: PayrollSettings = {
      advanced_enabled: advancedEnabled,
      duty_hours: dutyHours,
      break_minutes: breakMinutes,
      duty_start_time: dutyStartTime,
      late_grace_minutes: lateGrace,
      weekly_off_day: weeklyOff,
      monthly_off_days: monthlyOffDays,
      ot_multiplier: multiplier,
      refreshment_default_paisa: refreshmentDefault,
      refreshment_mode: refreshmentMode,
      advance_cap_percent: capPercent,
    };
    await audit(client, session, "payroll.settings_save", "tenant", session.tenantId, {
      before,
      after,
    });
    return after;
  });
  return NextResponse.json({ settings });
}
