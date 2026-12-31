// Payroll & HR (Phase 10, module M14) — employees are LOGIN USERS with
// an HR profile (one identity, like the rest of this system; the
// competitor's split Users/Employees concept was a data-quality trap).
//
// The salary sheet's arithmetic, exactly:
//   absence_equiv   = absent_days + 0.5 × half_days     (leave NEVER counts)
//   absence_deduction = round(base × absence_equiv / salary_basis_days)
//   net = base − absence_deduction − advances − fines + bonuses
//
// Salary types (072): the gross + absence core above is the 'fixed'
// arrangement. A 'per_day' profile instead accrues base = days
// worked × daily_rate_paisa with NO absence deduction (an absent day
// earns nothing; leave still never counts as worked — the 011 leaves
// model has no paid/unpaid flag, see computeSalaryCore in
// lib/payroll-math.ts). The core computation itself lives in
// lib/payroll-math.ts (computeSalaryCore) so the salary sheet and
// the employee detail view (employeeDetail below) can never drift.
//
// Staff pack (031) extends the line with two itemized figures:
//   commission = round(attributable_sales × commission_percent / 100)
//     where attributable_sales is the canonical Reports definition —
//     orders the user CREATED (orders.created_by), status 'paid',
//     summed over the period's trading days (the Karachi calendar date,
//     lib/reports tradingDayOf — the same rows salesByCashier counts).
//   tracked_advance_deduction
//     = min(tracked_advance_outstanding, max(net_before_advance, 0))
//     where net_before_advance is the 011 net above PLUS commission.
//     A tracked advance (staff_advances, 031) is a balance, not a
//     one-month deduction like the adjustments 'advance' kind: what a
//     run cannot absorb stays outstanding and carries to the next run,
//     so a tracked advance can NEVER push a net below zero.
//   net_final = net_before_advance − tracked_advance_deduction
// Staff self orders (052) add the LAST deduction, on the same tracked-
// balance pattern: a confirmed self order is a due against its staff
// member (staff_self_by, orders still standing 'paid'), and
//   self_order_deduction
//     = min(self_order_outstanding, max(net_final, 0))
// applies to what the advance deduction left — the net still never
// goes below zero, and an unabsorbed remainder stays outstanding for
// the next run. Draft sheets compute it live and settle NOTHING;
// finalize reconciles against the CURRENT period-bounded balance
// and only then writes staff_self_order_settlements (oldest order
// first).
// THE MONTH RULE (Audit v2 #17, owner decision Oct 24 2026): a sheet
// settles ONLY dues due by its own month. Both tracked balances are
// period-bounded by the sheet month — an advance counts only when
// its given_on month is on or before the sheet month, a self order
// only when its trading-day month is. A due from a LATER month is
// invisible to an earlier (e.g. backdated) sheet and stays for its
// own month's sheet; a due from an EARLIER month still carries
// forward (the remainder rule above), so nothing strands when its
// month's sheet is already sealed. Draft sheets compute both
// figures live and settle NOTHING; the deduction is reconciled
// against the same period-bounded balance at finalize time and only
// then are staff_advance_settlements written (oldest advance
// first) — the proof stays paisa-exact even if a due was recorded
// or settled between generate and finalize.
// Only RECORDED attendance counts: a day nobody marked is not silently
// treated as an absence — the sheet shows exactly what was recorded,
// and the manager owns the record.
//
// A sheet is generated as a DRAFT (lines recomputed from the live
// attendance + adjustments on every regeneration) and FINALIZED once:
// supervisor-PIN gated, lines frozen, and ONE journal entry posts the
// sheet's net total Dr 5300 Salary Expense / Cr 2040 Salary Payable
// into the Phase 9 books. After finalizing, that month is sealed for
// payroll: new adjustments for the month's employees are refused 409.

import type { PoolClient } from "pg";
import { audit, type SessionClaims } from "@/lib/api";
import {
  assertPeriodOpen,
  ensureChartOfAccounts,
  insertJournalEntry,
  periodOf,
} from "@/lib/accounting";
import { verifySupervisorPassword } from "@/lib/approver";
import { tradingDayOf } from "@/lib/reports";
import { fail, isFailure, type ApiFailure } from "@/lib/till";
import {
  openSelfOrderBalancesFifo,
  outstandingSelfOrderPaisa,
} from "@/lib/staff-self-orders";

export type { ApiFailure };
export { isFailure };

const num = (v: unknown): number => (typeof v === "number" ? v : Number(v ?? 0));

export const MONTH_DAYS = (period: string): number => {
  const [y, m] = period.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};

/** Last calendar day of a 'YYYY-MM' period, as YYYY-MM-DD. */
export function periodEnd(period: string): string {
  return `${period}-${String(MONTH_DAYS(period)).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------
// Staff-pack pure arithmetic (031) lives in lib/payroll-math.ts —
// dependency-free so it is unit-testable with plain `node --test`
// (lib/payroll.test.ts). Re-exported here for payroll callers.
// ---------------------------------------------------------------------------
export {
  advanceIsLocked,
  allocateSettlement,
  cleanMonthlyOffDays,
  monthlyOffDates,
  computeAdvanceDeduction,
  computeAdvanceDeductionCapped,
  computeCommissionPaisa,
  computeDayWork,
  computeOvertimePaisa,
  computeRefreshmentPaisa,
  computeSalaryCore,
  dutyStartMinutesOfDay,
  isLateArrival,
  isOffDay,
  perDayRatePaisa,
  registerDayCode,
  summarizeAttendanceMonth,
  type AttendanceMonthSummary,
  type RefreshmentMode,
  type RegisterDayCode,
  type SalaryCore,
  type SalaryCoreInput,
  type SalaryType,
} from "@/lib/payroll-math";
import {
  allocateSettlement,
  autoAbsentDates,
  cleanMonthlyOffDays,
  monthlyOffDates,
  computeAdvanceDeduction,
  computeAdvanceDeductionCapped,
  computeCommissionPaisa,
  computeDayWork,
  computeOvertimePaisa,
  computeRefreshmentPaisa,
  computeSalaryCore,
  dutyStartMinutesOfDay,
  incompleteDayLabel,
  isLateArrival,
  isOffDay,
  perDayRatePaisa,
  registerDayCode,
  summarizeAttendanceMonth,
  type AttendanceMonthSummary,
  type RefreshmentMode,
  type SalaryType,
} from "@/lib/payroll-math";
import { pickSlipFigures, type SlipFigures } from "@/lib/salary-slip";
import {
  assembleMyMoney,
  type MyMoneyAdjustment,
  type MyMoneyAdvancePart,
  type MyMoneyAssembly,
  type MyMoneySelfOrderPart,
} from "@/lib/my-money";

// ---------------------------------------------------------------------------
// Staff-pack canonical queries (031).
// ---------------------------------------------------------------------------

/** Attributable sales for one user in one 'YYYY-MM' period: the SUM of
 *  grand_total_paisa over orders the user created that are 'paid',
 *  bucketed by the canonical trading day (the Karachi date) — the exact
 *  rows Reports' salesByCashier counts. Refunded orders drop out via
 *  status; a still-'paid' order counts at its full grand total even
 *  if a partial refund was later recorded in order_voids (the same
 *  limit Reports has — commission follows Reports, never a second
 *  definition). */
export async function attributableSalesPaisa(
  client: PoolClient,
  userId: string,
  period: string,
): Promise<number> {
  const day = tradingDayOf("o.created_at");
  const res = await client.query<{ total: string | number }>(
    `SELECT COALESCE(sum(o.grand_total_paisa), 0)::bigint AS total
       FROM orders o
      WHERE o.created_by = $1 AND o.status = 'paid'
        AND ${day} >= ($2 || '-01')::date
        AND ${day} < (($2 || '-01')::date + interval '1 month')::date`,
    [userId, period],
  );
  return num(res.rows[0]?.total);
}

/** Open tracked advances for a user, oldest first, each with its
 *  remaining balance (amount − settlements so far). When `period`
 *  (a sheet month, 'YYYY-MM') is given, only advances GIVEN ON OR
 *  BEFORE that month count — the month rule (Audit v2 #17): a due
 *  from a later month is never swept into an earlier sheet. Omitted
 *  = the whole outstanding balance (the "owed right now" views). */
export async function openAdvancesFifo(
  client: PoolClient,
  userId: string,
  period?: string | null,
): Promise<{ id: string; outstanding_paisa: number }[]> {
  const values: unknown[] = [userId];
  let periodFilter = "";
  if (period) {
    values.push(period);
    periodFilter = ` AND to_char(a.given_on, 'YYYY-MM') <= $${values.length}`;
  }
  const res = await client.query<{ id: string; outstanding: string | number }>(
    `SELECT a.id,
            (a.amount_paisa - COALESCE(s.settled, 0))::bigint AS outstanding
       FROM staff_advances a
       LEFT JOIN (
         SELECT advance_id, sum(amount_paisa) AS settled
           FROM staff_advance_settlements GROUP BY advance_id
       ) s ON s.advance_id = a.id
      WHERE a.user_id = $1 AND a.status = 'open'
        AND a.amount_paisa - COALESCE(s.settled, 0) > 0
        ${periodFilter}
      ORDER BY a.given_on, a.created_at, a.id`,
    values,
  );
  return res.rows.map((r) => ({ id: r.id, outstanding_paisa: num(r.outstanding) }));
}

/** Total tracked-advance balance still owed by a user right now.
 *  With `period`, only advances due by that sheet month count
 *  (the month rule — see openAdvancesFifo). */
export async function outstandingAdvancePaisa(
  client: PoolClient,
  userId: string,
  period?: string | null,
): Promise<number> {
  const open = await openAdvancesFifo(client, userId, period);
  return open.reduce((sum, a) => sum + a.outstanding_paisa, 0);
}

export interface AdvanceViewRow {
  id: string;
  given_on: string;
  amount_paisa: number;
  note: string | null;
  status: string;
  settled_paisa: number;
  outstanding_paisa: number;
}

export interface AdvancesView {
  advances: AdvanceViewRow[];
  outstanding_paisa: number;
  /** The most recent salary settlement against this member's
   *  advances (which salary month, how much it took), or null. */
  last_settlement: { period: string; amount_paisa: number; settled_at: string } | null;
}

/**
 * Read-only advances view for ONE member (051): every advance with
 * its settled/outstanding split, the total still owed, and the last
 * settlement. Used by the self view (/api/payroll/advances/mine) and
 * the owner's staff-detail block — callers own the permission gate
 * (lib/staff-attendance.ts canViewAdvances).
 */
export async function getAdvancesView(
  client: PoolClient,
  userId: string,
): Promise<AdvancesView> {
  const res = await client.query(
    `SELECT a.id, a.given_on::text AS given_on, a.amount_paisa, a.note,
            a.status, COALESCE(s.settled, 0)::bigint AS settled
       FROM staff_advances a
       LEFT JOIN (
         SELECT advance_id, sum(amount_paisa) AS settled
           FROM staff_advance_settlements GROUP BY advance_id
       ) s ON s.advance_id = a.id
      WHERE a.user_id = $1
      ORDER BY a.given_on DESC, a.created_at DESC`,
    [userId],
  );
  const advances: AdvanceViewRow[] = res.rows.map((r) => {
    const amount = num(r.amount_paisa);
    const settled = num(r.settled);
    return {
      id: r.id,
      given_on: r.given_on,
      amount_paisa: amount,
      note: r.note,
      status: r.status,
      settled_paisa: settled,
      outstanding_paisa: Math.max(0, amount - settled),
    };
  });
  const lastRes = await client.query(
    `SELECT sh.period, st.amount_paisa, st.created_at
       FROM staff_advance_settlements st
       JOIN staff_advances a ON a.id = st.advance_id
       JOIN salary_sheets sh ON sh.id = st.sheet_id
      WHERE a.user_id = $1
      ORDER BY st.created_at DESC
      LIMIT 1`,
    [userId],
  );
  const last = lastRes.rows[0];
  return {
    advances,
    outstanding_paisa: advances.reduce((sum, a) => sum + a.outstanding_paisa, 0),
    last_settlement: last
      ? {
          period: last.period,
          amount_paisa: num(last.amount_paisa),
          settled_at: new Date(last.created_at).toISOString(),
        }
      : null,
  };
}

// ---------------------------------------------------------------------------
// Advanced payroll settings (191) — the tenant's payroll rules, stored
// as fixed tenant_settings columns (the 187 pattern). The defaults
// below are the owner's (Dec 2, 2026) and match the migration column
// defaults exactly, so a tenant with no settings row (or a row from
// before 191) resolves to them. `advanced_enabled` is the master
// gate: while it is OFF, computeSalaryLine produces byte-identical
// pre-191 figures (the KKR restaurant guarantee).
// ---------------------------------------------------------------------------
export interface PayrollSettings {
  advanced_enabled: boolean;
  duty_hours: number;
  break_minutes: number;
  duty_start_time: string;
  late_grace_minutes: number;
  /** Weekly off weekday, or "none" (210) — no weekly off at all. */
  weekly_off_day: string;
  /** Days of the month that are off (210) — day-of-month numbers
   *  1-31, where 31 means the last day of the month. Default
   *  [15, 31]: the 15th and month end, 2 offs a month. */
  monthly_off_days: number[];
  ot_multiplier: number;
  refreshment_default_paisa: number;
  refreshment_mode: RefreshmentMode;
  advance_cap_percent: number;
}

export const PAYROLL_SETTINGS_DEFAULTS: PayrollSettings = {
  advanced_enabled: false,
  duty_hours: 12,
  break_minutes: 60,
  duty_start_time: "09:00",
  late_grace_minutes: 15,
  weekly_off_day: "friday",
  monthly_off_days: [15, 31],
  ot_multiplier: 1,
  refreshment_default_paisa: 0,
  refreshment_mode: "per_day",
  advance_cap_percent: 25,
};

export const PAYROLL_SETTINGS_COLS = `
  payroll_advanced_enabled, payroll_duty_hours, payroll_break_minutes,
  payroll_duty_start_time, payroll_late_grace_minutes,
  payroll_weekly_off_day, payroll_monthly_off_days, payroll_ot_multiplier,
  payroll_refreshment_default_paisa, payroll_refreshment_mode,
  payroll_advance_cap_percent
`;

/** Resolve one tenant_settings row (or its absence) into the full
 *  settings shape — every field falls back to the owner defaults. */
export function resolvePayrollSettings(
  row: Record<string, unknown> | null | undefined,
): PayrollSettings {
  const d = PAYROLL_SETTINGS_DEFAULTS;
  if (!row) return { ...d };
  const mode = row.payroll_refreshment_mode;
  return {
    advanced_enabled: row.payroll_advanced_enabled === true,
    duty_hours: num(row.payroll_duty_hours) || d.duty_hours,
    break_minutes:
      row.payroll_break_minutes === null || row.payroll_break_minutes === undefined
        ? d.break_minutes
        : num(row.payroll_break_minutes),
    duty_start_time:
      typeof row.payroll_duty_start_time === "string" && row.payroll_duty_start_time
        ? row.payroll_duty_start_time
        : d.duty_start_time,
    late_grace_minutes:
      row.payroll_late_grace_minutes === null || row.payroll_late_grace_minutes === undefined
        ? d.late_grace_minutes
        : num(row.payroll_late_grace_minutes),
    weekly_off_day:
      typeof row.payroll_weekly_off_day === "string" && row.payroll_weekly_off_day
        ? row.payroll_weekly_off_day
        : d.weekly_off_day,
    monthly_off_days:
      row.payroll_monthly_off_days === null || row.payroll_monthly_off_days === undefined
        ? [...d.monthly_off_days]
        : cleanMonthlyOffDays(row.payroll_monthly_off_days),
    ot_multiplier: num(row.payroll_ot_multiplier) || d.ot_multiplier,
    refreshment_default_paisa: num(row.payroll_refreshment_default_paisa),
    refreshment_mode: mode === "monthly" ? "monthly" : "per_day",
    advance_cap_percent:
      row.payroll_advance_cap_percent === null || row.payroll_advance_cap_percent === undefined
        ? d.advance_cap_percent
        : num(row.payroll_advance_cap_percent),
  };
}

export async function getPayrollSettings(
  client: PoolClient,
  tenantId: string,
): Promise<PayrollSettings> {
  const res = await client.query(
    `SELECT ${PAYROLL_SETTINGS_COLS} FROM tenant_settings WHERE tenant_id = $1`,
    [tenantId],
  );
  return resolvePayrollSettings(res.rows[0] as Record<string, unknown> | undefined);
}

/** The settings of the tenant THIS transaction runs as (the
 *  withTenant context every payroll caller already holds) — the
 *  salary engine's door, so computeSalaryLine needs no tenant id
 *  threaded through its callers. */
export async function payrollSettingsOfSession(
  client: PoolClient,
): Promise<PayrollSettings> {
  const res = await client.query(
    `SELECT ${PAYROLL_SETTINGS_COLS} FROM tenant_settings
      WHERE tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid`,
  );
  return resolvePayrollSettings(res.rows[0] as Record<string, unknown> | undefined);
}

/** Karachi today (YYYY-MM-DD) from the DB clock — the auto-absent
 *  boundary. Today itself is never auto-absent (the day is not over). */
export async function karachiTodayYMD(client: PoolClient): Promise<string> {
  const res = await client.query<{ d: string }>(
    `SELECT (now() AT TIME ZONE 'Asia/Karachi')::date::text AS d`,
  );
  return res.rows[0]?.d ?? "";
}

/** Approved-leave dates inside one month, per user (YYYY-MM-DD).
 *  Approving a leave already writes 'leave' attendance rows, so this
 *  is the belt to that braces: even if a leave row is missing, an
 *  approved-leave day can never become auto-absent or deduct. */
export async function approvedLeaveDatesByUser(
  client: PoolClient,
  month: string,
): Promise<Map<string, string[]>> {
  const res = await client.query<{ user_id: string; d: string }>(
    `SELECT l.user_id, g::date::text AS d
       FROM leave_requests l
       CROSS JOIN LATERAL generate_series(
         GREATEST(l.from_date, ($1 || '-01')::date),
         LEAST(l.to_date, (($1 || '-01')::date + interval '1 month - 1 day')::date),
         interval '1 day') AS g
      WHERE l.status = 'approved'
        AND l.from_date <= (($1 || '-01')::date + interval '1 month - 1 day')::date
        AND l.to_date >= ($1 || '-01')::date`,
    [month],
  );
  const byUser = new Map<string, string[]>();
  for (const r of res.rows) {
    const arr = byUser.get(r.user_id) ?? [];
    arr.push(r.d);
    byUser.set(r.user_id, arr);
  }
  return byUser;
}

/** Karachi minutes-of-day for a timestamptz (the late-arrival
 *  reference). Intl with the business timezone — the same zone every
 *  other Karachi date in this system uses. */
const karachiClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Karachi",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
export function karachiMinutesOfDay(at: Date): number {
  const parts = karachiClock.formatToParts(at);
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24;
  const m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return h * 60 + m;
}

// ---------------------------------------------------------------------------
// Employees — users joined with their (optional) HR profile.
// ---------------------------------------------------------------------------
export const EMPLOYEE_COLUMNS = `
  u.id AS user_id, u.full_name, u.email, u.phone, u.branch_id,
  u.staff_code, r.name AS role_name, u.is_active AS user_active,
  -- Record-only (owner Dec 8, 2026): no login account was made —
  -- email NULL + role NULL is the signature; every login user was
  -- created with both, so this can never match a real account.
  (u.email IS NULL AND u.role_id IS NULL) AS record_only,
  -- Owner-defined custom fields (migration 201): this employee's
  -- values as [{ field_id, label, value }], active fields only.
  COALESCE((SELECT jsonb_agg(jsonb_build_object('field_id', f.id, 'label', f.label, 'value', v.value_text) ORDER BY f.sort_order, f.label)
              FROM employee_custom_field_values v
              JOIN employee_custom_fields f ON f.id = v.field_id
             WHERE v.user_id = u.id AND v.tenant_id = u.tenant_id AND f.is_active),
           '[]'::jsonb) AS custom_values,
  p.id AS profile_id, p.designation, p.monthly_salary_paisa,
  p.salary_basis_days, p.join_date::text AS join_date,
  COALESCE(p.employment_status, 'active') AS employment_status,
  COALESCE(p.commission_percent, 0) AS commission_percent,
  COALESCE(p.salary_type, 'fixed') AS salary_type,
  COALESCE(p.daily_rate_paisa, 0) AS daily_rate_paisa,
  p.leave_allowance_days,
  COALESCE(p.duty_hours, 12) AS duty_hours,
  COALESCE(p.break_minutes, 60) AS break_minutes,
  COALESCE(p.overtime_enabled, false) AS overtime_enabled,
  COALESCE(p.refreshment_paisa, 0) AS refreshment_paisa,
  COALESCE(p.refreshment_mode, 'per_day') AS refreshment_mode
`;

export async function listEmployees(client: PoolClient) {
  const res = await client.query(
    `SELECT ${EMPLOYEE_COLUMNS}
       FROM users u
       LEFT JOIN roles r ON r.id = u.role_id
       LEFT JOIN employee_profiles p ON p.user_id = u.id
      ORDER BY u.full_name`,
  );
  return res.rows;
}

// ---------------------------------------------------------------------------
// Owner-defined custom employee fields (migration 201, owner Dec 8,
// 2026): definitions the owner creates himself, values per employee.
// ---------------------------------------------------------------------------
export interface CustomFieldRow {
  id: string;
  label: string;
  field_type: string;
  options: string[];
  sort_order: number;
}

export async function listCustomFields(client: PoolClient): Promise<CustomFieldRow[]> {
  const res = await client.query<CustomFieldRow>(
    `SELECT id, label, field_type, COALESCE(options, '[]'::jsonb) AS options, sort_order
       FROM employee_custom_fields
      WHERE is_active = true
      ORDER BY sort_order, label`,
  );
  return res.rows.map((r) => ({
    ...r,
    options: Array.isArray(r.options) ? (r.options as string[]) : [],
  }));
}

/** Upsert one employee's custom-field values (already validated by
 *  parseCustomValues in the route). An empty value deletes the row —
 *  a cleared field stores nothing. Runs inside the caller's
 *  transaction (the employees PUT passes its client). */
export async function saveCustomFieldValues(
  client: PoolClient,
  tenantId: string,
  userId: string,
  values: Record<string, string>,
): Promise<void> {
  for (const [fieldId, value] of Object.entries(values)) {
    if (value === "") {
      await client.query(
        `DELETE FROM employee_custom_field_values
          WHERE tenant_id = $1 AND user_id = $2 AND field_id = $3`,
        [tenantId, userId, fieldId],
      );
    } else {
      await client.query(
        `INSERT INTO employee_custom_field_values (tenant_id, user_id, field_id, value_text)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id, user_id, field_id) DO UPDATE SET
           value_text = EXCLUDED.value_text, updated_at = now()`,
        [tenantId, userId, fieldId, value],
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Salary computation — one employee, one period, from live records.
// ---------------------------------------------------------------------------
export interface SalaryLineComputation {
  user_id: string;
  days_present: number;
  days_absent: number; // written absent + auto absent + half-day fraction
  /** Of days_absent, the auto-absent part (past workdays with no
   *  record — owner Dec 8, 2026). 0 while advanced payroll is OFF. */
  auto_absent_days: number;
  days_leave: number;
  base_paisa: number;
  absence_deduction_paisa: number;
  advances_paisa: number;
  fines_paisa: number;
  bonuses_paisa: number;
  /** Staff pack (031): attributable paid sales in the period and the
   *  commission they earn at the profile's commission_percent. */
  commission_sales_paisa: number;
  commission_paisa: number;
  /** Staff pack (031): tracked-advance balance BEFORE this run, and
   *  the part this run deducts (the rest carries forward). */
  staff_advance_outstanding_paisa: number;
  staff_advance_deduction_paisa: number;
  /** Staff self orders (052): confirmed self-order balance BEFORE
   *  this run, and the part this run deducts AFTER the advance
   *  deduction has taken its share (the rest carries forward). */
  self_order_outstanding_paisa: number;
  self_order_deduction_paisa: number;
  /** Advanced payroll (191): worked + overtime hours from the
   *  month's clock in/out pairs, the overtime pay (per-employee tick
   *  only) and the refreshment pay (its own line, never in the
   *  base). All four are 0 while advanced payroll is OFF. */
  worked_hours: number;
  overtime_hours: number;
  overtime_paisa: number;
  refreshment_paisa: number;
  net_paisa: number;
}

export async function computeSalaryLine(
  client: PoolClient,
  userId: string,
  period: string,
): Promise<SalaryLineComputation | null> {
  const profile = await client.query<{
    monthly_salary_paisa: number;
    salary_basis_days: number;
    commission_percent: string | number;
    salary_type: string | null;
    daily_rate_paisa: number | null;
    duty_hours: string | number | null;
    break_minutes: number | null;
    overtime_enabled: boolean | null;
    refreshment_paisa: number | null;
    refreshment_mode: string | null;
    join_date: string | null;
    employment_status: string;
    created_date: string | null;
  }>(
    `SELECT p.monthly_salary_paisa, p.salary_basis_days, p.commission_percent,
            p.salary_type, p.daily_rate_paisa, p.duty_hours, p.break_minutes,
            p.overtime_enabled, p.refreshment_paisa, p.refreshment_mode,
            p.join_date::text AS join_date,
            COALESCE(p.employment_status, 'active') AS employment_status,
            (u.created_at AT TIME ZONE 'Asia/Karachi')::date::text AS created_date
       FROM employee_profiles p
       JOIN users u ON u.id = p.user_id
      WHERE p.user_id = $1`,
    [userId],
  );
  const p = profile.rows[0];
  if (!p) return null;
  // The month's day rows (not just counts): the counts feed the 011
  // core exactly as before, and the clock pairs feed the advanced
  // worked/overtime hours (191) when the tenant has them on.
  const attRows = await client.query<{
    status: string;
    work_date: string;
    clock_in_at: Date | string | null;
    clock_out_at: Date | string | null;
  }>(
    `SELECT status, work_date::text AS work_date, clock_in_at, clock_out_at
       FROM attendance_records
      WHERE user_id = $1 AND to_char(work_date, 'YYYY-MM') = $2`,
    [userId, period],
  );
  const byStatus = new Map<string, number>();
  for (const r of attRows.rows) {
    byStatus.set(r.status, (byStatus.get(r.status) ?? 0) + 1);
  }
  const present = byStatus.get("present") ?? 0;
  const half = byStatus.get("half") ?? 0;
  const writtenAbsent = byStatus.get("absent") ?? 0;
  const leave = byStatus.get("leave") ?? 0;
  // Auto-absent (owner Dec 8, 2026): past workdays with NO record
  // count as absent and deduct at the existing basis — the same
  // derivation the Employees list and Month Register show, so the
  // Payroll Run preview, the register and the list always agree.
  // Derived, never written: a correction / manual mark / approved
  // leave / late device punch creates a record and the day stops
  // being auto-absent; nothing is ever overwritten. Only with
  // advanced payroll ON (gate OFF = pre-191 figures byte-identical)
  // and only for active staff (record-only included — they carry a
  // profile like anyone else).
  const settings = await payrollSettingsOfSession(client);
  let autoAbsent = 0;
  if (settings.advanced_enabled && p.employment_status === "active") {
    const [y, mo] = period.split("-").map(Number);
    const leaveByUser = await approvedLeaveDatesByUser(client, period);
    autoAbsent = autoAbsentDates({
      year: y,
      month: mo,
      weeklyOffDay: settings.weekly_off_day,
      offDates: monthlyOffDates(y, mo, settings.monthly_off_days),
      approvedLeaveDates: leaveByUser.get(userId) ?? [],
      startDate: p.join_date ?? p.created_date,
      deriveMissing: true,
      todayYMD: await karachiTodayYMD(client),
      recordedDates: attRows.rows.map((r) => r.work_date),
    }).length;
  }
  const absent = writtenAbsent + autoAbsent;
  // The gross + absence core (072) — shared with the employee detail
  // view via lib/payroll-math.ts so sheet and popup never drift:
  // 'fixed' keeps the 011 rule exactly (base − round(base × absence /
  // basis)); 'per_day' accrues days worked × the daily rate and has
  // no absence deduction.
  const core = computeSalaryCore({
    salaryType: p.salary_type === "per_day" ? "per_day" : "fixed",
    monthlySalaryPaisa: num(p.monthly_salary_paisa),
    dailyRatePaisa: num(p.daily_rate_paisa),
    salaryBasisDays: num(p.salary_basis_days),
    presentDays: present,
    halfDays: half,
    absentDays: absent,
    leaveDays: leave,
  });
  const absentEquiv = core.days_absent;
  const base = core.base_paisa;
  const deduction = core.absence_deduction_paisa;
  const adj = await client.query<{ kind: string; total: number }>(
    `SELECT kind, COALESCE(sum(amount_paisa), 0)::int AS total
       FROM payroll_adjustments
      WHERE user_id = $1 AND period = $2
      GROUP BY kind`,
    [userId, period],
  );
  const byKind = new Map(adj.rows.map((r) => [r.kind, num(r.total)]));
  const advances = byKind.get("advance") ?? 0;
  const fines = byKind.get("fine") ?? 0;
  const bonuses = byKind.get("bonus") ?? 0;
  // Staff pack (031): commission on attributable sales, then the
  // tracked-advance deduction capped by the net it applies to.
  const commissionPercent = num(p.commission_percent);
  const commissionSales = await attributableSalesPaisa(client, userId, period);
  const commission = computeCommissionPaisa(commissionSales, commissionPercent);
  // Advanced payroll (191): worked/overtime hours from the month's
  // clock pairs, overtime pay (per-employee tick only) and the
  // refreshment line. ALL of it is 0 while the tenant's advanced
  // payroll is OFF — the line below is then the pre-191 line exactly.
  const advanced = settings.advanced_enabled;
  const dutyHours = num(p.duty_hours) || settings.duty_hours;
  const breakMinutes =
    p.break_minutes === null || p.break_minutes === undefined
      ? settings.break_minutes
      : num(p.break_minutes);
  let workedMinutes = 0;
  let overtimeMinutes = 0;
  if (advanced) {
    for (const r of attRows.rows) {
      if (r.status !== "present" && r.status !== "half") continue;
      const day = computeDayWork({
        clockInMs: r.clock_in_at ? new Date(r.clock_in_at).getTime() : null,
        clockOutMs: r.clock_out_at ? new Date(r.clock_out_at).getTime() : null,
        dutyHours,
        breakMinutes,
        overtimeEnabled: p.overtime_enabled === true,
      });
      workedMinutes += day.workedMinutes;
      overtimeMinutes += day.overtimeMinutes;
    }
  }
  const overtimePaisa = advanced
    ? computeOvertimePaisa({
        overtimeMinutes,
        salaryType: p.salary_type === "per_day" ? "per_day" : "fixed",
        monthlySalaryPaisa: num(p.monthly_salary_paisa),
        dailyRatePaisa: num(p.daily_rate_paisa),
        salaryBasisDays: num(p.salary_basis_days),
        dutyHours,
        multiplier: settings.ot_multiplier,
      })
    : 0;
  const refreshmentPaisa = advanced
    ? computeRefreshmentPaisa({
        mode: p.refreshment_mode === "monthly" ? "monthly" : "per_day",
        amountPaisa: num(p.refreshment_paisa),
        presentEquivDays: core.days_present,
      })
    : 0;
  const netBeforeAdvance =
    base - deduction - advances - fines + bonuses + commission + overtimePaisa + refreshmentPaisa;
  const outstanding = await outstandingAdvancePaisa(client, userId, period);
  // The instalment cap (owner default 25% of the monthly salary)
  // applies only with advanced payroll ON; OFF keeps the 031 rule.
  const trackedDeduction = advanced
    ? computeAdvanceDeductionCapped(outstanding, netBeforeAdvance, base, settings.advance_cap_percent)
    : computeAdvanceDeduction(outstanding, netBeforeAdvance);
  // Staff self orders (052): the same capped tracked-balance rule,
  // applied to what remains after the advance deduction.
  const netAfterAdvances = netBeforeAdvance - trackedDeduction;
  const selfOutstanding = await outstandingSelfOrderPaisa(client, userId, period);
  const selfDeduction = computeAdvanceDeduction(selfOutstanding, netAfterAdvances);
  return {
    user_id: userId,
    days_present: present + half * 0.5,
    days_absent: absentEquiv,
    auto_absent_days: autoAbsent,
    days_leave: leave,
    base_paisa: base,
    absence_deduction_paisa: deduction,
    advances_paisa: advances,
    fines_paisa: fines,
    bonuses_paisa: bonuses,
    commission_sales_paisa: commissionSales,
    commission_paisa: commission,
    staff_advance_outstanding_paisa: outstanding,
    staff_advance_deduction_paisa: trackedDeduction,
    self_order_outstanding_paisa: selfOutstanding,
    self_order_deduction_paisa: selfDeduction,
    worked_hours: Math.round((workedMinutes / 60) * 100) / 100,
    overtime_hours: Math.round((overtimeMinutes / 60) * 100) / 100,
    overtime_paisa: overtimePaisa,
    refreshment_paisa: refreshmentPaisa,
    net_paisa: netAfterAdvances - selfDeduction,
  };
}

// ---------------------------------------------------------------------------
// Employee detail view (072) — everything about ONE employee for the
// Payroll & HR popup, through the SAME computation as the sheet.
// ---------------------------------------------------------------------------
export interface EmployeeDetail {
  user_id: string;
  profile: Record<string, unknown> | null;
  salary: {
    salary_type: SalaryType;
    monthly_salary_paisa: number;
    daily_rate_paisa: number;
    salary_basis_days: number;
    /** One day's pay (paisa, paisa-hundredths precision for fixed). */
    per_day_paisa: number;
    commission_percent: number;
    leave_allowance_days: number | null;
    /** Advanced payroll (191): the employee's duty definition. */
    duty_hours: number;
    break_minutes: number;
    overtime_enabled: boolean;
    refreshment_paisa: number;
    refreshment_mode: RefreshmentMode;
  } | null;
  period: string;
  /** The month's figures: the FROZEN finalized line when the month
   *  is sealed, otherwise the live computeSalaryLine for the month
   *  to date. `finalized` says which. Null without a profile. */
  accrued: (SalaryLineComputation & { finalized: boolean }) | null;
  money: {
    /** Tracked-advance balance owed right now (carries forward). */
    advances_outstanding_paisa: number;
    /** Confirmed staff self-order dues owed right now (052). */
    self_order_outstanding_paisa: number;
    /** Bonus adjustments recorded for the current period. */
    bonuses_this_month_paisa: number;
  };
  leaves: {
    taken_this_month: number;
    taken_this_year: number;
    /** Yearly quota from the profile; null = not set. */
    allowance_days: number | null;
    /** allowance − taken this year; null when no allowance is set. */
    remaining_days: number | null;
  };
}

/** Assemble the detail view for one user of THIS tenant (RLS scopes
 *  every query, so another tenant's user id simply finds nothing and
 *  the caller answers 404). A user without an HR profile still gets
 *  the money/leaves blocks; salary + accrued stay null. */
export async function employeeDetail(
  client: PoolClient,
  userId: string,
): Promise<EmployeeDetail | null> {
  const rows = await client.query(
    `SELECT ${EMPLOYEE_COLUMNS}
       FROM users u
       LEFT JOIN roles r ON r.id = u.role_id
       LEFT JOIN employee_profiles p ON p.user_id = u.id
      WHERE u.id = $1`,
    [userId],
  );
  const row = rows.rows[0];
  if (!row) return null;
  const periodRes = await client.query<{ period: string; year: number }>(
    `SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM') AS period,
            extract(year FROM (now() AT TIME ZONE 'Asia/Karachi')::date)::int AS year`,
  );
  const period = String(periodRes.rows[0].period);
  const year = num(periodRes.rows[0].year);

  // Leave taken = 'leave' attendance days (the sheet's own truth —
  // approved leave writes these rows; 011).
  const leaveRes = await client.query<{ month_n: number; year_n: number }>(
    `SELECT count(*) FILTER (WHERE to_char(work_date, 'YYYY-MM') = $2)::int AS month_n,
            count(*)::int AS year_n
       FROM attendance_records
      WHERE user_id = $1 AND status = 'leave'
        AND work_date >= make_date($3, 1, 1)
        AND work_date < make_date($3 + 1, 1, 1)`,
    [userId, period, year],
  );
  const takenMonth = num(leaveRes.rows[0]?.month_n);
  const takenYear = num(leaveRes.rows[0]?.year_n);
  const allowance =
    row.leave_allowance_days === null || row.leave_allowance_days === undefined
      ? null
      : num(row.leave_allowance_days);

  const bonusRes = await client.query<{ total: number }>(
    `SELECT COALESCE(sum(amount_paisa), 0)::int AS total
       FROM payroll_adjustments
      WHERE user_id = $1 AND period = $2 AND kind = 'bonus'`,
    [userId, period],
  );

  const money = {
    advances_outstanding_paisa: await outstandingAdvancePaisa(client, userId),
    self_order_outstanding_paisa: await outstandingSelfOrderPaisa(client, userId),
    bonuses_this_month_paisa: num(bonusRes.rows[0]?.total),
  };

  let salary: EmployeeDetail["salary"] = null;
  let accrued: EmployeeDetail["accrued"] = null;
  if (row.profile_id) {
    const salaryType: SalaryType = row.salary_type === "per_day" ? "per_day" : "fixed";
    const monthly = num(row.monthly_salary_paisa);
    const dailyRate = num(row.daily_rate_paisa);
    const basis = num(row.salary_basis_days) || 30;
    salary = {
      salary_type: salaryType,
      monthly_salary_paisa: monthly,
      daily_rate_paisa: dailyRate,
      salary_basis_days: basis,
      per_day_paisa: perDayRatePaisa(salaryType, monthly, dailyRate, basis),
      commission_percent: num(row.commission_percent),
      leave_allowance_days: allowance,
      duty_hours: num(row.duty_hours) || 12,
      break_minutes:
        row.break_minutes === null || row.break_minutes === undefined
          ? 60
          : num(row.break_minutes),
      overtime_enabled: row.overtime_enabled === true,
      refreshment_paisa: num(row.refreshment_paisa),
      refreshment_mode: row.refreshment_mode === "monthly" ? "monthly" : "per_day",
    };
    // A finalized sheet froze this month's figures — show THOSE
    // (the live computation would keep moving with edits the sheet
    // no longer reflects); otherwise compute live, to date.
    const frozen = await client.query(
      `SELECT l.* FROM salary_sheet_lines l
         JOIN salary_sheets s ON s.id = l.sheet_id
        WHERE l.user_id = $1 AND s.period = $2 AND s.status = 'finalized'
        LIMIT 1`,
      [userId, period],
    );
    if (frozen.rows[0]) {
      const l = frozen.rows[0];
      accrued = {
        user_id: userId,
        days_present: num(l.days_present),
        days_absent: num(l.days_absent),
        auto_absent_days: num(l.auto_absent_days),
        days_leave: num(l.days_leave),
        base_paisa: num(l.base_paisa),
        absence_deduction_paisa: num(l.absence_deduction_paisa),
        advances_paisa: num(l.advances_paisa),
        fines_paisa: num(l.fines_paisa),
        bonuses_paisa: num(l.bonuses_paisa),
        commission_sales_paisa: num(l.commission_sales_paisa),
        commission_paisa: num(l.commission_paisa),
        staff_advance_outstanding_paisa: num(l.staff_advance_outstanding_paisa),
        staff_advance_deduction_paisa: num(l.staff_advance_deduction_paisa),
        self_order_outstanding_paisa: num(l.self_order_outstanding_paisa),
        self_order_deduction_paisa: num(l.self_order_deduction_paisa),
        worked_hours: num(l.worked_hours),
        overtime_hours: num(l.overtime_hours),
        overtime_paisa: num(l.overtime_paisa),
        refreshment_paisa: num(l.refreshment_paisa),
        net_paisa: num(l.net_paisa),
        finalized: true,
      };
    } else {
      const live = await computeSalaryLine(client, userId, period);
      accrued = live ? { ...live, finalized: false } : null;
    }
  }

  return {
    user_id: userId,
    profile: row,
    salary,
    period,
    accrued,
    money,
    leaves: {
      taken_this_month: takenMonth,
      taken_this_year: takenYear,
      allowance_days: allowance,
      remaining_days: allowance === null ? null : allowance - takenYear,
    },
  };
}

/** Map one salary_sheet_lines row (pg numerics arrive as strings) to
 *  the slip's figure shape — the same normalization fetchSalarySheet
 *  applies to sheet lines. */
function slipFiguresFromSheetLine(l: Record<string, unknown>): SlipFigures {
  return {
    days_present: num(l.days_present),
    days_absent: num(l.days_absent),
    days_leave: num(l.days_leave),
    base_paisa: num(l.base_paisa),
    absence_deduction_paisa: num(l.absence_deduction_paisa),
    advances_paisa: num(l.advances_paisa),
    fines_paisa: num(l.fines_paisa),
    bonuses_paisa: num(l.bonuses_paisa),
    commission_sales_paisa: num(l.commission_sales_paisa),
    commission_paisa: num(l.commission_paisa),
    staff_advance_outstanding_paisa: num(l.staff_advance_outstanding_paisa),
    staff_advance_deduction_paisa: num(l.staff_advance_deduction_paisa),
    self_order_outstanding_paisa: num(l.self_order_outstanding_paisa),
    self_order_deduction_paisa: num(l.self_order_deduction_paisa),
    worked_hours: num(l.worked_hours),
    overtime_hours: num(l.overtime_hours),
    overtime_paisa: num(l.overtime_paisa),
    refreshment_paisa: num(l.refreshment_paisa),
    net_paisa: num(l.net_paisa),
  };
}

// ---------------------------------------------------------------------------
// Salary slip — the printable per-employee document for one period.
// ---------------------------------------------------------------------------
export interface SalarySlipData {
  tenant_name: string;
  period: string;
  /** True when the figures are a finalized sheet's frozen line. */
  finalized: boolean;
  employee: {
    full_name: string;
    staff_code: string | null;
    role_name: string | null;
    designation: string | null;
    /** For the one-click WhatsApp slip share (191); null = no number
     *  on file, the share button hides. */
    phone: string | null;
  };
  salary: {
    salary_type: SalaryType;
    monthly_salary_paisa: number;
    daily_rate_paisa: number;
    salary_basis_days: number;
    /** One day's pay (paisa, paisa-hundredths precision for fixed). */
    per_day_paisa: number;
    commission_percent: number;
    /** Advanced payroll (191): the duty span + the tenant's weekly
     *  off, printed on the slip header. */
    duty_hours: number;
    weekly_off_day: string;
  };
  figures: SlipFigures;
}

/** Assemble one employee's salary slip for one period. The figures
 *  are THE sheet's own line, by the detail view's rule
 *  (pickSlipFigures): a finalized sheet's FROZEN line when the month
 *  is sealed, otherwise the live computeSalaryLine — there is no
 *  slip-specific math, so slip, popup and sheet can never disagree.
 *  Read-only: printing never finalizes, posts or settles anything.
 *  Null when the user is not this tenant's (RLS), has no HR profile,
 *  or has no computable line — the caller answers 404. */
export async function salarySlip(
  client: PoolClient,
  tenantId: string,
  userId: string,
  period: string,
): Promise<SalarySlipData | null> {
  const rows = await client.query(
    `SELECT ${EMPLOYEE_COLUMNS}
       FROM users u
       LEFT JOIN roles r ON r.id = u.role_id
       LEFT JOIN employee_profiles p ON p.user_id = u.id
      WHERE u.id = $1`,
    [userId],
  );
  const row = rows.rows[0];
  if (!row || !row.profile_id) return null;
  const tenant = await client.query<{ name: string }>(
    "SELECT name FROM tenants WHERE id = $1",
    [tenantId],
  );
  // A finalized sheet froze this month's figures — print THOSE (the
  // same query employeeDetail makes); otherwise compute live.
  const frozen = await client.query(
    `SELECT l.* FROM salary_sheet_lines l
       JOIN salary_sheets s ON s.id = l.sheet_id
      WHERE l.user_id = $1 AND s.period = $2 AND s.status = 'finalized'
      LIMIT 1`,
    [userId, period],
  );
  const frozenLine = frozen.rows[0]
    ? slipFiguresFromSheetLine(frozen.rows[0])
    : null;
  const liveLine = frozenLine
    ? null
    : await computeSalaryLine(client, userId, period);
  const picked = pickSlipFigures(frozenLine, liveLine);
  if (!picked) return null;
  const salaryType: SalaryType = row.salary_type === "per_day" ? "per_day" : "fixed";
  const monthly = num(row.monthly_salary_paisa);
  const dailyRate = num(row.daily_rate_paisa);
  const basis = num(row.salary_basis_days) || 30;
  const settings = await getPayrollSettings(client, tenantId);
  return {
    tenant_name: tenant.rows[0]?.name ?? "",
    period,
    finalized: picked.finalized,
    employee: {
      full_name: String(row.full_name ?? ""),
      staff_code: (row.staff_code as string | null) ?? null,
      role_name: (row.role_name as string | null) ?? null,
      designation: (row.designation as string | null) ?? null,
      phone: (row.phone as string | null) ?? null,
    },
    salary: {
      salary_type: salaryType,
      monthly_salary_paisa: monthly,
      daily_rate_paisa: dailyRate,
      salary_basis_days: basis,
      per_day_paisa: perDayRatePaisa(salaryType, monthly, dailyRate, basis),
      commission_percent: num(row.commission_percent),
      duty_hours: num(row.duty_hours) || settings.duty_hours,
      weekly_off_day: settings.weekly_off_day,
    },
    figures: picked.figures,
  };
}

export interface MyMoneyData {
  period: string;
  finalized: boolean;
  salary: {
    salary_type: SalaryType;
    monthly_salary_paisa: number;
    daily_rate_paisa: number;
    salary_basis_days: number;
    per_day_paisa: number;
    commission_percent: number;
  };
  view: MyMoneyAssembly;
}

/** The staff member's OWN money for one period — the data behind
 *  the "My Money" card on /account (owner order, Oct 22 2026).
 *  Figures are the salary sheet's own: pickSlipFigures over the
 *  frozen finalized line or the live computeSalaryLine, exactly
 *  as the slip picks them, so the member's view ties to the
 *  owner's sheet (and to his printed slip) to the paisa — no
 *  second maths anywhere. The itemisation then explains those
 *  figures: every adjustment row of the month (advance/fine/
 *  bonus, each with the note recorded against it), the absent
 *  dates behind an absence deduction, and WHICH tracked advances
 *  and self-orders this month's balance deductions repay — the
 *  finalized month's ACTUAL settlements when the sheet is
 *  sealed; while the month is live, the same FIFO projection
 *  finalizeSalarySheet will run (the shared allocateSettlement
 *  over the same open lists), so the estimate and the eventual
 *  frozen figures are built the same way.
 *  Self-scoping is structural: every query keys on the single
 *  userId passed in — the route passes the session's own. */
export async function myMoneyView(
  client: PoolClient,
  userId: string,
  period: string,
): Promise<MyMoneyData | null> {
  const rows = await client.query(
    `SELECT ${EMPLOYEE_COLUMNS}
       FROM users u
       LEFT JOIN roles r ON r.id = u.role_id
       LEFT JOIN employee_profiles p ON p.user_id = u.id
      WHERE u.id = $1`,
    [userId],
  );
  const row = rows.rows[0];
  if (!row || !row.profile_id) return null;

  const frozen = await client.query(
    `SELECT l.* FROM salary_sheet_lines l
       JOIN salary_sheets s ON s.id = l.sheet_id
      WHERE l.user_id = $1 AND s.period = $2 AND s.status = 'finalized'
      LIMIT 1`,
    [userId, period],
  );
  const frozenLine = frozen.rows[0]
    ? slipFiguresFromSheetLine(frozen.rows[0])
    : null;
  const liveLine = frozenLine
    ? null
    : await computeSalaryLine(client, userId, period);
  const picked = pickSlipFigures(frozenLine, liveLine);
  if (!picked) return null;
  const figures = picked.figures;
  const finalized = picked.finalized;

  const salaryType: SalaryType = row.salary_type === "per_day" ? "per_day" : "fixed";
  const monthly = num(row.monthly_salary_paisa);
  const dailyRate = num(row.daily_rate_paisa);
  const basis = num(row.salary_basis_days) || 30;
  const perDay = perDayRatePaisa(salaryType, monthly, dailyRate, basis);
  const commissionPercent = num(row.commission_percent);

  // The month's hand-entered items — the rows behind the
  // advances / fines / bonuses buckets, reasons included.
  const adjRes = await client.query<{
    kind: string;
    amount_paisa: number | string;
    note: string | null;
    d: string;
  }>(
    `SELECT kind, amount_paisa, note, created_at::date::text AS d
       FROM payroll_adjustments
      WHERE user_id = $1 AND period = $2
      ORDER BY created_at, id`,
    [userId, period],
  );
  const adjustments: MyMoneyAdjustment[] = adjRes.rows.map((a) => ({
    kind: a.kind as MyMoneyAdjustment["kind"],
    amount_paisa: num(a.amount_paisa),
    note: a.note ?? null,
    date: a.d,
  }));

  // The absent / half days behind the absence figures.
  const absRes = await client.query<{ d: string; status: string }>(
    `SELECT work_date::text AS d, status
       FROM attendance_records
      WHERE user_id = $1 AND to_char(work_date, 'YYYY-MM') = $2
        AND status IN ('absent', 'half')
      ORDER BY work_date`,
    [userId, period],
  );
  const absentDates = absRes.rows.map((r) => ({
    date: r.d,
    half: r.status === "half",
  }));

  let advanceParts: MyMoneyAdvancePart[] = [];
  let selfOrderParts: MyMoneySelfOrderPart[] = [];
  if (finalized) {
    // The month is sealed: read what finalize actually settled,
    // per advance / per order. "Was outstanding" = the balance
    // before THIS month's settlement ran (later months' further
    // settlements don't rewrite this month's story).
    const advRes = await client.query<{
      given_on: string;
      note: string | null;
      deducted: number | string;
      outstanding: number | string;
    }>(
      `SELECT a.given_on::text AS given_on, a.note,
              s.amount_paisa AS deducted,
              (a.amount_paisa - COALESCE(earlier.settled, 0))::bigint AS outstanding
         FROM staff_advance_settlements s
         JOIN staff_advances a ON a.id = s.advance_id
         JOIN salary_sheet_lines l ON l.id = s.sheet_line_id
         JOIN salary_sheets sh ON sh.id = l.sheet_id
         LEFT JOIN (
           SELECT s2.advance_id, sum(s2.amount_paisa) AS settled
             FROM staff_advance_settlements s2
             JOIN salary_sheet_lines l2 ON l2.id = s2.sheet_line_id
             JOIN salary_sheets sh2 ON sh2.id = l2.sheet_id
            WHERE sh2.period < $2 AND sh2.status = 'finalized'
            GROUP BY s2.advance_id
         ) earlier ON earlier.advance_id = a.id
        WHERE l.user_id = $1 AND sh.period = $2 AND sh.status = 'finalized'
        ORDER BY a.given_on, a.created_at, a.id`,
      [userId, period],
    );
    advanceParts = advRes.rows.map((r) => ({
      given_on: r.given_on,
      note: r.note ?? null,
      outstanding_paisa: num(r.outstanding),
      deducted_paisa: num(r.deducted),
    }));
    const soRes = await client.query<{
      order_number: number | string;
      d: string;
      deducted: number | string;
      outstanding: number | string;
    }>(
      `SELECT o.order_number, o.created_at::date::text AS d,
              s.amount_paisa AS deducted,
              (o.grand_total_paisa - COALESCE(earlier.settled, 0))::bigint AS outstanding
         FROM staff_self_order_settlements s
         JOIN orders o ON o.id = s.order_id
         JOIN salary_sheet_lines l ON l.id = s.sheet_line_id
         JOIN salary_sheets sh ON sh.id = l.sheet_id
         LEFT JOIN (
           SELECT s2.order_id, sum(s2.amount_paisa) AS settled
             FROM staff_self_order_settlements s2
             JOIN salary_sheet_lines l2 ON l2.id = s2.sheet_line_id
             JOIN salary_sheets sh2 ON sh2.id = l2.sheet_id
            WHERE sh2.period < $2 AND sh2.status = 'finalized'
            GROUP BY s2.order_id
         ) earlier ON earlier.order_id = o.id
        WHERE l.user_id = $1 AND sh.period = $2 AND sh.status = 'finalized'
        ORDER BY o.created_at, o.id`,
      [userId, period],
    );
    selfOrderParts = soRes.rows.map((r) => ({
      order_number: num(r.order_number),
      order_date: r.d,
      outstanding_paisa: num(r.outstanding),
      deducted_paisa: num(r.deducted),
    }));
  } else {
    // Live month: project the deduction over the open balances
    // with the engine's own FIFO allocator — the same split
    // finalizeSalarySheet will write when the month closes. The
    // open lists are the same month-bounded sets the sheet itself
    // draws from (Audit v2 #17), so the projection can never show
    // a later month's due as this month's deduction.
    if (figures.staff_advance_deduction_paisa > 0) {
      const open = await openAdvancesFifo(client, userId, period);
      const parts = allocateSettlement(open, figures.staff_advance_deduction_paisa);
      if (parts.length > 0) {
        const det = await client.query<{ id: string; given_on: string; note: string | null }>(
          `SELECT id, given_on::text AS given_on, note
             FROM staff_advances WHERE id = ANY($1::uuid[])`,
          [parts.map((p) => p.advance_id)],
        );
        const detById = new Map(det.rows.map((r) => [r.id, r]));
        const openById = new Map(open.map((o) => [o.id, o.outstanding_paisa]));
        advanceParts = parts.map((p) => ({
          given_on: detById.get(p.advance_id)?.given_on ?? "",
          note: detById.get(p.advance_id)?.note ?? null,
          outstanding_paisa: openById.get(p.advance_id) ?? 0,
          deducted_paisa: p.amount_paisa,
        }));
      }
    }
    if (figures.self_order_deduction_paisa > 0) {
      const open = await openSelfOrderBalancesFifo(client, userId, period);
      const parts = allocateSettlement(open, figures.self_order_deduction_paisa);
      if (parts.length > 0) {
        const det = await client.query<{ id: string; order_number: number | string; d: string }>(
          `SELECT id, order_number, created_at::date::text AS d
             FROM orders WHERE id = ANY($1::uuid[])`,
          [parts.map((p) => p.advance_id)],
        );
        const detById = new Map(det.rows.map((r) => [r.id, r]));
        const openById = new Map(open.map((o) => [o.id, o.outstanding_paisa]));
        selfOrderParts = parts.map((p) => ({
          order_number: num(detById.get(p.advance_id)?.order_number),
          order_date: detById.get(p.advance_id)?.d ?? "",
          outstanding_paisa: openById.get(p.advance_id) ?? 0,
          deducted_paisa: p.amount_paisa,
        }));
      }
    }
  }

  const view = assembleMyMoney({
    salaryType,
    perDayPaisa: perDay,
    commissionPercent,
    figures,
    adjustments,
    absentDates,
    advanceParts,
    selfOrderParts,
  });
  return {
    period,
    finalized,
    salary: {
      salary_type: salaryType,
      monthly_salary_paisa: monthly,
      daily_rate_paisa: dailyRate,
      salary_basis_days: basis,
      per_day_paisa: perDay,
      commission_percent: commissionPercent,
    },
    view,
  };
}

/** Generate (or regenerate) a DRAFT sheet: every ACTIVE employee with a
 *  profile gets a line, computed from the records as they stand now. A
 *  finalized sheet for the same scope is never touched — regenerating
 *  then is a 409, because finalized means frozen. */
export async function generateSalarySheet(
  client: PoolClient,
  session: SessionClaims,
  period: string,
  branchId: string | null,
): Promise<Record<string, unknown> | ApiFailure> {
  const finalized = await client.query(
    `SELECT id FROM salary_sheets
      WHERE period = $1 AND status = 'finalized'
        AND COALESCE(branch_id, '00000000-0000-0000-0000-000000000000'::uuid)
          = COALESCE($2::uuid, '00000000-0000-0000-0000-000000000000'::uuid)`,
    [period, branchId],
  );
  if ((finalized.rowCount ?? 0) > 0) {
    return fail(409, {
      error: `The salary sheet for ${period} is already finalized — its figures are frozen`,
      code: "SHEET_FINALIZED",
    });
  }
  let sheet = await client.query<{ id: string }>(
    `SELECT id FROM salary_sheets
      WHERE period = $1 AND status = 'draft'
        AND COALESCE(branch_id, '00000000-0000-0000-0000-000000000000'::uuid)
          = COALESCE($2::uuid, '00000000-0000-0000-0000-000000000000'::uuid)`,
    [period, branchId],
  );
  let sheetId: string;
  if (sheet.rows[0]) {
    sheetId = sheet.rows[0].id;
    await client.query("DELETE FROM salary_sheet_lines WHERE sheet_id = $1", [sheetId]);
  } else {
    const created = await client.query<{ id: string }>(
      `INSERT INTO salary_sheets (tenant_id, branch_id, period, status, created_by)
       VALUES ($1,$2,$3,'draft',$4) RETURNING id`,
      [session.tenantId, branchId, period, session.userId],
    );
    sheetId = created.rows[0].id;
  }
  const employees = await client.query<{ user_id: string }>(
    `SELECT user_id FROM employee_profiles
      WHERE employment_status = 'active'
      ORDER BY user_id`,
  );
  let total = 0;
  for (const e of employees.rows) {
    const line = await computeSalaryLine(client, e.user_id, period);
    if (!line) continue;
    total += line.net_paisa;
    await client.query(
      `INSERT INTO salary_sheet_lines
         (tenant_id, sheet_id, user_id, days_present, days_absent, days_leave,
          base_paisa, absence_deduction_paisa, advances_paisa, fines_paisa,
          bonuses_paisa, net_paisa, commission_sales_paisa, commission_paisa,
          staff_advance_outstanding_paisa, staff_advance_deduction_paisa,
          self_order_outstanding_paisa, self_order_deduction_paisa,
          worked_hours, overtime_hours, overtime_paisa, refreshment_paisa,
          auto_absent_days)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)`,
      [
        session.tenantId, sheetId, line.user_id, line.days_present,
        line.days_absent, line.days_leave, line.base_paisa,
        line.absence_deduction_paisa, line.advances_paisa, line.fines_paisa,
        line.bonuses_paisa, line.net_paisa, line.commission_sales_paisa,
        line.commission_paisa, line.staff_advance_outstanding_paisa,
        line.staff_advance_deduction_paisa,
        line.self_order_outstanding_paisa, line.self_order_deduction_paisa,
        line.worked_hours, line.overtime_hours, line.overtime_paisa,
        line.refreshment_paisa, line.auto_absent_days,
      ],
    );
  }
  await client.query(
    "UPDATE salary_sheets SET total_net_paisa = $2, updated_at = now() WHERE id = $1",
    [sheetId, total],
  );
  await audit(client, session, "payroll.sheet_generate", "salary_sheet", sheetId, {
    period, branch_id: branchId, total_net_paisa: total,
    employees: employees.rowCount,
  });
  return (await fetchSalarySheet(client, sheetId)) ?? { id: sheetId };
}

export async function fetchSalarySheet(client: PoolClient, sheetId: string) {
  const head = await client.query(
    `SELECT s.*, b.name AS branch_name, u.full_name AS finalized_by_name
       FROM salary_sheets s
       LEFT JOIN branches b ON b.id = s.branch_id
       LEFT JOIN users u ON u.id = s.finalized_by
      WHERE s.id = $1`,
    [sheetId],
  );
  if (!head.rows[0]) return null;
  const lines = await client.query(
    `SELECT l.*, u.full_name, u.staff_code
       FROM salary_sheet_lines l
       JOIN users u ON u.id = l.user_id
      WHERE l.sheet_id = $1
      ORDER BY u.full_name`,
    [sheetId],
  );
  // numeric day counts arrive as strings from pg — normalize to numbers.
  const normLines = lines.rows.map((l) => ({
    ...l,
    days_present: num(l.days_present),
    days_absent: num(l.days_absent),
    auto_absent_days: num(l.auto_absent_days),
    days_leave: num(l.days_leave),
    // Staff pack (031) bigint columns arrive as strings too.
    commission_sales_paisa: num(l.commission_sales_paisa),
    commission_paisa: num(l.commission_paisa),
    staff_advance_outstanding_paisa: num(l.staff_advance_outstanding_paisa),
    staff_advance_deduction_paisa: num(l.staff_advance_deduction_paisa),
    // Staff self orders (052) — same treatment.
    self_order_outstanding_paisa: num(l.self_order_outstanding_paisa),
    self_order_deduction_paisa: num(l.self_order_deduction_paisa),
    // Advanced payroll (191) numeric hours arrive as strings too.
    worked_hours: num(l.worked_hours),
    overtime_hours: num(l.overtime_hours),
    overtime_paisa: num(l.overtime_paisa),
    refreshment_paisa: num(l.refreshment_paisa),
  }));
  return { ...head.rows[0], lines: normLines };
}

/** Finalize a draft sheet: supervisor password, period-open, tracked
 *  advances reconciled + settled (031) and confirmed staff self
 *  orders reconciled + settled after them (052), freeze + post ONE journal
 *  entry for the sheet's net total (Dr Salary Expense 5300 / Cr
 *  Salary Payable 2040). The journal entry, the settlements and the
 *  freeze commit together or not at all. */
export async function finalizeSalarySheet(
  client: PoolClient,
  session: SessionClaims,
  sheetId: string,
  password: string | null,
): Promise<Record<string, unknown> | ApiFailure> {
  const sheet = await fetchSalarySheet(client, sheetId);
  if (!sheet) return fail(404, { error: "Salary sheet not found" });
  if (sheet.status === "finalized") {
    return fail(409, {
      error: "This salary sheet is already finalized",
      code: "SHEET_FINALIZED",
    });
  }
  if (!password) {
    return fail(402, {
      error: "Finalizing a salary sheet requires the supervisor password",
      code: "APPROVAL_REQUIRED",
    });
  }
  const approver = await verifySupervisorPassword(client, password);
  if (!approver) return fail(401, { error: "Incorrect supervisor password" });
  const period = String(sheet.period);
  const closed = await assertPeriodOpen(
    client,
    (sheet.branch_id as string | null) ?? null,
    periodEnd(period),
  );
  if (closed) return closed;
  // Staff pack (031): reconcile each line's tracked-advance deduction
  // against the outstanding balance DUE BY THIS SHEET'S MONTH before
  // anything posts — the month rule (Audit v2 #17): a due from a
  // later month is invisible to this sheet even at finalize time,
  // and an advance recorded (or settled by another scope's sheet)
  // between generate and finalize must not make this sheet
  // over-deduct, and a draft settles nothing until this moment.
  // Settlements are written oldest-first; an advance flips to
  // 'settled' when its settlements reach its full amount, and
  // whatever a line's net cannot absorb simply stays outstanding
  // for the next run.
  let total = 0;
  let settledTotal = 0;
  let selfSettledTotal = 0;
  // Advanced payroll (191): the instalment cap reconciles here too —
  // the same capped rule computeSalaryLine ran, against the line's
  // stored gross. OFF keeps the 031 uncapped rule exactly.
  const settings = await payrollSettingsOfSession(client);
  const lines = (sheet.lines ?? []) as Record<string, unknown>[];
  for (const line of lines) {
    const lineId = String(line.id);
    const userId = String(line.user_id);
    // Rebuild the line's net from its stored parts, then re-apply
    // both tracked-balance deductions against CURRENT balances, in
    // the sheet's fixed order: advances first, self orders after.
    const netBefore =
      num(line.net_paisa) +
      num(line.staff_advance_deduction_paisa) +
      num(line.self_order_deduction_paisa);
    const outstanding = await outstandingAdvancePaisa(client, userId, period);
    const deduction = settings.advanced_enabled
      ? computeAdvanceDeductionCapped(
          outstanding, netBefore, num(line.base_paisa), settings.advance_cap_percent,
        )
      : computeAdvanceDeduction(outstanding, netBefore);
    const netAfterAdvances = netBefore - deduction;
    const selfOutstanding = await outstandingSelfOrderPaisa(client, userId, period);
    const selfDeduction = computeAdvanceDeduction(selfOutstanding, netAfterAdvances);
    const net = netAfterAdvances - selfDeduction;
    if (
      deduction !== num(line.staff_advance_deduction_paisa) ||
      outstanding !== num(line.staff_advance_outstanding_paisa) ||
      selfDeduction !== num(line.self_order_deduction_paisa) ||
      selfOutstanding !== num(line.self_order_outstanding_paisa) ||
      net !== num(line.net_paisa)
    ) {
      await client.query(
        `UPDATE salary_sheet_lines
            SET staff_advance_outstanding_paisa = $2,
                staff_advance_deduction_paisa = $3,
                self_order_outstanding_paisa = $4,
                self_order_deduction_paisa = $5,
                net_paisa = $6
          WHERE id = $1`,
        [lineId, outstanding, deduction, selfOutstanding, selfDeduction, net],
      );
    }
    total += net;
    if (deduction > 0) {
      const open = await openAdvancesFifo(client, userId, period);
      for (const part of allocateSettlement(open, deduction)) {
        await client.query(
          `INSERT INTO staff_advance_settlements
             (tenant_id, advance_id, sheet_id, sheet_line_id, amount_paisa)
           VALUES ($1,$2,$3,$4,$5)`,
          [session.tenantId, part.advance_id, sheetId, lineId, part.amount_paisa],
        );
        settledTotal += part.amount_paisa;
        await client.query(
          `UPDATE staff_advances a
              SET status = 'settled', updated_at = now()
            WHERE a.id = $1
              AND a.amount_paisa <= (
                SELECT COALESCE(sum(amount_paisa), 0)
                  FROM staff_advance_settlements
                 WHERE advance_id = $1)`,
          [part.advance_id],
        );
      }
    }
    if (selfDeduction > 0) {
      // allocateSettlement is the shared FIFO allocator (031): it
      // returns parts keyed `advance_id` — here each part's id is a
      // self ORDER id from openSelfOrderBalancesFifo.
      const openOrders = await openSelfOrderBalancesFifo(client, userId, period);
      for (const part of allocateSettlement(openOrders, selfDeduction)) {
        await client.query(
          `INSERT INTO staff_self_order_settlements
             (tenant_id, order_id, sheet_id, sheet_line_id, amount_paisa)
           VALUES ($1,$2,$3,$4,$5)`,
          [session.tenantId, part.advance_id, sheetId, lineId, part.amount_paisa],
        );
        selfSettledTotal += part.amount_paisa;
      }
    }
  }
  if (total !== num(sheet.total_net_paisa)) {
    await client.query(
      "UPDATE salary_sheets SET total_net_paisa = $2, updated_at = now() WHERE id = $1",
      [sheetId, total],
    );
  }
  await ensureChartOfAccounts(client, session.tenantId);
  let entryId: string | null = null;
  if (total !== 0) {
    const entry = await insertJournalEntry(client, session, {
      branchId: (sheet.branch_id as string | null) ?? null,
      entryDate: periodEnd(period),
      source: "payroll",
      sourceRef: sheetId,
      memo: `Salary sheet ${period} — ${sheet.lines.length} employees`,
      lines: [
        { code: "5300", debit: total, credit: 0 },
        { code: "2040", debit: 0, credit: total },
      ],
    });
    if (isFailure(entry)) return entry;
    entryId = entry.id as string;
  }
  await client.query(
    `UPDATE salary_sheets
        SET status = 'finalized', finalized_by = $2, finalized_at = now(),
            journal_entry_id = $3, updated_at = now()
      WHERE id = $1`,
    [sheetId, approver.userId, entryId],
  );
  await audit(client, session, "payroll.sheet_finalize", "salary_sheet", sheetId, {
    period, total_net_paisa: total, journal_entry_id: entryId,
    approved_by: approver.userId, approved_by_name: approver.fullName,
    staff_advances_settled_paisa: settledTotal,
    staff_self_orders_settled_paisa: selfSettledTotal,
  });
  return (await fetchSalarySheet(client, sheetId)) ?? { id: sheetId };
}

/** Is this employee's month sealed by a finalized sheet? (Adjustments
 *  into a sealed month are refused — the sheet's figures are frozen.) */
export async function isEmployeeMonthFinalized(
  client: PoolClient,
  userId: string,
  period: string,
): Promise<boolean> {
  const res = await client.query(
    `SELECT 1 FROM salary_sheet_lines l
       JOIN salary_sheets s ON s.id = l.sheet_id
      WHERE l.user_id = $1 AND s.period = $2 AND s.status = 'finalized'
      LIMIT 1`,
    [userId, period],
  );
  return (res.rowCount ?? 0) > 0;
}

// ---------------------------------------------------------------------------
// Advanced payroll (191): till punching, regularization, month register.
// ---------------------------------------------------------------------------

export interface PunchResult {
  record: {
    id: string;
    work_date: string;
    clock_in_at: string | null;
    clock_out_at: string | null;
    status: string;
  };
  action: "in" | "out";
  full_name: string;
  staff_code: string | null;
}

/** Punch ONE staff member in or out for TODAY (Karachi) from the
 *  till — the manager/cashier flow (owner default 4: "at the till by
 *  cashier/manager (with PIN)"). The supervisor password is the gate (the
 *  finalize pattern): any signed-in session may call, but only a
 *  valid owner/supervisor password punches, and the approver is named in
 *  the audit log. `action` omitted = toggle (scan the employee's
 *  barcode card: first scan IN, second scan OUT). The day rules
 *  mirror the self clock route exactly: a manager-marked absent/leave
 *  day is never silently overwritten; double-in / double-out are
 *  loud refusals. */
export async function punchAttendance(
  client: PoolClient,
  session: SessionClaims,
  input: { userId: string; action?: "in" | "out" | null; password: string | null },
): Promise<PunchResult | ApiFailure> {
  if (!input.password) {
    return fail(402, {
      error: "Punching for a staff member requires the supervisor password",
      code: "APPROVAL_REQUIRED",
    });
  }
  const approver = await verifySupervisorPassword(client, input.password);
  if (!approver) return fail(401, { error: "Incorrect supervisor password" });
  // Record-only staff (email NULL + role NULL) are is_active=false by
  // design — they have no login to switch on — but their attendance
  // is exactly what payroll needs, so they punch like anyone else
  // while their HR record is active. A Left record never punches.
  const user = await client.query<{ full_name: string; staff_code: string | null; branch_id: string | null }>(
    `SELECT u.full_name, u.staff_code, u.branch_id
       FROM users u LEFT JOIN employee_profiles p ON p.user_id = u.id
      WHERE u.id = $1
        AND (u.is_active OR (u.email IS NULL AND u.role_id IS NULL))
        AND COALESCE(p.employment_status, 'active') = 'active'`,
    [input.userId],
  );
  if (!user.rows[0]) return fail(404, { error: "Staff member not found" });
  const today = await client.query<{ d: string }>(
    "SELECT (now() AT TIME ZONE 'Asia/Karachi')::date::text AS d",
  );
  const workDate = today.rows[0].d;
  const existing = await client.query(
    `SELECT id, status, clock_in_at, clock_out_at
       FROM attendance_records
      WHERE user_id = $1 AND work_date = $2::date`,
    [input.userId, workDate],
  );
  const row = existing.rows[0];
  const action: "in" | "out" =
    input.action ?? (row?.clock_in_at && !row?.clock_out_at ? "out" : "in");
  if (action === "in") {
    if (row?.clock_in_at) {
      return fail(400, {
        error: `${user.rows[0].full_name} is already punched in for today`,
        code: "ALREADY_CLOCKED_IN",
      });
    }
    if (row && (row.status === "absent" || row.status === "leave")) {
      return fail(400, {
        error: `Today is marked ${row.status} for ${user.rows[0].full_name} — correct the day first (Month Register)`,
        code: "DAY_MARKED",
      });
    }
    const res = await client.query(
      `INSERT INTO attendance_records
         (tenant_id, user_id, branch_id, work_date, clock_in_at, status, marked_by)
       VALUES ($1,$2,$3,$4::date, now(), 'present', $5)
       ON CONFLICT (tenant_id, user_id, work_date) DO UPDATE SET
         clock_in_at = now(), status = 'present', marked_by = EXCLUDED.marked_by,
         updated_at = now()
       RETURNING id, work_date::text AS work_date, clock_in_at, clock_out_at, status`,
      [session.tenantId, input.userId, user.rows[0].branch_id, workDate, approver.userId],
    );
    await audit(client, session, "payroll.punch_in", "user", input.userId, {
      work_date: workDate, approved_by: approver.userId, approved_by_name: approver.fullName,
    });
    return {
      record: res.rows[0],
      action,
      full_name: user.rows[0].full_name,
      staff_code: user.rows[0].staff_code,
    };
  }
  if (!row?.clock_in_at) {
    return fail(400, {
      error: `${user.rows[0].full_name} is not punched in today`,
      code: "NOT_CLOCKED_IN",
    });
  }
  if (row.clock_out_at) {
    return fail(400, {
      error: `${user.rows[0].full_name} has already punched out for today`,
      code: "ALREADY_CLOCKED_OUT",
    });
  }
  const res = await client.query(
    `UPDATE attendance_records
        SET clock_out_at = now(), marked_by = $2, updated_at = now()
      WHERE id = $1
      RETURNING id, work_date::text AS work_date, clock_in_at, clock_out_at, status`,
    [row.id, approver.userId],
  );
  await audit(client, session, "payroll.punch_out", "user", input.userId, {
    work_date: workDate, approved_by: approver.userId, approved_by_name: approver.fullName,
  });
  return {
    record: res.rows[0],
    action,
    full_name: user.rows[0].full_name,
    staff_code: user.rows[0].staff_code,
  };
}

/** Regularize one staff-day (191, research M12): a manager fixes a
 *  missed/wrong punch or status WITH a reason and the supervisor
 *  PIN. Only the provided fields change; the row is stamped
 *  source='correction' + corrected_at (051) so the device feed never
 *  overwrites it, and the audit log keeps before/after + reason. */
export async function regularizeAttendance(
  client: PoolClient,
  session: SessionClaims,
  input: {
    userId: string;
    workDate: string;
    status?: string | null;
    clockInAt?: string | null;
    clockOutAt?: string | null;
    reason: string;
    password: string | null;
  },
): Promise<Record<string, unknown> | ApiFailure> {
  if (!input.password) {
    return fail(402, {
      error: "Correcting attendance requires the supervisor password",
      code: "APPROVAL_REQUIRED",
    });
  }
  const approver = await verifySupervisorPassword(client, input.password);
  if (!approver) return fail(401, { error: "Incorrect supervisor password" });
  const user = await client.query("SELECT id FROM users WHERE id = $1", [input.userId]);
  if (user.rowCount === 0) return fail(404, { error: "Staff member not found" });
  const before = await client.query(
    `SELECT status, clock_in_at, clock_out_at, source
       FROM attendance_records
      WHERE user_id = $1 AND work_date = $2::date`,
    [input.userId, input.workDate],
  );
  const prev = before.rows[0] as
    | { status: string; clock_in_at: string | null; clock_out_at: string | null; source: string }
    | undefined;
  const status = input.status ?? prev?.status ?? "present";
  const clockIn = input.clockInAt !== undefined ? input.clockInAt : prev?.clock_in_at ?? null;
  const clockOut = input.clockOutAt !== undefined ? input.clockOutAt : prev?.clock_out_at ?? null;
  const res = await client.query(
    `INSERT INTO attendance_records
       (tenant_id, user_id, work_date, status, clock_in_at, clock_out_at,
        note, marked_by, source, corrected_at)
     VALUES ($1,$2,$3::date,$4,$5,$6,$7,$8,'correction', now())
     ON CONFLICT (tenant_id, user_id, work_date) DO UPDATE SET
       status = EXCLUDED.status,
       clock_in_at = EXCLUDED.clock_in_at,
       clock_out_at = EXCLUDED.clock_out_at,
       note = EXCLUDED.note,
       marked_by = EXCLUDED.marked_by,
       source = 'correction',
       corrected_at = now(),
       updated_at = now()
     RETURNING id, work_date::text AS work_date, status, clock_in_at, clock_out_at, source`,
    [
      session.tenantId, input.userId, input.workDate, status,
      clockIn, clockOut, input.reason, approver.userId,
    ],
  );
  await audit(client, session, "payroll.attendance_regularize", "user", input.userId, {
    work_date: input.workDate,
    reason: input.reason,
    approved_by: approver.userId,
    approved_by_name: approver.fullName,
    before: prev
      ? { status: prev.status, clock_in_at: prev.clock_in_at, clock_out_at: prev.clock_out_at, source: prev.source }
      : null,
    after: { status, clock_in_at: clockIn, clock_out_at: clockOut },
  });
  return res.rows[0];
}

// ---------------------------------------------------------------------------
// Month register (191) — staff × days grid with per-day codes, worked
// + overtime hours, and per-employee totals. Codes: P present, L late
// (past duty start + grace; no fine), H half, A absent, AA auto
// absent (past workday, no record — derived, never written), LV
// leave, OFF weekly off, "" unmarked. A present day missing one
// punch carries incomplete = "OUT missing" / "IN missing".
// ---------------------------------------------------------------------------
export interface RegisterDay {
  date: string;
  code: string;
  status: string | null;
  auto_absent: boolean;
  incomplete: string | null;
  clock_in_at: string | null;
  clock_out_at: string | null;
  worked_minutes: number;
  overtime_minutes: number;
  late: boolean;
  source: string | null;
  note: string | null;
}

export interface RegisterEmployee {
  user_id: string;
  full_name: string;
  staff_code: string | null;
  designation: string | null;
  duty_hours: number;
  overtime_enabled: boolean;
  days: RegisterDay[];
  totals: {
    present: number;
    late: number;
    half: number;
    absent: number; // written absent + auto absent
    auto_absent: number;
    incomplete: number;
    leave: number;
    off: number;
    worked_hours: number;
    overtime_hours: number;
  };
}

const WEEKDAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

export async function payrollRegister(
  client: PoolClient,
  month: string,
): Promise<{ month: string; days_in_month: number; weekly_off_day: string; monthly_off_days: number[]; employees: RegisterEmployee[] }> {
  const settings = await payrollSettingsOfSession(client);
  const daysInMonth = MONTH_DAYS(month);
  const [y, m] = month.split("-").map(Number);
  const dates: string[] = [];
  for (let d = 1; d <= daysInMonth; d++) {
    dates.push(`${month}-${String(d).padStart(2, "0")}`);
  }
  // Off day (210): the weekly off weekday — "none" means no weekly
  // off — or one of the tenant's monthly off days (31 = month end).
  const offDateSet = new Set(monthlyOffDates(y, m, settings.monthly_off_days));
  const isOff = (date: string) => {
    const day = Number(date.slice(8, 10));
    return isOffDay({
      weeklyOffDay: settings.weekly_off_day,
      monthlyOffDays: settings.monthly_off_days,
      weekdayName: WEEKDAY_NAMES[new Date(Date.UTC(y, m - 1, day)).getUTCDay()],
      dayOfMonth: day,
      daysInMonth,
    });
  };
  const startMinutes = dutyStartMinutesOfDay(settings.duty_start_time);
  const todayYMD = await karachiTodayYMD(client);
  const leaveByUser = await approvedLeaveDatesByUser(client, month);

  const emps = await client.query<{
    user_id: string;
    full_name: string;
    staff_code: string | null;
    designation: string | null;
    duty_hours: string | number | null;
    break_minutes: number | null;
    overtime_enabled: boolean | null;
    join_date: string | null;
    created_date: string | null;
  }>(
    `SELECT u.id AS user_id, u.full_name, u.staff_code, p.designation,
            p.duty_hours, p.break_minutes, p.overtime_enabled,
            p.join_date::text AS join_date,
            (u.created_at AT TIME ZONE 'Asia/Karachi')::date::text AS created_date
       FROM users u
       LEFT JOIN employee_profiles p ON p.user_id = u.id
      WHERE (u.is_active OR (u.email IS NULL AND u.role_id IS NULL))
        AND COALESCE(p.employment_status, 'active') = 'active'
      ORDER BY u.full_name`,
  );
  const recs = await client.query<{
    user_id: string;
    work_date: string;
    status: string;
    clock_in_at: Date | string | null;
    clock_out_at: Date | string | null;
    source: string | null;
    note: string | null;
  }>(
    `SELECT user_id, work_date::text AS work_date, status,
            clock_in_at, clock_out_at, source, note
       FROM attendance_records
      WHERE to_char(work_date, 'YYYY-MM') = $1`,
    [month],
  );
  const byUserDate = new Map<string, (typeof recs.rows)[number]>();
  for (const r of recs.rows) byUserDate.set(`${r.user_id}|${r.work_date}`, r);

  const employees: RegisterEmployee[] = emps.rows.map((e) => {
    const dutyHours = num(e.duty_hours) || settings.duty_hours;
    const breakMinutes =
      e.break_minutes === null || e.break_minutes === undefined
        ? settings.break_minutes
        : num(e.break_minutes);
    const otOn = e.overtime_enabled === true;
    const totals = {
      present: 0, late: 0, half: 0, absent: 0, auto_absent: 0,
      incomplete: 0, leave: 0, off: 0,
      worked_hours: 0, overtime_hours: 0,
    };
    // Auto-absent derivation — the same one the salary sheet
    // deducts (advanced payroll ON only; register rows here are
    // already active staff, record-only included).
    const autoDates = new Set(
      settings.advanced_enabled
        ? autoAbsentDates({
            year: y,
            month: m,
            weeklyOffDay: settings.weekly_off_day,
            offDates: [...offDateSet],
            approvedLeaveDates: leaveByUser.get(e.user_id) ?? [],
            startDate: e.join_date ?? e.created_date,
            deriveMissing: true,
            todayYMD,
            recordedDates: dates.filter((d) => byUserDate.has(`${e.user_id}|${d}`)),
          })
        : [],
    );
    let workedTotal = 0;
    let overtimeTotal = 0;
    const days: RegisterDay[] = dates.map((date) => {
      const r = byUserDate.get(`${e.user_id}|${date}`);
      const clockIn = r?.clock_in_at ? new Date(r.clock_in_at) : null;
      const clockOut = r?.clock_out_at ? new Date(r.clock_out_at) : null;
      const late = isLateArrival({
        clockInMinutesOfDay: clockIn ? karachiMinutesOfDay(clockIn) : null,
        dutyStartMinutes: startMinutes,
        graceMinutes: settings.late_grace_minutes,
      });
      const work = computeDayWork({
        clockInMs: clockIn ? clockIn.getTime() : null,
        clockOutMs: clockOut ? clockOut.getTime() : null,
        dutyHours,
        breakMinutes,
        overtimeEnabled: otOn,
      });
      const autoAbsent = autoDates.has(date);
      const code = registerDayCode({
        status: r?.status ?? null,
        late,
        isWeeklyOff: isOff(date),
        autoAbsent,
      });
      const incomplete = incompleteDayLabel({
        status: r?.status ?? null,
        hasClockIn: clockIn !== null,
        hasClockOut: clockOut !== null,
        isPastDay: date < todayYMD,
      });
      if (code === "P" || code === "L") totals.present += 1;
      if (code === "L") totals.late += 1;
      if (code === "H") totals.half += 1;
      if (code === "A" || code === "AA") totals.absent += 1;
      if (code === "AA") totals.auto_absent += 1;
      if (incomplete) totals.incomplete += 1;
      if (code === "LV") totals.leave += 1;
      if (code === "OFF") totals.off += 1;
      workedTotal += work.workedMinutes;
      overtimeTotal += work.overtimeMinutes;
      return {
        date,
        code,
        status: r?.status ?? null,
        auto_absent: autoAbsent,
        incomplete,
        clock_in_at: clockIn ? clockIn.toISOString() : null,
        clock_out_at: clockOut ? clockOut.toISOString() : null,
        worked_minutes: work.workedMinutes,
        overtime_minutes: work.overtimeMinutes,
        late,
        source: r?.source ?? null,
        note: r?.note ?? null,
      };
    });
    totals.worked_hours = Math.round((workedTotal / 60) * 100) / 100;
    totals.overtime_hours = Math.round((overtimeTotal / 60) * 100) / 100;
    return {
      user_id: e.user_id,
      full_name: e.full_name,
      staff_code: e.staff_code,
      designation: e.designation,
      duty_hours: dutyHours,
      overtime_enabled: otOn,
      days,
      totals,
    };
  });
  return {
    month,
    days_in_month: daysInMonth,
    weekly_off_day: settings.weekly_off_day,
    monthly_off_days: settings.monthly_off_days,
    employees,
  };
}

// ---------------------------------------------------------------------------
// Attendance summary per employee for the Employees list (owner Dec 8,
// 2026): Present / Absent / Leave (+ Half / Late) for the given month,
// from the single attendance_records source — manual punches and
// fingerprint punches write the same rows, so nothing is ever
// double-counted. `month` defaults to the current Karachi month.
// The counts reuse the register's day codes via
// summarizeAttendanceMonth, so list and register agree exactly.
// ---------------------------------------------------------------------------
export type EmployeeAttendanceSummary = AttendanceMonthSummary;

export async function employeeAttendanceSummaries(
  client: PoolClient,
  month?: string | null,
): Promise<{ month: string; summaries: Record<string, EmployeeAttendanceSummary> }> {
  const settings = await payrollSettingsOfSession(client);
  const today = await client.query<{ d: string }>(
    `SELECT (now() AT TIME ZONE 'Asia/Karachi')::date::text AS d`,
  );
  const todayYMD = today.rows[0]?.d ?? "";
  const m = month && /^\d{4}-\d{2}$/.test(month) ? month : todayYMD.slice(0, 7);
  const [y, mo] = m.split("-").map(Number);
  const startMinutes = dutyStartMinutesOfDay(settings.duty_start_time);
  const emps = await client.query<{
    user_id: string;
    join_date: string | null;
    created_date: string | null;
    employment_status: string;
  }>(
    `SELECT u.id AS user_id, p.join_date::text AS join_date,
            (u.created_at AT TIME ZONE 'Asia/Karachi')::date::text AS created_date,
            COALESCE(p.employment_status, 'active') AS employment_status
       FROM users u LEFT JOIN employee_profiles p ON p.user_id = u.id`,
  );
  const recs = await client.query<{
    user_id: string;
    work_date: string;
    status: string;
    clock_in_at: Date | string | null;
  }>(
    `SELECT user_id, work_date::text AS work_date, status, clock_in_at
       FROM attendance_records WHERE to_char(work_date, 'YYYY-MM') = $1`,
    [m],
  );
  const byUser = new Map<
    string,
    { date: string; status: string | null; clockInMinutes: number | null }[]
  >();
  for (const r of recs.rows) {
    const arr = byUser.get(r.user_id) ?? [];
    const clockIn = r.clock_in_at ? new Date(r.clock_in_at) : null;
    arr.push({
      date: r.work_date,
      status: r.status,
      clockInMinutes: clockIn ? karachiMinutesOfDay(clockIn) : null,
    });
    byUser.set(r.user_id, arr);
  }
  const leaveByUser = await approvedLeaveDatesByUser(client, m);
  const summaries: Record<string, EmployeeAttendanceSummary> = {};
  for (const e of emps.rows) {
    summaries[e.user_id] = summarizeAttendanceMonth({
      year: y,
      month: mo,
      weeklyOffDay: settings.weekly_off_day,
      offDates: monthlyOffDates(y, mo, settings.monthly_off_days),
      dutyStartMinutes: startMinutes,
      graceMinutes: settings.late_grace_minutes,
      startDate: e.join_date ?? e.created_date,
      // Auto-absent is part of advanced payroll: gate OFF derives
      // nothing, exactly like the salary sheet and the register.
      deriveMissing: settings.advanced_enabled && e.employment_status === "active",
      todayYMD,
      days: byUser.get(e.user_id) ?? [],
      approvedLeaveDates: leaveByUser.get(e.user_id) ?? [],
    });
  }
  return { month: m, summaries };
}

// ---------------------------------------------------------------------------
// Staff pack (031): commission view + Payroll & HR overview.
// ---------------------------------------------------------------------------

export interface CommissionRow {
  user_id: string;
  full_name: string;
  staff_code: string | null;
  role_name: string | null;
  commission_percent: number;
  sales_paisa: number;
  commission_paisa: number;
}

/** Per-staff commission for a period: every user with an employee
 *  profile, plus anyone else with attributable sales in the period
 *  (e.g. a cashier whose profile was never filled in — their sales are
 *  real even if their percent is still the 0% default). Commission is
 *  computed by the SAME computeCommissionPaisa + attributableSalesPaisa
 *  pair the salary sheet uses, so this view and a generated sheet can
 *  never disagree. */
export async function commissionForPeriod(
  client: PoolClient,
  period: string,
): Promise<CommissionRow[]> {
  const day = tradingDayOf("o.created_at");
  const res = await client.query<{
    user_id: string;
    full_name: string;
    staff_code: string | null;
    role_name: string | null;
    commission_percent: string | number;
    sales: string | number;
  }>(
    `SELECT u.id AS user_id, u.full_name, u.staff_code, r.name AS role_name,
            COALESCE(p.commission_percent, 0) AS commission_percent,
            COALESCE(s.sales, 0)::bigint AS sales
       FROM users u
       LEFT JOIN roles r ON r.id = u.role_id
       LEFT JOIN employee_profiles p ON p.user_id = u.id
       LEFT JOIN (
         SELECT o.created_by AS uid, sum(o.grand_total_paisa) AS sales
           FROM orders o
          WHERE o.status = 'paid'
            AND ${day} >= ($1 || '-01')::date
            AND ${day} < (($1 || '-01')::date + interval '1 month')::date
          GROUP BY o.created_by
       ) s ON s.uid = u.id
      WHERE p.id IS NOT NULL OR COALESCE(s.sales, 0) > 0
      ORDER BY sales DESC, u.full_name`,
    [period],
  );
  return res.rows.map((r) => {
    const sales = num(r.sales);
    const percent = num(r.commission_percent);
    return {
      user_id: r.user_id,
      full_name: r.full_name,
      staff_code: r.staff_code,
      role_name: r.role_name,
      commission_percent: percent,
      sales_paisa: sales,
      commission_paisa: computeCommissionPaisa(sales, percent),
    };
  });
}

export interface PayrollOverview {
  period: string;
  workforce: number;
  present_today: number;
  on_leave_today: number;
  absent_today: number;
  /** Net payroll for the current month: FINALIZED sheets only — the
   *  money actually committed. Draft totals ride along separately so
   *  the UI can show "draft pending" without dressing it up as paid. */
  net_payroll_finalized_paisa: number;
  net_payroll_draft_paisa: number;
}

/** The Payroll & HR landing header figures. "Today" is the Karachi
 *  calendar day; present counts present + half (a half day is a
 *  presence); on-leave counts a 'leave' attendance row OR an approved
 *  leave request covering today (the two agree once a request is
 *  decided — the union keeps the header truthful for both). */
export async function payrollOverview(
  client: PoolClient,
): Promise<PayrollOverview> {
  const res = await client.query<{
    period: string;
    workforce: number;
    present_today: number;
    on_leave_today: number;
    absent_today: number;
    finalized: string | number;
    draft: string | number;
  }>(
    `WITH today AS (
       SELECT (now() AT TIME ZONE 'Asia/Karachi')::date AS d,
              to_char((now() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM') AS period
     )
     SELECT
       (SELECT period FROM today) AS period,
       (SELECT count(*)::int FROM users u
          LEFT JOIN employee_profiles p ON p.user_id = u.id
         WHERE (u.is_active OR (u.email IS NULL AND u.role_id IS NULL))
           AND COALESCE(p.employment_status, 'active') = 'active') AS workforce,
       (SELECT count(DISTINCT user_id)::int FROM attendance_records
         WHERE work_date = (SELECT d FROM today)
           AND status IN ('present', 'half')) AS present_today,
       (SELECT count(*)::int FROM (
          SELECT user_id FROM attendance_records
           WHERE work_date = (SELECT d FROM today) AND status = 'leave'
          UNION
          SELECT user_id FROM leave_requests
           WHERE status = 'approved'
             AND from_date <= (SELECT d FROM today)
             AND to_date >= (SELECT d FROM today)
        ) x) AS on_leave_today,
       (SELECT count(DISTINCT user_id)::int FROM attendance_records
         WHERE work_date = (SELECT d FROM today)
           AND status = 'absent') AS absent_today,
       (SELECT COALESCE(sum(total_net_paisa), 0)::bigint FROM salary_sheets
         WHERE period = (SELECT period FROM today)
           AND status = 'finalized') AS finalized,
       (SELECT COALESCE(sum(total_net_paisa), 0)::bigint FROM salary_sheets
         WHERE period = (SELECT period FROM today)
           AND status = 'draft') AS draft`,
  );
  const row = res.rows[0];
  return {
    period: row.period,
    workforce: num(row.workforce),
    present_today: num(row.present_today),
    on_leave_today: num(row.on_leave_today),
    absent_today: num(row.absent_today),
    net_payroll_finalized_paisa: num(row.finalized),
    net_payroll_draft_paisa: num(row.draft),
  };
}

export { periodOf };
