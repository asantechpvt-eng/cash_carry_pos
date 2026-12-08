import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  optInt,
  optString,
  readJson,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { requirePayrollRole } from "@/lib/payroll-gate";
import { DATE_RE } from "@/lib/accounting";
import { EMPLOYEE_COLUMNS, employeeAttendanceSummaries, listCustomFields, listEmployees, saveCustomFieldValues } from "@/lib/payroll";
import { parseCustomValues } from "@/lib/payroll-custom-fields";

// GET /api/payroll/employees?month=YYYY-MM — every login user with
// their HR profile (profile fields are null until a profile is saved),
// plus each employee's attendance summary for the month (Present /
// Absent / Leave / Half / Late — owner Dec 8, 2026). `month` defaults
// to the current Karachi month; a bad month is refused with 400.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  // Role gate (RBAC completion + accountant role): the payroll money
  // surface is owner + accountant and needs a PIN-verified session —
  // salaries are the most private data in the system. At retail-family
  // shops the manager (supervisor) is admitted too (owner order
  // Dec 5, 2026 — lib/payroll-gate); restaurant tenants unchanged.
  const roleDenied = await requirePayrollRole(session);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const month = new URL(req.url).searchParams.get("month");
  if (month !== null && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return badRequest("month must be YYYY-MM");
  const { employees, month: resolvedMonth, summaries } = await withTenant(
    session.tenantId,
    async (client) => {
      const list = await listEmployees(client);
      const s = await employeeAttendanceSummaries(client, month);
      return { employees: list, month: s.month, summaries: s.summaries };
    },
  );
  return NextResponse.json({
    employees: (employees as Record<string, unknown>[]).map((e) => ({
      ...e,
      attendance: summaries[e.user_id as string] ?? null,
    })),
    month: resolvedMonth,
  });
}

// PUT /api/payroll/employees — upsert one user's HR profile.
// Body: { userId, designation?, monthlySalaryPaisa, salaryBasisDays?,
//         joinDate?, employmentStatus?, commissionPercent?,
//         salaryType?, dailyRatePaisa?, leaveAllowanceDays?,
//         dutyHours?, breakMinutes?, overtimeEnabled?,
//         refreshmentPaisa?, refreshmentMode?, customValues? }
// customValues (201): { [fieldId]: value } for the owner's custom
// fields — validated against the tenant's active definitions; an
// empty value clears that field.
// commissionPercent (staff pack, 031): percent of the staff member's
// own attributable sales paid as commission in salary runs; 0 (the
// column default) means commission OFF. When the field is absent from
// the body, an existing profile keeps its current percent.
// salaryType / dailyRatePaisa / leaveAllowanceDays (072): the salary
// arrangement — 'fixed' monthly (the default; every pre-072 profile)
// or 'per_day' at dailyRatePaisa a day. Like commission, an absent
// field keeps the existing profile's value. The amount that the
// arrangement actually pays on must be > 0 (a fixed profile needs a
// monthly salary, a per-day profile needs a daily rate) — a profile
// that pays nothing is a data error, never a silent zero.
// dutyHours / breakMinutes / overtimeEnabled / refreshmentPaisa /
// refreshmentMode (191): the advanced-payroll duty definition — the
// in-to-out duty span (default 12h incl. a 60-min break), the
// per-employee overtime tick (default off) and the refreshment
// allowance (default 0 = off). Absent fields keep the existing
// profile's values, the 072 pattern.
export async function PUT(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requirePayrollRole(session);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isUuid(body.userId)) return badRequest("userId is required");
  const salary = optInt(body.monthlySalaryPaisa, -1, 0, 1_000_000_000);
  if (salary === null || salary < 0) {
    return badRequest("monthlySalaryPaisa must be a non-negative integer");
  }
  const basis = optInt(body.salaryBasisDays, 30, 1, 31);
  if (basis === null) return badRequest("salaryBasisDays must be between 1 and 31");
  const designation = optString(body.designation, 120);
  if (designation === undefined) return badRequest("designation is invalid");
  const joinDate = body.joinDate ?? null;
  if (joinDate !== null && (typeof joinDate !== "string" || !DATE_RE.test(joinDate))) {
    return badRequest("joinDate must be YYYY-MM-DD");
  }
  const status = body.employmentStatus ?? "active";
  if (status !== "active" && status !== "left") {
    return badRequest("employmentStatus must be active or left");
  }
  const commissionProvided = body.commissionPercent !== undefined;
  if (
    commissionProvided &&
    (typeof body.commissionPercent !== "number" ||
      !Number.isFinite(body.commissionPercent) ||
      body.commissionPercent < 0 ||
      body.commissionPercent > 100)
  ) {
    return badRequest("commissionPercent must be a number between 0 and 100");
  }
  const commissionPercent = commissionProvided
    ? (body.commissionPercent as number)
    : 0;
  // Salary arrangement (072): type must be one of the two values when
  // provided; the effective values (body wins, else the existing
  // profile, else the defaults) are resolved inside the transaction.
  const typeProvided = body.salaryType !== undefined;
  if (typeProvided && body.salaryType !== "fixed" && body.salaryType !== "per_day") {
    return badRequest("salaryType must be 'fixed' or 'per_day'");
  }
  const dailyProvided = body.dailyRatePaisa !== undefined;
  const dailyRate = optInt(body.dailyRatePaisa, 0, 0, 1_000_000_000);
  if (dailyProvided && dailyRate === null) {
    return badRequest("dailyRatePaisa must be a non-negative integer");
  }
  const leaveProvided = body.leaveAllowanceDays !== undefined;
  const leaveAllowance = optInt(body.leaveAllowanceDays, null as unknown as number, 0, 366);
  if (leaveProvided && body.leaveAllowanceDays !== null && leaveAllowance === null) {
    return badRequest("leaveAllowanceDays must be a whole number of days (0–366) or null");
  }
  // Advanced payroll (191): duty definition + overtime tick +
  // refreshment. Absent fields keep the existing profile's values.
  const dutyProvided = body.dutyHours !== undefined;
  if (
    dutyProvided &&
    (typeof body.dutyHours !== "number" || !Number.isFinite(body.dutyHours) ||
      body.dutyHours <= 0 || body.dutyHours > 24)
  ) {
    return badRequest("dutyHours must be a number of hours between 0 and 24");
  }
  const breakProvided = body.breakMinutes !== undefined;
  const breakMinutes = optInt(body.breakMinutes, 60, 0, 1439);
  if (breakProvided && breakMinutes === null) {
    return badRequest("breakMinutes must be a whole number of minutes");
  }
  const otProvided = body.overtimeEnabled !== undefined;
  if (otProvided && typeof body.overtimeEnabled !== "boolean") {
    return badRequest("overtimeEnabled must be true or false");
  }
  const refreshmentProvided = body.refreshmentPaisa !== undefined;
  const refreshmentPaisa = optInt(body.refreshmentPaisa, 0, 0, 1_000_000_000);
  if (refreshmentProvided && refreshmentPaisa === null) {
    return badRequest("refreshmentPaisa must be a non-negative integer");
  }
  const refreshmentModeProvided = body.refreshmentMode !== undefined;
  if (
    refreshmentModeProvided &&
    body.refreshmentMode !== "per_day" && body.refreshmentMode !== "monthly"
  ) {
    return badRequest("refreshmentMode must be 'per_day' or 'monthly'");
  }
  // Owner-defined custom fields (migration 201): validated against
  // the tenant's active definitions — unknown field ids are refused,
  // never silently stored. Empty values clear the field.
  const customFields = await withTenant(session.tenantId, (client) => listCustomFields(client));
  const customParsed = parseCustomValues(body.customValues, customFields.map((f) => ({
    id: f.id,
    label: f.label,
    field_type: f.field_type as "text" | "number" | "date" | "select",
    options: f.options,
    sort_order: f.sort_order,
  })));
  if ("error" in customParsed) return badRequest(customParsed.error);

  const result = await withTenant(session.tenantId, async (client) => {
    const user = await client.query("SELECT id FROM users WHERE id = $1", [body.userId]);
    if (user.rowCount === 0) return null;
    const existing = await client.query<{
      salary_type: string | null;
      daily_rate_paisa: number | null;
      leave_allowance_days: number | null;
      duty_hours: string | number | null;
      break_minutes: number | null;
      overtime_enabled: boolean | null;
      refreshment_paisa: number | null;
      refreshment_mode: string | null;
    }>(
      `SELECT salary_type, daily_rate_paisa, leave_allowance_days,
              duty_hours, break_minutes, overtime_enabled,
              refreshment_paisa, refreshment_mode
         FROM employee_profiles WHERE user_id = $1`,
      [body.userId],
    );
    const prev = existing.rows[0];
    const salaryType = typeProvided
      ? (body.salaryType as string)
      : (prev?.salary_type ?? "fixed");
    const effectiveDaily = dailyProvided ? (dailyRate as number) : (prev?.daily_rate_paisa ?? 0);
    const effectiveLeave = leaveProvided
      ? (body.leaveAllowanceDays === null ? null : leaveAllowance)
      : (prev?.leave_allowance_days ?? null);
    const effectiveDuty = dutyProvided
      ? (body.dutyHours as number)
      : (prev?.duty_hours === null || prev?.duty_hours === undefined ? 12 : Number(prev.duty_hours));
    const effectiveBreak = breakProvided
      ? (breakMinutes as number)
      : (prev?.break_minutes ?? 60);
    const effectiveOt = otProvided
      ? (body.overtimeEnabled as boolean)
      : (prev?.overtime_enabled ?? false);
    const effectiveRefreshment = refreshmentProvided
      ? (refreshmentPaisa as number)
      : (prev?.refreshment_paisa ?? 0);
    const effectiveRefreshmentMode = refreshmentModeProvided
      ? (body.refreshmentMode as string)
      : (prev?.refreshment_mode ?? "per_day");
    // The arrangement's own amount must be real money.
    if (salaryType === "fixed" && salary <= 0) {
      return "FIXED_SALARY_REQUIRED" as const;
    }
    if (salaryType === "per_day" && effectiveDaily <= 0) {
      return "DAILY_RATE_REQUIRED" as const;
    }
    await client.query(
      `INSERT INTO employee_profiles
         (tenant_id, user_id, designation, monthly_salary_paisa,
          salary_basis_days, join_date, employment_status, commission_percent,
          salary_type, daily_rate_paisa, leave_allowance_days,
          duty_hours, break_minutes, overtime_enabled,
          refreshment_paisa, refreshment_mode)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$10,$11,$12,$13,$14,$15,$16,$17)
       ON CONFLICT (tenant_id, user_id) DO UPDATE SET
         designation = EXCLUDED.designation,
         monthly_salary_paisa = EXCLUDED.monthly_salary_paisa,
         salary_basis_days = EXCLUDED.salary_basis_days,
         join_date = EXCLUDED.join_date,
         employment_status = EXCLUDED.employment_status,
         commission_percent = CASE WHEN $9::boolean
                                   THEN EXCLUDED.commission_percent
                                   ELSE employee_profiles.commission_percent END,
         salary_type = EXCLUDED.salary_type,
         daily_rate_paisa = EXCLUDED.daily_rate_paisa,
         leave_allowance_days = EXCLUDED.leave_allowance_days,
         duty_hours = EXCLUDED.duty_hours,
         break_minutes = EXCLUDED.break_minutes,
         overtime_enabled = EXCLUDED.overtime_enabled,
         refreshment_paisa = EXCLUDED.refreshment_paisa,
         refreshment_mode = EXCLUDED.refreshment_mode,
         updated_at = now()`,
      [session.tenantId, body.userId, designation, salary, basis, joinDate, status,
       commissionPercent, commissionProvided, salaryType, effectiveDaily, effectiveLeave,
       effectiveDuty, effectiveBreak, effectiveOt, effectiveRefreshment,
       effectiveRefreshmentMode],
    );
    // Owner-defined custom fields (201): save alongside the profile
    // so the two never drift apart.
    await saveCustomFieldValues(client, session.tenantId, body.userId as string, customParsed);
    await audit(client, session, "payroll.profile_save", "user", body.userId as string, {
      monthly_salary_paisa: salary,
      salary_basis_days: basis,
      employment_status: status,
      salary_type: salaryType,
      daily_rate_paisa: effectiveDaily,
      leave_allowance_days: effectiveLeave,
      duty_hours: effectiveDuty,
      break_minutes: effectiveBreak,
      overtime_enabled: effectiveOt,
      refreshment_paisa: effectiveRefreshment,
      refreshment_mode: effectiveRefreshmentMode,
      ...(commissionProvided ? { commission_percent: commissionPercent } : {}),
    });
    const rows = await client.query(
      `SELECT ${EMPLOYEE_COLUMNS}
         FROM users u
         LEFT JOIN roles r ON r.id = u.role_id
         LEFT JOIN employee_profiles p ON p.user_id = u.id
        WHERE u.id = $1`,
      [body.userId],
    );
    return rows.rows[0] ?? null;
  });
  if (!result) return badRequest("User not found");
  if (result === "FIXED_SALARY_REQUIRED") {
    return badRequest("A fixed-salary profile needs a monthly salary above zero");
  }
  if (result === "DAILY_RATE_REQUIRED") {
    return badRequest("A per-day profile needs a daily rate above zero");
  }
  return NextResponse.json({ employee: result });
}
