// Staff-pack payroll arithmetic (migration 031) — pure, dependency-
// free helpers so the exact paisa rules are unit-testable with plain
// `node --test` (lib/payroll.test.ts) without a database or the app
// module graph. lib/payroll.ts re-exports these and is the only
// caller; keep ALL commission / tracked-advance math here so the
// salary sheet, the finalize reconciliation and the Commission view
// can never drift apart.

/** How much of a tracked-advance balance a run may deduct: the whole
 *  balance when the net can absorb it, otherwise only what the net
 *  holds — never more than the net, never below zero. The remainder
 *  stays outstanding and carries forward to the next run. */
export function computeAdvanceDeduction(
  outstandingPaisa: number,
  netBeforeAdvancePaisa: number,
): number {
  return Math.min(
    Math.max(Math.trunc(outstandingPaisa), 0),
    Math.max(Math.trunc(netBeforeAdvancePaisa), 0),
  );
}

/** Commission on attributable sales: round(sales × percent / 100),
 *  half-up like every other payroll rounding. Zero sales or a 0%
 *  setting (the default — commission OFF) yields exactly 0. */
export function computeCommissionPaisa(
  salesPaisa: number,
  percent: number,
): number {
  if (!(salesPaisa > 0) || !(percent > 0)) return 0;
  return Math.round((salesPaisa * percent) / 100);
}

/** Whether a tracked advance may still be edited or deleted
 *  (Accounting Dashboard build — advances adjustability). An advance
 *  becomes HISTORY the moment a FINALIZED salary sheet has settled
 *  any part of it: staff_advance_settlements rows exist only after
 *  finalize, so settled > 0 is the exact lock condition. A locked
 *  advance is never silently edited or deleted — corrections ride a
 *  new advance/adjustment in the next open period. An advance that
 *  has only appeared on DRAFT sheets has no settlements and stays
 *  fully adjustable; the next finalize recomputes from live rows. */
export function advanceIsLocked(settledPaisa: number): boolean {
  return Math.trunc(settledPaisa) > 0;
}

/** Salary arrangement of an HR profile (072): a fixed monthly salary
 *  or a per-day wage. Existing profiles are all 'fixed'. */
export type SalaryType = "fixed" | "per_day";

export interface SalaryCoreInput {
  salaryType: SalaryType;
  /** Fixed monthly base (paisa). Meaningful for 'fixed'. */
  monthlySalaryPaisa: number;
  /** Per-day wage (paisa). Meaningful for 'per_day'. */
  dailyRatePaisa: number;
  /** Denominator of the fixed absence deduction (default 30). */
  salaryBasisDays: number;
  presentDays: number;
  halfDays: number;
  absentDays: number;
  leaveDays: number;
}

export interface SalaryCore {
  /** Presence as the sheet reports it: present + 0.5 × half. */
  days_present: number;
  /** Absence as the sheet reports it: absent + 0.5 × half. */
  days_absent: number;
  days_leave: number;
  /** The line's gross: the monthly base for 'fixed'; days worked ×
   *  daily rate for 'per_day'. */
  base_paisa: number;
  /** 'fixed': round(base × absence / basis) — the 011 rule, leave
   *  never counts. 'per_day': always 0 — an absent day earns nothing,
   *  there is nothing to deduct from. */
  absence_deduction_paisa: number;
}

/** The gross + absence-deduction heart of a salary line — THE one
 *  computation both the salary sheet (lib/payroll.ts
 *  computeSalaryLine) and the employee detail view use, so the popup
 *  and the sheet can never disagree. Adjustments, commission and the
 *  tracked-balance deductions compose on top of this core unchanged
 *  for both types.
 *
 *  LEAVE RULE (from the 011 leaves model): leave_requests carries no
 *  paid/unpaid flag and an approved leave writes plain 'leave'
 *  attendance rows — leave is never an absence and never deducts from
 *  a fixed salary. No leave day is marked "paid" anywhere in the
 *  data, so for a per-day employee a leave day is not a worked day
 *  and adds nothing to the gross (it is still reported in
 *  days_leave). */
export function computeSalaryCore(input: SalaryCoreInput): SalaryCore {
  const presentEquiv = input.presentDays + input.halfDays * 0.5;
  const absentEquiv = input.absentDays + input.halfDays * 0.5;
  if (input.salaryType === "per_day") {
    return {
      days_present: presentEquiv,
      days_absent: absentEquiv,
      days_leave: input.leaveDays,
      base_paisa: Math.round(presentEquiv * Math.max(0, Math.trunc(input.dailyRatePaisa))),
      absence_deduction_paisa: 0,
    };
  }
  const base = Math.max(0, Math.trunc(input.monthlySalaryPaisa));
  const basis = Math.max(1, Math.trunc(input.salaryBasisDays) || 30);
  return {
    days_present: presentEquiv,
    days_absent: absentEquiv,
    days_leave: input.leaveDays,
    base_paisa: base,
    absence_deduction_paisa: Math.round((base * absentEquiv) / basis),
  };
}

/** One day's pay, for display: a per-day employee's rate itself; a
 *  fixed employee's monthly base ÷ basis days. Returned in paisa with
 *  paisa-hundredths precision (66666.67) so the UI can show the figure
 *  to the paisa (Rs 666.67) instead of a silently rounded rupee. */
export function perDayRatePaisa(
  salaryType: SalaryType,
  monthlySalaryPaisa: number,
  dailyRatePaisa: number,
  salaryBasisDays: number,
): number {
  if (salaryType === "per_day") return Math.max(0, Math.trunc(dailyRatePaisa));
  const basis = Math.max(1, Math.trunc(salaryBasisDays) || 30);
  return Math.round((Math.max(0, Math.trunc(monthlySalaryPaisa)) / basis) * 100) / 100;
}

// ---------------------------------------------------------------------------
// Advanced payroll (191, T10) — duty / overtime / refreshment / advance
// cap. Owner defaults (Dec 2, 2026): duty = 12h in-to-out INCLUDING a
// 1h break; overtime beyond that at 1x; refreshment per present day;
// late grace 15 min, NO fine; weekly off Friday; advance recovery in
// instalments capped at 25% of the monthly salary per run.
//
// Every helper here is OFF by construction until the tenant enables
// advanced payroll AND (for overtime) the employee's tick is ON — with
// the defaults untouched the sheet math is byte-identical to the 011
// rule above. lib/payroll.ts is the only caller (plus the register).
// ---------------------------------------------------------------------------

export type RefreshmentMode = "monthly" | "per_day";

/** One day's worked + overtime minutes from its clock pair.
 *  worked = span (last OUT − first IN) − break, never below 0.
 *  overtime = the part of the SPAN beyond the duty span
 *  (duty_hours × 60) — algebraically worked − (duty − break), the
 *  break cancels out, so OT starts exactly when the in-to-out span
 *  passes the duty span. A day missing either punch contributes 0
 *  worked / 0 overtime (the register shows the gap; a manager
 *  regularization supplies the missing punch). Times are epoch
 *  milliseconds — timezone-free. */
export function computeDayWork(input: {
  clockInMs: number | null;
  clockOutMs: number | null;
  dutyHours: number;
  breakMinutes: number;
  overtimeEnabled: boolean;
}): { workedMinutes: number; overtimeMinutes: number } {
  const { clockInMs, clockOutMs } = input;
  if (clockInMs === null || clockOutMs === null || !(clockOutMs > clockInMs)) {
    return { workedMinutes: 0, overtimeMinutes: 0 };
  }
  const spanMinutes = Math.floor((clockOutMs - clockInMs) / 60_000);
  const breakMinutes = Math.max(0, Math.trunc(input.breakMinutes) || 0);
  const workedMinutes = Math.max(0, spanMinutes - breakMinutes);
  const dutyMinutes = Math.round((Number(input.dutyHours) || 0) * 60);
  const overtimeMinutes =
    input.overtimeEnabled && dutyMinutes > 0
      ? Math.max(0, spanMinutes - dutyMinutes)
      : 0;
  return { workedMinutes, overtimeMinutes };
}

/** Overtime pay for the month, paisa-exact with ONE rounding at the
 *  end: OT hours × (monthly ÷ basis days ÷ duty hours) × multiplier.
 *  Per-day employees: the daily rate replaces monthly ÷ basis
 *  (hourly = daily rate ÷ duty hours). Zero OT minutes, a zero
 *  salary, or a non-positive duty/multiplier pays exactly 0. */
export function computeOvertimePaisa(input: {
  overtimeMinutes: number;
  salaryType: SalaryType;
  monthlySalaryPaisa: number;
  dailyRatePaisa: number;
  salaryBasisDays: number;
  dutyHours: number;
  multiplier: number;
}): number {
  const minutes = Math.max(0, Math.trunc(input.overtimeMinutes) || 0);
  const dutyHours = Number(input.dutyHours) || 0;
  const multiplier = Number(input.multiplier) || 0;
  if (minutes <= 0 || dutyHours <= 0 || multiplier <= 0) return 0;
  if (input.salaryType === "per_day") {
    const daily = Math.max(0, Math.trunc(input.dailyRatePaisa) || 0);
    if (daily <= 0) return 0;
    return Math.round((minutes * daily * multiplier) / (dutyHours * 60));
  }
  const monthly = Math.max(0, Math.trunc(input.monthlySalaryPaisa) || 0);
  if (monthly <= 0) return 0;
  const basis = Math.max(1, Math.trunc(input.salaryBasisDays) || 30);
  return Math.round((minutes * monthly * multiplier) / (basis * dutyHours * 60));
}

/** Refreshment pay for the month. 'per_day' pays the amount for each
 *  present-equivalent day (present + 0.5 × half — the sheet's own
 *  presence measure); 'monthly' pays the flat amount once. A zero
 *  amount (the default) pays exactly 0 in both modes. */
export function computeRefreshmentPaisa(input: {
  mode: RefreshmentMode;
  amountPaisa: number;
  presentEquivDays: number;
}): number {
  const amount = Math.max(0, Math.trunc(input.amountPaisa) || 0);
  if (amount <= 0) return 0;
  if (input.mode === "monthly") return amount;
  const days = Math.max(0, Number(input.presentEquivDays) || 0);
  return Math.round(amount * days);
}

/** The tracked-advance deduction with the owner's instalment cap
 *  (191): never more than capPercent of the line's gross
 *  (base_paisa — the monthly salary for fixed staff, the month's
 *  earned gross for per-day staff) in one run. capPercent >= 100
 *  reproduces computeAdvanceDeduction exactly (today's behaviour —
 *  the advanced-off path never calls this). The remainder stays
 *  outstanding and carries forward, as before. */
export function computeAdvanceDeductionCapped(
  outstandingPaisa: number,
  netBeforeAdvancePaisa: number,
  capReferencePaisa: number,
  capPercent: number,
): number {
  const pct = Math.min(100, Math.max(0, Math.trunc(capPercent) || 0));
  const cap = Math.round((Math.max(0, Math.trunc(capReferencePaisa) || 0) * pct) / 100);
  return Math.min(
    Math.max(Math.trunc(outstandingPaisa) || 0, 0),
    Math.max(Math.trunc(netBeforeAdvancePaisa) || 0, 0),
    cap,
  );
}

/** Minutes since midnight for an 'HH:MM' duty-start setting, or null
 *  when the value is not a valid 24h time. */
export function dutyStartMinutesOfDay(startTime: string | null | undefined): number | null {
  if (typeof startTime !== "string") return null;
  const m = /^(\d{2}):(\d{2})$/.exec(startTime);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

/** Late = clocked in (Karachi minutes-of-day) after duty start +
 *  grace. No fine ever attaches (owner default) — the register only
 *  flags it. A missing start or clock-in is never late. */
export function isLateArrival(input: {
  clockInMinutesOfDay: number | null;
  dutyStartMinutes: number | null;
  graceMinutes: number;
}): boolean {
  if (input.clockInMinutesOfDay === null || input.dutyStartMinutes === null) return false;
  const grace = Math.max(0, Math.trunc(input.graceMinutes) || 0);
  return input.clockInMinutesOfDay > input.dutyStartMinutes + grace;
}

/** The month-register cell code for one staff-day (191):
 *  'P' present, 'L' late (present but past grace), 'H' half,
 *  'A' absent (written), 'AA' auto absent (past workday, no record
 *  at all — owner Dec 8, 2026), 'LV' on leave, 'OFF' weekly off
 *  (no record), '' no record. A present day on the weekly off still
 *  reads P/L — working the off day is real work, never hidden. */
export type RegisterDayCode = "P" | "L" | "H" | "A" | "AA" | "LV" | "OFF" | "";

/** Whether one calendar day is an off day (210): the tenant's
 *  weekly off weekday — "none" means there is no weekly off — OR
 *  one of the tenant's monthly off days (day-of-month numbers 1-31;
 *  31 means the LAST day of the month, so the default month-end off
 *  lands on Feb 28/29 and on the 30th in short months; any other
 *  day that does not exist in the month simply never matches).
 *  Off days read OFF in the register when unmarked and never count
 *  as absent or auto-absent; a present day on an off day still
 *  reads P/L — working the off day is real work, never hidden. */
export function isOffDay(input: {
  weeklyOffDay: string;
  monthlyOffDays: readonly number[];
  weekdayName: string;
  dayOfMonth: number;
  daysInMonth?: number;
}): boolean {
  if (input.monthlyOffDays.includes(input.dayOfMonth)) return true;
  if (
    input.monthlyOffDays.includes(31) &&
    input.daysInMonth !== undefined &&
    input.dayOfMonth === input.daysInMonth
  ) {
    return true;
  }
  return input.weeklyOffDay !== "none" && input.weekdayName === input.weeklyOffDay;
}

/** The concrete YYYY-MM-DD dates of one month's monthly off days
 *  (210) — the offDates hook autoAbsentDates and
 *  summarizeAttendanceMonth already accept, so monthly offs skip
 *  auto-absent and its deduction everywhere. 31 resolves to the
 *  month's last day (Feb 28/29, short-month 30th). */
export function monthlyOffDates(
  year: number,
  month: number, // 1-12
  monthlyOffDays: readonly number[],
): string[] {
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const days = new Set<number>();
  for (const d of cleanMonthlyOffDays([...monthlyOffDays])) {
    days.add(d === 31 ? daysInMonth : d);
  }
  return [...days]
    .filter((d) => d >= 1 && d <= daysInMonth)
    .sort((a, b) => a - b)
    .map((d) => `${year}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`);
}

/** The month's monthly-off days, cleaned: whole days 1-31 only,
 *  unique, ascending. Anything else (bad values, nulls) is dropped;
 *  an empty or missing list means no monthly offs. */
export function cleanMonthlyOffDays(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const days = new Set<number>();
  for (const v of value) {
    const n = typeof v === "number" ? Math.trunc(v) : NaN;
    if (Number.isFinite(n) && n >= 1 && n <= 31) days.add(n);
  }
  return [...days].sort((a, b) => a - b);
}

export function registerDayCode(input: {
  status: string | null;
  late: boolean;
  isWeeklyOff: boolean;
  autoAbsent?: boolean;
}): RegisterDayCode {
  switch (input.status) {
    case "present":
      return input.late ? "L" : "P";
    case "half":
      return "H";
    case "absent":
      return "A";
    case "leave":
      return "LV";
    default:
      if (input.autoAbsent) return "AA";
      return input.isWeeklyOff ? "OFF" : "";
  }
}

/** A present day missing one punch is PRESENT but incomplete —
 *  never auto-absent (the person came to work). IN only on a PAST
 *  day = "OUT missing" (today's IN-only is just still at work);
 *  OUT only = "IN missing". Worked/OT stay 0 for such days
 *  (computeDayWork) until a manager correction supplies the punch. */
export function incompleteDayLabel(input: {
  status: string | null;
  hasClockIn: boolean;
  hasClockOut: boolean;
  isPastDay: boolean;
}): "OUT missing" | "IN missing" | null {
  if (input.status !== "present" && input.status !== "half") return null;
  if (input.hasClockIn && !input.hasClockOut && input.isPastDay) return "OUT missing";
  if (!input.hasClockIn && input.hasClockOut) return "IN missing";
  return null;
}

export interface AttendanceMonthDay {
  date: string; // YYYY-MM-DD
  status: string | null; // 'present' | 'absent' | 'leave' | 'half' | null (no record)
  clockInMinutes: number | null; // Karachi minutes-of-day, null when no clock-in
}

export interface AttendanceMonthSummary {
  present: number;
  absent: number;
  /** Of `absent`, how many are auto-absent (past workdays with no
   *  record at all) rather than a written 'absent' row. */
  autoAbsent: number;
  leave: number;
  half: number;
  late: number;
  off: number;
}

/** Auto-absent dates for one employee-month (owner Dec 8, 2026 —
 *  "absent par auto salary deduction"): past workdays with NO
 *  attendance record at all. This is a DERIVATION, never a written
 *  row — so precedence is automatic and total: a correction, a
 *  manual mark, approved leave, or a late-arriving device punch
 *  creates a record and the day stops being auto-absent; nothing is
 *  ever overwritten. Skipped: weekly-off days ('none' = no weekly
 *  off, for the payroll-off-options train), extra off dates (the
 *  monthly-off hook for that train), approved-leave dates, today
 *  and future days (the day is not over / has not happened), and
 *  days before the employee's start (join date, else the day the
 *  record was created). Left/inactive staff derive nothing
 *  (deriveMissing false — we do not know when they stopped). */
export function autoAbsentDates(input: {
  year: number;
  month: number; // 1-12
  weeklyOffDay: string; // lowercase weekday name, or 'none'
  offDates?: readonly string[]; // extra off days (monthly off), YYYY-MM-DD
  approvedLeaveDates?: readonly string[]; // YYYY-MM-DD
  startDate: string | null;
  deriveMissing: boolean;
  todayYMD: string; // Karachi today, YYYY-MM-DD
  recordedDates: readonly string[]; // dates that already have a record
}): string[] {
  if (!input.deriveMissing) return [];
  const recorded = new Set(input.recordedDates);
  const off = new Set(input.offDates ?? []);
  const leave = new Set(input.approvedLeaveDates ?? []);
  const weeklyOff = input.weeklyOffDay.toLowerCase();
  const daysInMonth = new Date(Date.UTC(input.year, input.month, 0)).getUTCDate();
  const out: string[] = [];
  for (let d = 1; d <= daysInMonth; d++) {
    const date = `${input.year}-${String(input.month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    if (date >= input.todayYMD) continue; // today + future never auto-absent
    if (input.startDate !== null && date < input.startDate) continue;
    if (recorded.has(date) || off.has(date) || leave.has(date)) continue;
    const weekday =
      WEEKDAY_NAMES_MATH[new Date(Date.UTC(input.year, input.month - 1, d)).getUTCDay()];
    if (weeklyOff !== "none" && weekday === weeklyOff) continue;
    out.push(date);
  }
  return out;
}

const WEEKDAY_NAMES_MATH = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** Attendance summary for one employee for one month (owner Dec 8,
 *  2026 — the Employees list shows Present / Absent / Leave per
 *  person). Counts come from the SAME day codes as the month register
 *  (registerDayCode + isLateArrival), so list and register can never
 *  drift. Absent = written 'absent' rows PLUS past workdays with no
 *  record at all — the same derivation the fingerprint auto-absent
 *  pass will write as rows (research §4.3), so the number stays
 *  identical when that train lands and no day is ever double-counted.
 *  A missing day counts only when it is a workday (not the weekly
 *  off), already past (strictly before today), and on/after the
 *  employee's start date (join date, else the day the record was
 *  created). Today never counts as absent — the day is not over.
 *  Left/inactive staff get written rows only (deriveMissing false):
 *  we do not know when they stopped working, so no absence is
 *  invented for them. */
export function summarizeAttendanceMonth(input: {
  year: number;
  month: number; // 1-12
  weeklyOffDay: string; // lowercase weekday name, e.g. 'friday'
  dutyStartMinutes: number | null;
  graceMinutes: number;
  startDate: string | null; // YYYY-MM-DD, first day the person could be absent
  deriveMissing: boolean;
  todayYMD: string; // Karachi today, YYYY-MM-DD
  days: AttendanceMonthDay[];
  approvedLeaveDates?: readonly string[];
  offDates?: readonly string[];
}): AttendanceMonthSummary {
  const daysInMonth = new Date(Date.UTC(input.year, input.month, 0)).getUTCDate();
  const byDate = new Map(input.days.map((d) => [d.date, d]));
  const extraOff = new Set(input.offDates ?? []);
  let present = 0;
  let absent = 0;
  let leave = 0;
  let half = 0;
  let late = 0;
  let off = 0;
  for (let d = 1; d <= daysInMonth; d++) {
    const date = `${input.year}-${String(input.month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    const rec = byDate.get(date);
    const isOff =
      (input.weeklyOffDay.toLowerCase() !== "none" &&
        WEEKDAY_NAMES_MATH[new Date(Date.UTC(input.year, input.month - 1, d)).getUTCDay()] ===
          input.weeklyOffDay.toLowerCase()) ||
      extraOff.has(date);
    const isLate = isLateArrival({
      clockInMinutesOfDay: rec?.clockInMinutes ?? null,
      dutyStartMinutes: input.dutyStartMinutes,
      graceMinutes: input.graceMinutes,
    });
    const code = registerDayCode({ status: rec?.status ?? null, late: isLate, isWeeklyOff: isOff });
    if (code === "P" || code === "L") present += 1;
    if (code === "L") late += 1;
    if (code === "H") half += 1;
    if (code === "A") absent += 1;
    if (code === "LV") leave += 1;
    if (code === "OFF") off += 1;
  }
  // Auto-absent: the SAME derivation the salary sheet deducts
  // (autoAbsentDates) — list, register and Payroll Run can never
  // disagree, and no day is ever counted twice.
  const autoAbsent = autoAbsentDates({
    year: input.year,
    month: input.month,
    weeklyOffDay: input.weeklyOffDay,
    offDates: input.offDates,
    approvedLeaveDates: input.approvedLeaveDates,
    startDate: input.startDate,
    deriveMissing: input.deriveMissing,
    todayYMD: input.todayYMD,
    recordedDates: input.days.map((d) => d.date),
  }).length;
  absent += autoAbsent;
  return { present, absent, autoAbsent, leave, half, late, off };
}

/** Split a settlement amount across open advances, OLDEST first
 *  (the caller passes them in given_on order). Returns one part per
 *  advance touched; the parts always sum to
 *  min(amount, Σ outstanding) — never a paisa more. */
export function allocateSettlement(
  openAdvances: readonly { id: string; outstanding_paisa: number }[],
  amountPaisa: number,
): { advance_id: string; amount_paisa: number }[] {
  const parts: { advance_id: string; amount_paisa: number }[] = [];
  let remaining = Math.max(Math.trunc(amountPaisa), 0);
  for (const a of openAdvances) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, Math.max(Math.trunc(a.outstanding_paisa), 0));
    if (take > 0) {
      parts.push({ advance_id: a.id, amount_paisa: take });
      remaining -= take;
    }
  }
  return parts;
}
