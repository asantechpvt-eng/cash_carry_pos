// @ts-nocheck — executed by Node's type-stripping test runner (like
// packages/billing's suite, which has no tsconfig); the ".ts" import
// extension below is required by that runner and this file is never
// imported by the Next app, so it stays out of the app typecheck.
// Unit tests for the staff-pack payroll arithmetic (migration 031) —
// the pure helpers in lib/payroll-math.ts (re-exported by
// lib/payroll.ts) that decide commission, the tracked-advance
// deduction cap, and the oldest-first settlement split. Run with:
//   node --test lib/payroll.test.ts
// (Node's built-in runner + type stripping, same style as
// packages/billing.) The DB-backed end-to-end proof — a real sheet
// where salary − deductions − advance + commission = net to the
// paisa, with an advance larger than the net carrying forward —
// lives in scripts/phase10-http.mjs (checks 36+) and runs on staging.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  advanceIsLocked,
  allocateSettlement,
  autoAbsentDates,
  cleanMonthlyOffDays,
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
  monthlyOffDates,
  perDayRatePaisa,
  registerDayCode,
  summarizeAttendanceMonth,
} from "./payroll-math.ts";

// --- computeCommissionPaisa ------------------------------------------------

test("commission: exact percent of sales, half-up rounding", () => {
  assert.equal(computeCommissionPaisa(1_000_000, 5), 50_000); // Rs 10,000 sales @5% = Rs 500
  assert.equal(computeCommissionPaisa(333_333, 3), 10_000); // 9999.99 → 10000
  assert.equal(computeCommissionPaisa(150, 1), 2); // 1.5 rounds half-up to 2
  assert.equal(computeCommissionPaisa(50, 2.5), 1); // 1.25 → 1
});

test("commission: 0% (the default — commission OFF) and zero sales pay nothing", () => {
  assert.equal(computeCommissionPaisa(1_000_000, 0), 0);
  assert.equal(computeCommissionPaisa(0, 10), 0);
  assert.equal(computeCommissionPaisa(-500, 10), 0);
});

// --- computeAdvanceDeduction ----------------------------------------------

test("advance deduction: fully deducted when the net can absorb it", () => {
  assert.equal(computeAdvanceDeduction(50_000, 2_755_000), 50_000);
});

test("advance deduction: capped at the net — the rest carries forward", () => {
  // Outstanding Rs 40,000 against a net of Rs 27,550: only the net is
  // taken, net lands on exactly 0 (never negative), Rs 12,450 remains.
  assert.equal(computeAdvanceDeduction(4_000_000, 2_755_000), 2_755_000);
  assert.equal(4_000_000 - computeAdvanceDeduction(4_000_000, 2_755_000), 1_245_000);
});

test("advance deduction: a zero or negative net-before deducts nothing", () => {
  assert.equal(computeAdvanceDeduction(50_000, 0), 0);
  assert.equal(computeAdvanceDeduction(50_000, -10_000), 0);
  assert.equal(computeAdvanceDeduction(0, 100_000), 0);
});

// --- allocateSettlement -----------------------------------------------------

test("settlement: oldest advance first, parts sum exactly to the deduction", () => {
  const open = [
    { id: "a1", outstanding_paisa: 30_000 },
    { id: "a2", outstanding_paisa: 50_000 },
    { id: "a3", outstanding_paisa: 20_000 },
  ];
  const parts = allocateSettlement(open, 65_000);
  assert.deepEqual(parts, [
    { advance_id: "a1", amount_paisa: 30_000 },
    { advance_id: "a2", amount_paisa: 35_000 },
  ]);
  assert.equal(parts.reduce((s, p) => s + p.amount_paisa, 0), 65_000);
});

test("settlement: never settles more than the total outstanding", () => {
  const open = [{ id: "a1", outstanding_paisa: 10_000 }];
  assert.deepEqual(allocateSettlement(open, 99_000), [
    { advance_id: "a1", amount_paisa: 10_000 },
  ]);
  assert.deepEqual(allocateSettlement(open, 0), []);
  assert.deepEqual(allocateSettlement([], 5_000), []);
});

// --- the combined sheet identity -------------------------------------------

test("sheet identity: salary − deductions − advance + commission = net, paisa-exact", () => {
  // The Phase-10 fixture extended: base Rs 30,000, absence deduction
  // Rs 2,000, one-month adjustments advance Rs 500 / fine Rs 50 /
  // bonus Rs 100, commission 5% on Rs 10,000 attributable sales,
  // tracked advance Rs 400 outstanding.
  const base = 3_000_000;
  const absenceDeduction = 200_000;
  const adjAdvance = 50_000, fine = 5_000, bonus = 10_000;
  const commission = computeCommissionPaisa(1_000_000, 5);
  assert.equal(commission, 50_000);
  const netBefore = base - absenceDeduction - adjAdvance - fine + bonus + commission;
  assert.equal(netBefore, 2_805_000);
  const tracked = computeAdvanceDeduction(40_000, netBefore);
  assert.equal(tracked, 40_000);
  assert.equal(netBefore - tracked, 2_765_000);
});

// --- advanceIsLocked (advances adjustability) -------------------------------
// An advance is adjustable until a FINALIZED sheet settles any part
// of it; settlements exist only after finalize, so the lock flips at
// the first settled paisa — partial settlement locks it too (the
// settled part is history; corrections ride a new entry, never a
// silent edit).

test("advance lock: untouched advance is adjustable", () => {
  assert.equal(advanceIsLocked(0), false);
});

test("advance lock: any settled paisa locks the advance", () => {
  assert.equal(advanceIsLocked(1), true);
  assert.equal(advanceIsLocked(40_000), true);
});

// --- computeSalaryCore: fixed (072) -----------------------------------------
// The fixed branch must reproduce the 011 sheet rule to the paisa —
// these are the same figures the pre-072 inline computation produced.

test("core fixed: full month, no absence — base untouched, no deduction", () => {
  const c = computeSalaryCore({
    salaryType: "fixed", monthlySalaryPaisa: 3_000_000, dailyRatePaisa: 0,
    salaryBasisDays: 30, presentDays: 26, halfDays: 0, absentDays: 0, leaveDays: 2,
  });
  assert.equal(c.base_paisa, 3_000_000);
  assert.equal(c.absence_deduction_paisa, 0);
  assert.equal(c.days_present, 26);
  assert.equal(c.days_absent, 0);
  assert.equal(c.days_leave, 2);
});

test("core fixed: absence deduction = round(base × absent ÷ basis), halves count half", () => {
  const c = computeSalaryCore({
    salaryType: "fixed", monthlySalaryPaisa: 3_000_000, dailyRatePaisa: 0,
    salaryBasisDays: 30, presentDays: 10, halfDays: 1, absentDays: 1, leaveDays: 1,
  });
  // absent equiv = 1 + 0.5 = 1.5 → round(3,000,000 × 1.5 / 30) = 150,000
  assert.equal(c.absence_deduction_paisa, 150_000);
  assert.equal(c.days_absent, 1.5);
  assert.equal(c.days_present, 10.5);
  // leave never counts as absence even alongside real absences
  assert.equal(c.days_leave, 1);
});

test("core fixed: production Ali case — Rs 20,000 over basis 30, 2 absent", () => {
  const c = computeSalaryCore({
    salaryType: "fixed", monthlySalaryPaisa: 2_000_000, dailyRatePaisa: 0,
    salaryBasisDays: 30, presentDays: 20, halfDays: 0, absentDays: 2, leaveDays: 0,
  });
  assert.equal(c.absence_deduction_paisa, 133_333); // round(2,000,000 × 2 / 30)
});

// --- computeSalaryCore: per_day (072) ---------------------------------------

test("core per_day: gross = days worked × daily rate; absences simply earn nothing", () => {
  const c = computeSalaryCore({
    salaryType: "per_day", monthlySalaryPaisa: 0, dailyRatePaisa: 120_000,
    salaryBasisDays: 30, presentDays: 9, halfDays: 0, absentDays: 3, leaveDays: 0,
  });
  assert.equal(c.base_paisa, 1_080_000); // 9 × Rs 1,200
  assert.equal(c.absence_deduction_paisa, 0); // no deduction concept
  assert.equal(c.days_absent, 3);
});

test("core per_day: a half day earns half the rate", () => {
  const c = computeSalaryCore({
    salaryType: "per_day", monthlySalaryPaisa: 0, dailyRatePaisa: 120_000,
    salaryBasisDays: 30, presentDays: 9, halfDays: 1, absentDays: 0, leaveDays: 0,
  });
  assert.equal(c.base_paisa, 1_140_000); // 9.5 × 1,200
  assert.equal(c.days_present, 9.5);
});

test("core per_day: leave days add nothing (no leave day is marked paid in the 011 model)", () => {
  const c = computeSalaryCore({
    salaryType: "per_day", monthlySalaryPaisa: 0, dailyRatePaisa: 120_000,
    salaryBasisDays: 30, presentDays: 9, halfDays: 0, absentDays: 0, leaveDays: 4,
  });
  assert.equal(c.base_paisa, 1_080_000); // the 4 leave days change nothing
  assert.equal(c.days_leave, 4);
});

test("core per_day composes with the shared deductions exactly like fixed", () => {
  // Gross Rs 10,800 accrues; a one-month advance adjustment and a
  // bonus compose on top, then a tracked advance larger than the net
  // is capped by the same computeAdvanceDeduction the sheet uses.
  const core = computeSalaryCore({
    salaryType: "per_day", monthlySalaryPaisa: 0, dailyRatePaisa: 120_000,
    salaryBasisDays: 30, presentDays: 9, halfDays: 0, absentDays: 0, leaveDays: 0,
  });
  const netBefore = core.base_paisa - core.absence_deduction_paisa - 50_000 + 10_000;
  assert.equal(netBefore, 1_040_000);
  const tracked = computeAdvanceDeduction(2_000_000, netBefore);
  assert.equal(tracked, 1_040_000);
  assert.equal(netBefore - tracked, 0);
  assert.equal(2_000_000 - tracked, 960_000); // remainder carries forward
});

// --- perDayRatePaisa ----------------------------------------------------------

test("per-day rate: fixed divides by basis, shown to the paisa", () => {
  assert.equal(perDayRatePaisa("fixed", 3_000_000, 0, 30), 100_000); // Rs 1,000.00
  assert.equal(perDayRatePaisa("fixed", 2_000_000, 0, 30), 66_666.67); // Rs 666.67
});

test("per-day rate: per_day returns the rate itself", () => {
  assert.equal(perDayRatePaisa("per_day", 0, 120_000, 30), 120_000);
});

test("sheet identity with carry-forward: advance larger than net leaves net 0 and a remainder", () => {
  const base = 3_000_000;
  const netBefore = base - 200_000 - 50_000 - 5_000 + 10_000 + computeCommissionPaisa(1_000_000, 5);
  const outstanding = netBefore + 125_050; // deliberately larger than the net
  const tracked = computeAdvanceDeduction(outstanding, netBefore);
  const net = netBefore - tracked;
  assert.equal(net, 0);
  assert.equal(outstanding - tracked, 125_050); // carried to the next run, untouched
});

// --- Advanced payroll (191): day work / overtime / refreshment ------------
// Owner defaults: duty 12h in-to-out including a 1h break, OT beyond
// the span at 1x, refreshment per present day, advance cap 25%.

const H = 3_600_000; // one hour in ms
const IN = Date.UTC(2026, 11, 1, 4, 0); // arbitrary epoch anchor

test("day work: span minus break; OT starts past the 12h duty span", () => {
  // 9:00 → 22:30 = 13.5h span, 1h break → worked 12.5h, OT 1.5h.
  const w = computeDayWork({
    clockInMs: IN, clockOutMs: IN + 13.5 * H,
    dutyHours: 12, breakMinutes: 60, overtimeEnabled: true,
  });
  assert.equal(w.workedMinutes, 750);
  assert.equal(w.overtimeMinutes, 90);
});

test("day work: a normal 12h duty day earns no overtime", () => {
  const w = computeDayWork({
    clockInMs: IN, clockOutMs: IN + 12 * H,
    dutyHours: 12, breakMinutes: 60, overtimeEnabled: true,
  });
  assert.equal(w.workedMinutes, 660); // 11h worked inside the 12h span
  assert.equal(w.overtimeMinutes, 0);
});

test("day work: overtime tick OFF pays no overtime however long the day", () => {
  const w = computeDayWork({
    clockInMs: IN, clockOutMs: IN + 16 * H,
    dutyHours: 12, breakMinutes: 60, overtimeEnabled: false,
  });
  assert.equal(w.workedMinutes, 900);
  assert.equal(w.overtimeMinutes, 0);
});

test("day work: a missing punch contributes nothing (register shows the gap)", () => {
  assert.deepEqual(
    computeDayWork({ clockInMs: IN, clockOutMs: null, dutyHours: 12, breakMinutes: 60, overtimeEnabled: true }),
    { workedMinutes: 0, overtimeMinutes: 0 },
  );
  assert.deepEqual(
    computeDayWork({ clockInMs: null, clockOutMs: IN, dutyHours: 12, breakMinutes: 60, overtimeEnabled: true }),
    { workedMinutes: 0, overtimeMinutes: 0 },
  );
  // out before in (bad data) is also nothing, never negative
  assert.deepEqual(
    computeDayWork({ clockInMs: IN, clockOutMs: IN - H, dutyHours: 12, breakMinutes: 60, overtimeEnabled: true }),
    { workedMinutes: 0, overtimeMinutes: 0 },
  );
});

test("day work: fractional duty hours (10.5h) work in minutes", () => {
  const w = computeDayWork({
    clockInMs: IN, clockOutMs: IN + 12 * H,
    dutyHours: 10.5, breakMinutes: 30, overtimeEnabled: true,
  });
  assert.equal(w.workedMinutes, 690);
  assert.equal(w.overtimeMinutes, 90); // 12h span − 10.5h duty
});

test("overtime paisa (fixed): monthly ÷ basis ÷ duty × 1x, one rounding", () => {
  // Rs 36,000/month, basis 30, duty 12h → hourly Rs 100. 90 OT minutes = Rs 150.
  assert.equal(computeOvertimePaisa({
    overtimeMinutes: 90, salaryType: "fixed", monthlySalaryPaisa: 3_600_000,
    dailyRatePaisa: 0, salaryBasisDays: 30, dutyHours: 12, multiplier: 1,
  }), 15_000);
  // 2x multiplier doubles it.
  assert.equal(computeOvertimePaisa({
    overtimeMinutes: 90, salaryType: "fixed", monthlySalaryPaisa: 3_600_000,
    dailyRatePaisa: 0, salaryBasisDays: 30, dutyHours: 12, multiplier: 2,
  }), 30_000);
  // Rounding: Rs 30,000/30/12 = Rs 83.333…/h; 7 minutes = 972.22 → 972.
  assert.equal(computeOvertimePaisa({
    overtimeMinutes: 7, salaryType: "fixed", monthlySalaryPaisa: 3_000_000,
    dailyRatePaisa: 0, salaryBasisDays: 30, dutyHours: 12, multiplier: 1,
  }), 972);
});

test("overtime paisa (per_day): daily rate ÷ duty hours", () => {
  // Rs 1,200/day, duty 12h → Rs 100/h; 2h OT = Rs 200.
  assert.equal(computeOvertimePaisa({
    overtimeMinutes: 120, salaryType: "per_day", monthlySalaryPaisa: 0,
    dailyRatePaisa: 120_000, salaryBasisDays: 30, dutyHours: 12, multiplier: 1,
  }), 20_000);
});

test("overtime paisa: zero minutes / zero salary / bad duty pay exactly 0", () => {
  assert.equal(computeOvertimePaisa({
    overtimeMinutes: 0, salaryType: "fixed", monthlySalaryPaisa: 3_000_000,
    dailyRatePaisa: 0, salaryBasisDays: 30, dutyHours: 12, multiplier: 1,
  }), 0);
  assert.equal(computeOvertimePaisa({
    overtimeMinutes: 60, salaryType: "fixed", monthlySalaryPaisa: 0,
    dailyRatePaisa: 0, salaryBasisDays: 30, dutyHours: 12, multiplier: 1,
  }), 0);
  assert.equal(computeOvertimePaisa({
    overtimeMinutes: 60, salaryType: "fixed", monthlySalaryPaisa: 3_000_000,
    dailyRatePaisa: 0, salaryBasisDays: 30, dutyHours: 0, multiplier: 1,
  }), 0);
});

test("refreshment per_day: amount × present-equivalent days (half counts half)", () => {
  assert.equal(computeRefreshmentPaisa({ mode: "per_day", amountPaisa: 10_000, presentEquivDays: 26 }), 260_000); // Rs 100 × 26
  assert.equal(computeRefreshmentPaisa({ mode: "per_day", amountPaisa: 10_000, presentEquivDays: 25.5 }), 255_000);
  assert.equal(computeRefreshmentPaisa({ mode: "per_day", amountPaisa: 10_000, presentEquivDays: 0 }), 0);
});

test("refreshment monthly: the flat amount once; zero amount pays 0 in both modes", () => {
  assert.equal(computeRefreshmentPaisa({ mode: "monthly", amountPaisa: 300_000, presentEquivDays: 3 }), 300_000);
  assert.equal(computeRefreshmentPaisa({ mode: "monthly", amountPaisa: 0, presentEquivDays: 26 }), 0);
  assert.equal(computeRefreshmentPaisa({ mode: "per_day", amountPaisa: 0, presentEquivDays: 26 }), 0);
});

test("advance cap: 25% of the monthly salary per run, remainder carries forward", () => {
  // Salary Rs 40,000 → cap Rs 10,000. Outstanding Rs 30,000, net can
  // absorb it all — only the cap is taken.
  assert.equal(computeAdvanceDeductionCapped(3_000_000, 4_000_000, 4_000_000, 25), 1_000_000);
  // Small outstanding under the cap: taken in full.
  assert.equal(computeAdvanceDeductionCapped(500_000, 4_000_000, 4_000_000, 25), 500_000);
  // Net smaller than the cap: the net still bounds it (never below 0).
  assert.equal(computeAdvanceDeductionCapped(3_000_000, 200_000, 4_000_000, 25), 200_000);
  // 0% cap deducts nothing; 100% reproduces the uncapped rule.
  assert.equal(computeAdvanceDeductionCapped(3_000_000, 4_000_000, 4_000_000, 0), 0);
  assert.equal(
    computeAdvanceDeductionCapped(3_000_000, 4_000_000, 4_000_000, 100),
    computeAdvanceDeduction(3_000_000, 4_000_000),
  );
});

test("late: past duty start + grace is late; inside grace is not; no fine attaches", () => {
  const start = dutyStartMinutesOfDay("09:00");
  assert.equal(start, 540);
  assert.equal(isLateArrival({ clockInMinutesOfDay: 9 * 60 + 15, dutyStartMinutes: start, graceMinutes: 15 }), false);
  assert.equal(isLateArrival({ clockInMinutesOfDay: 9 * 60 + 16, dutyStartMinutes: start, graceMinutes: 15 }), true);
  assert.equal(isLateArrival({ clockInMinutesOfDay: null, dutyStartMinutes: start, graceMinutes: 15 }), false);
  assert.equal(dutyStartMinutesOfDay("9am"), null);
  assert.equal(dutyStartMinutesOfDay("24:00"), null);
});

test("register day codes: P/L/H/A/LV/OFF and working the off day stays P", () => {
  assert.equal(registerDayCode({ status: "present", late: false, isWeeklyOff: false }), "P");
  assert.equal(registerDayCode({ status: "present", late: true, isWeeklyOff: false }), "L");
  assert.equal(registerDayCode({ status: "present", late: false, isWeeklyOff: true }), "P");
  assert.equal(registerDayCode({ status: "half", late: false, isWeeklyOff: false }), "H");
  assert.equal(registerDayCode({ status: "absent", late: false, isWeeklyOff: false }), "A");
  assert.equal(registerDayCode({ status: "leave", late: false, isWeeklyOff: false }), "LV");
  assert.equal(registerDayCode({ status: null, late: false, isWeeklyOff: true }), "OFF");
  assert.equal(registerDayCode({ status: null, late: false, isWeeklyOff: false }), "");
});

// --- Off days (210): weekly "none" + monthly off days ----------------------
// Default monthly offs: 15th + month end, where 31 means the last
// day of the month (Feb 28/29, short-month 30th).
test("isOffDay: weekly off weekday, 'none' means no weekly off, monthly days win any weekday", () => {
  const friday = { weeklyOffDay: "friday", monthlyOffDays: [15, 31] as const, daysInMonth: 31 };
  assert.equal(isOffDay({ ...friday, weekdayName: "friday", dayOfMonth: 5 }), true);
  assert.equal(isOffDay({ ...friday, weekdayName: "saturday", dayOfMonth: 6 }), false);
  // Monthly off day 15 is off even when it is not a Friday.
  assert.equal(isOffDay({ ...friday, weekdayName: "tuesday", dayOfMonth: 15 }), true);
  assert.equal(isOffDay({ ...friday, weekdayName: "wednesday", dayOfMonth: 31 }), true);
  assert.equal(isOffDay({ ...friday, weekdayName: "tuesday", dayOfMonth: 30 }), false);
  // "none": the weekday never makes a day off, monthly days still do.
  const none = { weeklyOffDay: "none", monthlyOffDays: [15, 31] as const, daysInMonth: 31 };
  assert.equal(isOffDay({ ...none, weekdayName: "friday", dayOfMonth: 5 }), false);
  assert.equal(isOffDay({ ...none, weekdayName: "tuesday", dayOfMonth: 15 }), true);
  // No monthly offs + "none" = no off day at all.
  assert.equal(isOffDay({ weeklyOffDay: "none", monthlyOffDays: [], weekdayName: "friday", dayOfMonth: 15, daysInMonth: 31 }), false);
});

test("monthly off 31 = month end in February and short months", () => {
  // Feb 2027 has 28 days: month end is the 28th.
  assert.deepEqual(monthlyOffDates(2027, 2, [15, 31]), ["2027-02-15", "2027-02-28"]);
  // Feb 2028 is a leap year: month end is the 29th.
  assert.deepEqual(monthlyOffDates(2028, 2, [15, 31]), ["2028-02-15", "2028-02-29"]);
  // April has 30 days: month end is the 30th, and only once.
  assert.deepEqual(monthlyOffDates(2027, 4, [15, 30, 31]), ["2027-04-15", "2027-04-30"]);
  assert.deepEqual(monthlyOffDates(2027, 1, [15, 31]), ["2027-01-15", "2027-01-31"]);
  assert.deepEqual(monthlyOffDates(2027, 1, []), []);
  const feb = { weeklyOffDay: "none", monthlyOffDays: [15, 31] as const, daysInMonth: 28 };
  assert.equal(isOffDay({ ...feb, weekdayName: "sunday", dayOfMonth: 28 }), true);
  assert.equal(isOffDay({ ...feb, weekdayName: "saturday", dayOfMonth: 27 }), false);
});

test("monthly offs and weekly 'none' agree in auto-absent and summary", () => {
  // Dec 2026: Fridays 4/11/18/25. Today Dec 20, start Dec 1, no records.
  const base = {
    year: 2026, month: 12, startDate: "2026-12-01",
    deriveMissing: true, todayYMD: "2026-12-20", recordedDates: [] as string[],
  };
  const offDates = monthlyOffDates(2026, 12, [15, 31]);
  // Friday off + monthly: past workdays Dec 1-19 minus Fridays 4/11/18 minus 15th.
  const withFriday = autoAbsentDates({ ...base, weeklyOffDay: "friday", offDates });
  assert.ok(!withFriday.includes("2026-12-15"), "monthly off is never auto-absent");
  assert.ok(!withFriday.includes("2026-12-04"), "weekly off is never auto-absent");
  assert.equal(withFriday.length, 15);
  // Weekly None: Fridays become workdays, monthly off still skipped.
  const withNone = autoAbsentDates({ ...base, weeklyOffDay: "none", offDates });
  assert.ok(withNone.includes("2026-12-04"), "Friday is a workday when weekly off is None");
  assert.ok(!withNone.includes("2026-12-15"));
  assert.equal(withNone.length, 18);
  // Summary counts the same: off = Fridays 4 + monthly 15th + month end 31st.
  const summary = summarizeAttendanceMonth({
    year: 2026, month: 12, weeklyOffDay: "friday", offDates,
    dutyStartMinutes: 540, graceMinutes: 15, startDate: "2026-12-01",
    deriveMissing: true, todayYMD: "2026-12-20", days: [],
  });
  assert.equal(summary.off, 6);
  assert.equal(summary.autoAbsent, 15);
  assert.equal(summary.absent, 15);
  const summaryNone = summarizeAttendanceMonth({
    year: 2026, month: 12, weeklyOffDay: "none", offDates,
    dutyStartMinutes: 540, graceMinutes: 15, startDate: "2026-12-01",
    deriveMissing: true, todayYMD: "2026-12-20", days: [],
  });
  assert.equal(summaryNone.off, 2);
  assert.equal(summaryNone.autoAbsent, 18);
});

test("cleanMonthlyOffDays: keeps whole days 1-31 only, unique, ascending", () => {
  assert.deepEqual(cleanMonthlyOffDays([15, 31]), [15, 31]);
  assert.deepEqual(cleanMonthlyOffDays([31, 15, 15, 5]), [5, 15, 31]);
  assert.deepEqual(cleanMonthlyOffDays([0, 32, -3, "15", null]), []);
  assert.deepEqual(cleanMonthlyOffDays([2.9, 30.1]), [2, 30]); // fractional days truncate
  assert.deepEqual(cleanMonthlyOffDays(null), []);
  assert.deepEqual(cleanMonthlyOffDays(undefined), []);
});

// --- Byte-identical regression (191): advanced OFF = today's math --------
// With advanced payroll OFF the sheet never calls the new helpers with
// a live tick/amount: overtime minutes are 0 (tick off), refreshment
// is 0 (amount 0), and the advance deduction is the uncapped 011/031
// rule. This pins the composed identity the pre-191 sheet produced
// for the same inputs — the KKR restaurant guarantee.

test("regression: defaults untouched reproduce the pre-191 sheet identity to the paisa", () => {
  const core = computeSalaryCore({
    salaryType: "fixed", monthlySalaryPaisa: 3_000_000, dailyRatePaisa: 0,
    salaryBasisDays: 30, presentDays: 24, halfDays: 0, absentDays: 2, leaveDays: 1,
  });
  // New figures with defaults: tick off → 0 OT minutes even on a 14h
  // day; refreshment amount 0 → 0; capped helper at 100% == uncapped.
  const day = computeDayWork({
    clockInMs: IN, clockOutMs: IN + 14 * H,
    dutyHours: 12, breakMinutes: 60, overtimeEnabled: false,
  });
  assert.equal(day.overtimeMinutes, 0);
  const overtime = computeOvertimePaisa({
    overtimeMinutes: day.overtimeMinutes, salaryType: "fixed",
    monthlySalaryPaisa: 3_000_000, dailyRatePaisa: 0, salaryBasisDays: 30,
    dutyHours: 12, multiplier: 1,
  });
  const refreshment = computeRefreshmentPaisa({ mode: "per_day", amountPaisa: 0, presentEquivDays: 24 });
  assert.equal(overtime, 0);
  assert.equal(refreshment, 0);
  const commission = computeCommissionPaisa(1_000_000, 5);
  const netBefore = core.base_paisa - core.absence_deduction_paisa - 50_000 - 5_000 + 10_000
    + commission + overtime + refreshment;
  const tracked = computeAdvanceDeduction(40_000, netBefore);
  assert.equal(
    computeAdvanceDeductionCapped(40_000, netBefore, core.base_paisa, 100),
    tracked,
  );
  // The pre-191 identity: 3,000,000 − 200,000 − 50,000 − 5,000 + 10,000
  // + 50,000 − 40,000 = 2,765,000 — unchanged.
  assert.equal(netBefore - tracked, 2_765_000);
});

test("advanced identity: OT + refreshment add, capped advance deducts, net exact", () => {
  // Rs 36,000 fixed, 26 present, OT tick ON: 10 days × 90 OT minutes
  // = 900 OT minutes → Rs 1,500 OT pay. Refreshment Rs 100/day × 26
  // = Rs 2,600. Advance outstanding Rs 20,000, cap 25% of Rs 36,000
  // = Rs 9,000.
  const core = computeSalaryCore({
    salaryType: "fixed", monthlySalaryPaisa: 3_600_000, dailyRatePaisa: 0,
    salaryBasisDays: 30, presentDays: 26, halfDays: 0, absentDays: 0, leaveDays: 0,
  });
  const overtime = computeOvertimePaisa({
    overtimeMinutes: 900, salaryType: "fixed", monthlySalaryPaisa: 3_600_000,
    dailyRatePaisa: 0, salaryBasisDays: 30, dutyHours: 12, multiplier: 1,
  });
  assert.equal(overtime, 150_000);
  const refreshment = computeRefreshmentPaisa({ mode: "per_day", amountPaisa: 10_000, presentEquivDays: 26 });
  assert.equal(refreshment, 260_000);
  const netBefore = core.base_paisa + overtime + refreshment;
  const tracked = computeAdvanceDeductionCapped(2_000_000, netBefore, core.base_paisa, 25);
  assert.equal(tracked, 900_000);
  assert.equal(netBefore - tracked, 3_110_000); // 3,600,000+150,000+260,000−900,000
  assert.equal(2_000_000 - tracked, 1_100_000); // remainder carries forward
});
