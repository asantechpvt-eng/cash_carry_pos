// Unit tests for auto-absent + absence deduction (owner Dec 8,
// 2026): past workdays with no record are absent automatically and
// deduct at the existing payroll basis (monthly salary ÷ basis
// days, default 30). December 2026: Dec 1 Tue, 2 Wed, 3 Thu,
// 4 Fri (weekly off), 5 Sat, 6 Sun, 7 Mon, 8 Tue (today).
import test from "node:test";
import assert from "node:assert/strict";
import {
  autoAbsentDates,
  computeSalaryCore,
  incompleteDayLabel,
  registerDayCode,
  summarizeAttendanceMonth,
} from "./payroll-math.ts";

const BASE = {
  year: 2026,
  month: 12,
  weeklyOffDay: "friday",
  startDate: "2026-12-01",
  deriveMissing: true,
  todayYMD: "2026-12-08",
  recordedDates: [] as string[],
};

test("workday with no record is auto-absent; weekly off, today and future are not", () => {
  assert.deepEqual(autoAbsentDates(BASE), [
    "2026-12-01", "2026-12-02", "2026-12-03",
    "2026-12-05", "2026-12-06", "2026-12-07",
  ]);
});

test("manual, leave, half and device records are never auto-absent (precedence)", () => {
  // Any written record — correction, manual mark, leave row, device
  // present — removes the day from auto-absent. Nothing overwritten.
  const dates = autoAbsentDates({
    ...BASE,
    recordedDates: ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-05"],
  });
  assert.deepEqual(dates, ["2026-12-06", "2026-12-07"]);
});

test("approved leave dates are skipped even without a leave row", () => {
  const dates = autoAbsentDates({ ...BASE, approvedLeaveDates: ["2026-12-02", "2026-12-03"] });
  assert.deepEqual(dates, ["2026-12-01", "2026-12-05", "2026-12-06", "2026-12-07"]);
});

test("pre-joining days are skipped", () => {
  assert.deepEqual(autoAbsentDates({ ...BASE, startDate: "2026-12-06" }), [
    "2026-12-06", "2026-12-07",
  ]);
});

test("left/inactive staff derive nothing", () => {
  assert.deepEqual(autoAbsentDates({ ...BASE, deriveMissing: false }), []);
});

test("weekly off 'none' and extra off dates (payroll-off-options hook)", () => {
  const none = autoAbsentDates({ ...BASE, weeklyOffDay: "none" });
  assert.ok(none.includes("2026-12-04")); // Friday counts when no weekly off
  const extra = autoAbsentDates({ ...BASE, offDates: ["2026-12-05"] });
  assert.ok(!extra.includes("2026-12-05"));
});

test("future month derives nothing; past month derives every missing workday", () => {
  assert.deepEqual(autoAbsentDates({ ...BASE, year: 2027, month: 1 }), []);
  // November 2026: 30 days, Fridays 6/13/20/27 -> 26 workdays.
  assert.equal(
    autoAbsentDates({ ...BASE, month: 11, startDate: "2026-11-01" }).length,
    26,
  );
});

test("IN-only day is present incomplete 'OUT missing', never auto-absent", () => {
  assert.equal(
    incompleteDayLabel({ status: "present", hasClockIn: true, hasClockOut: false, isPastDay: true }),
    "OUT missing",
  );
  // Today IN-only is just still at work.
  assert.equal(
    incompleteDayLabel({ status: "present", hasClockIn: true, hasClockOut: false, isPastDay: false }),
    null,
  );
  assert.equal(
    incompleteDayLabel({ status: "present", hasClockIn: false, hasClockOut: true, isPastDay: true }),
    "IN missing",
  );
  assert.equal(
    incompleteDayLabel({ status: "present", hasClockIn: true, hasClockOut: true, isPastDay: true }),
    null,
  );
  assert.equal(
    incompleteDayLabel({ status: "absent", hasClockIn: false, hasClockOut: false, isPastDay: true }),
    null,
  );
});

test("register code: AA only for a derived day, written absent stays A", () => {
  assert.equal(registerDayCode({ status: null, late: false, isWeeklyOff: false, autoAbsent: true }), "AA");
  assert.equal(registerDayCode({ status: "absent", late: false, isWeeklyOff: false, autoAbsent: true }), "A");
  assert.equal(registerDayCode({ status: "present", late: false, isWeeklyOff: false, autoAbsent: true }), "P");
  assert.equal(registerDayCode({ status: null, late: false, isWeeklyOff: true }), "OFF");
  assert.equal(registerDayCode({ status: null, late: false, isWeeklyOff: false }), "");
});

test("summary splits written absent from auto absent, total unchanged", () => {
  const s = summarizeAttendanceMonth({
    year: 2026, month: 12, weeklyOffDay: "friday",
    dutyStartMinutes: 540, graceMinutes: 15,
    startDate: "2026-12-01", deriveMissing: true, todayYMD: "2026-12-08",
    days: [
      { date: "2026-12-01", status: "present", clockInMinutes: 540 },
      { date: "2026-12-02", status: "absent", clockInMinutes: null },
      { date: "2026-12-03", status: "leave", clockInMinutes: null },
    ],
  });
  // Missing past workdays: Dec 5, 6, 7 -> auto 3; written 1; total 4.
  assert.equal(s.autoAbsent, 3);
  assert.equal(s.absent, 4);
  assert.equal(s.present, 1);
  assert.equal(s.leave, 1);
});

test("deduction math: auto-absent days deduct at monthly ÷ basis (30)", () => {
  // Rs 30,000/month, basis 30 -> Rs 1,000/day. 3 auto + 1 written
  // absent + 1 half (=0.5) = 4.5 absence -> Rs 4,500 deduction.
  const core = computeSalaryCore({
    salaryType: "fixed",
    monthlySalaryPaisa: 3_000_000,
    dailyRatePaisa: 0,
    salaryBasisDays: 30,
    presentDays: 20,
    halfDays: 1,
    absentDays: 4, // written 1 + auto 3, as computeSalaryLine passes
    leaveDays: 1, // leave never deducts
  });
  assert.equal(core.days_absent, 4.5);
  assert.equal(core.absence_deduction_paisa, 450_000);
  assert.equal(core.base_paisa, 3_000_000);
});

test("deduction math: per-day staff earn nothing for absent days, no deduction", () => {
  const core = computeSalaryCore({
    salaryType: "per_day",
    monthlySalaryPaisa: 0,
    dailyRatePaisa: 100_000, // Rs 1,000/day
    salaryBasisDays: 30,
    presentDays: 20,
    halfDays: 0,
    absentDays: 6,
    leaveDays: 0,
  });
  assert.equal(core.base_paisa, 2_000_000);
  assert.equal(core.absence_deduction_paisa, 0);
  assert.equal(core.days_absent, 6);
});
