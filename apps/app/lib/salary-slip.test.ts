// @ts-nocheck — executed by Node's type-stripping test runner (like
// lib/payroll.test.ts); the ".ts" import extensions below are
// required by that runner and this file is never imported by the
// Next app, so it stays out of the app typecheck.
// Unit tests for the salary slip's figure assembly
// (lib/salary-slip.ts). The fixtures below are salary lines composed
// from the SAME pure helpers lib/payroll.ts computeSalaryLine uses,
// in its documented order — core (computeSalaryCore) → adjustments →
// commission (computeCommissionPaisa) → tracked-advance deduction
// capped by the net (computeAdvanceDeduction) → self-order deduction
// capped by what remains — so a fixture IS a computeSalaryLine line
// for the same inputs, and these tests pin that the slip's assembly
// (source pick + row layout) reproduces that line exactly: every
// component present once, correctly signed, summing to its net.
// The DB-backed end-to-end proof (slip endpoint vs the finalized
// sheet's frozen line, to the paisa) runs on staging.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeAdvanceDeduction,
  computeAdvanceDeductionCapped,
  computeCommissionPaisa,
  computeOvertimePaisa,
  computeRefreshmentPaisa,
  computeSalaryCore,
} from "./payroll-math.ts";
import {
  buildSlipRows,
  formatHours,
  monthLabel,
  pickSlipFigures,
} from "./salary-slip.ts";

/** Compose a salary line exactly as computeSalaryLine does from its
 *  fetched inputs (attendance counts, profile, adjustments, tracked
 *  balances). Mirrors lib/payroll.ts — keep the order in step.
 *  Advanced payroll (191) defaults OFF here (advanced=false): the
 *  line is then the pre-191 line plus zeroed new fields. */
function composeLine({
  salaryType, monthlySalaryPaisa = 0, dailyRatePaisa = 0, salaryBasisDays = 30,
  present = 0, half = 0, absent = 0, leave = 0,
  advances = 0, fines = 0, bonuses = 0,
  commissionPercent = 0, commissionSales = 0,
  advanceOutstanding = 0, selfOutstanding = 0,
  advanced = false, overtimeMinutes = 0, workedMinutes = 0,
  dutyHours = 12, otMultiplier = 1,
  refreshmentMode = "per_day", refreshmentAmount = 0,
  advanceCapPercent = 25,
}) {
  const core = computeSalaryCore({
    salaryType, monthlySalaryPaisa, dailyRatePaisa, salaryBasisDays,
    presentDays: present, halfDays: half, absentDays: absent, leaveDays: leave,
  });
  const commission = computeCommissionPaisa(commissionSales, commissionPercent);
  const overtime = advanced
    ? computeOvertimePaisa({
        overtimeMinutes, salaryType, monthlySalaryPaisa, dailyRatePaisa,
        salaryBasisDays, dutyHours, multiplier: otMultiplier,
      })
    : 0;
  const refreshment = advanced
    ? computeRefreshmentPaisa({
        mode: refreshmentMode, amountPaisa: refreshmentAmount,
        presentEquivDays: core.days_present,
      })
    : 0;
  const netBeforeAdvance =
    core.base_paisa - core.absence_deduction_paisa - advances - fines + bonuses
    + commission + overtime + refreshment;
  const tracked = advanced
    ? computeAdvanceDeductionCapped(advanceOutstanding, netBeforeAdvance, core.base_paisa, advanceCapPercent)
    : computeAdvanceDeduction(advanceOutstanding, netBeforeAdvance);
  const netAfterAdvances = netBeforeAdvance - tracked;
  const self = computeAdvanceDeduction(selfOutstanding, netAfterAdvances);
  return {
    days_present: core.days_present,
    days_absent: core.days_absent,
    days_leave: core.days_leave,
    base_paisa: core.base_paisa,
    absence_deduction_paisa: core.absence_deduction_paisa,
    advances_paisa: advances,
    fines_paisa: fines,
    bonuses_paisa: bonuses,
    commission_sales_paisa: commissionSales,
    commission_paisa: commission,
    staff_advance_outstanding_paisa: advanceOutstanding,
    staff_advance_deduction_paisa: tracked,
    self_order_outstanding_paisa: selfOutstanding,
    self_order_deduction_paisa: self,
    worked_hours: Math.round((workedMinutes / 60) * 100) / 100,
    overtime_hours: Math.round((overtimeMinutes / 60) * 100) / 100,
    overtime_paisa: overtime,
    refreshment_paisa: refreshment,
    net_paisa: netAfterAdvances - self,
  };
}

function signedSum(rows) {
  return rows.reduce(
    (sum, r) => sum + (r.sign === "−" ? -r.amount_paisa : r.amount_paisa),
    0,
  );
}

// --- pickSlipFigures -------------------------------------------------------

test("slip figures: the frozen finalized line wins over the live line", () => {
  const frozen = composeLine({ salaryType: "fixed", monthlySalaryPaisa: 3_000_000, present: 10, absent: 2, leave: 1 });
  const live = composeLine({ salaryType: "fixed", monthlySalaryPaisa: 9_999_999, present: 30 });
  const picked = pickSlipFigures(frozen, live);
  assert.equal(picked.finalized, true);
  assert.equal(picked.figures, frozen);
});

test("slip figures: draft falls back to the live line; no line at all → null", () => {
  const live = composeLine({ salaryType: "per_day", dailyRatePaisa: 120_000, present: 9 });
  const picked = pickSlipFigures(null, live);
  assert.equal(picked.finalized, false);
  assert.equal(picked.figures, live);
  assert.equal(pickSlipFigures(null, null), null);
});

// --- buildSlipRows: fixed fixture (the staging SB Fixed shape) -------------

test("slip rows (fixed): Rs 30,000 base, 2 absent of 30 → net Rs 28,000, rows reconcile", () => {
  const line = composeLine({
    salaryType: "fixed", monthlySalaryPaisa: 3_000_000, salaryBasisDays: 30,
    present: 10, absent: 2, leave: 1,
  });
  assert.equal(line.base_paisa, 3_000_000);
  assert.equal(line.absence_deduction_paisa, 200_000);
  assert.equal(line.net_paisa, 2_800_000);
  const rows = buildSlipRows(line, "fixed");
  assert.deepEqual(
    rows.map((r) => [r.label, r.amount_paisa, r.sign]),
    [
      ["Gross salary (monthly base)", 3_000_000, ""],
      ["Absence deduction", 200_000, "−"],
    ],
  );
  assert.equal(signedSum(rows), line.net_paisa);
});

// --- buildSlipRows: per-day fixture (the staging SB Perday shape) ----------

test("slip rows (per day): 9 days × Rs 1,200 → gross Rs 10,800, no absence row, rows reconcile", () => {
  const line = composeLine({
    salaryType: "per_day", dailyRatePaisa: 120_000, present: 9, absent: 2, leave: 1,
  });
  assert.equal(line.base_paisa, 1_080_000);
  assert.equal(line.absence_deduction_paisa, 0);
  assert.equal(line.net_paisa, 1_080_000);
  const rows = buildSlipRows(line, "per_day");
  assert.deepEqual(
    rows.map((r) => [r.label, r.amount_paisa, r.sign]),
    [["Gross earnings (days worked × daily rate)", 1_080_000, ""]],
  );
  assert.equal(signedSum(rows), line.net_paisa);
});

// --- buildSlipRows: every component at once --------------------------------

test("slip rows: every component appears once, plainly labelled, signed, and sums to the line's net", () => {
  const line = composeLine({
    salaryType: "fixed", monthlySalaryPaisa: 5_000_000, salaryBasisDays: 30,
    present: 26, absent: 3, leave: 1,
    advances: 100_000, fines: 25_000, bonuses: 50_000,
    commissionPercent: 5, commissionSales: 2_000_000,
    advanceOutstanding: 300_000, selfOutstanding: 80_000,
  });
  // By hand: base 5,000,000 − absence 500,000 − advances 100,000
  // − fines 25,000 + bonuses 50,000 + commission 100,000
  // = 4,525,000 before tracked; − advance 300,000 → 4,225,000;
  // − self orders 80,000 → net 4,145,000.
  assert.equal(line.net_paisa, 4_145_000);
  const rows = buildSlipRows(line, "fixed");
  const byLabel = new Map(rows.map((r) => [r.label, r]));
  assert.equal(byLabel.get("Gross salary (monthly base)").amount_paisa, line.base_paisa);
  assert.equal(byLabel.get("Bonuses").amount_paisa, line.bonuses_paisa);
  assert.equal(byLabel.get("Bonuses").sign, "+");
  assert.equal(byLabel.get("Commission").amount_paisa, line.commission_paisa);
  assert.equal(byLabel.get("Commission").sign, "+");
  assert.equal(byLabel.get("Absence deduction").amount_paisa, line.absence_deduction_paisa);
  assert.equal(byLabel.get("Advances (this month)").amount_paisa, line.advances_paisa);
  assert.equal(byLabel.get("Fines").amount_paisa, line.fines_paisa);
  assert.equal(byLabel.get("Advance balance deducted").amount_paisa, line.staff_advance_deduction_paisa);
  assert.equal(byLabel.get("Staff self-order dues deducted").amount_paisa, line.self_order_deduction_paisa);
  for (const label of ["Absence deduction", "Advances (this month)", "Fines", "Advance balance deducted", "Staff self-order dues deducted"]) {
    assert.equal(byLabel.get(label).sign, "−", label);
    assert.equal(byLabel.get(label).section, "deductions", label);
  }
  assert.equal(rows.length, 8);
  assert.equal(signedSum(rows), line.net_paisa);
});

test("slip rows: capped deductions still reconcile (advance larger than the net)", () => {
  const line = composeLine({
    salaryType: "fixed", monthlySalaryPaisa: 1_000_000, salaryBasisDays: 30,
    present: 30, advanceOutstanding: 5_000_000, selfOutstanding: 500_000,
  });
  assert.equal(line.staff_advance_deduction_paisa, 1_000_000);
  assert.equal(line.self_order_deduction_paisa, 0);
  assert.equal(line.net_paisa, 0);
  const rows = buildSlipRows(line, "fixed");
  assert.equal(signedSum(rows), 0);
});

// --- Advanced payroll rows (191) ---------------------------------------------

test("slip rows (advanced): refreshment own line + overtime line with hours, rows reconcile", () => {
  const line = composeLine({
    salaryType: "fixed", monthlySalaryPaisa: 3_600_000, salaryBasisDays: 30,
    present: 26, advanced: true, overtimeMinutes: 840, workedMinutes: 17_160,
    refreshmentAmount: 10_000, advanceOutstanding: 2_000_000,
  });
  // OT: 14h × (36,000/30/12 = Rs 100/h) = Rs 1,400. Refreshment:
  // Rs 100 × 26 = Rs 2,600. Advance capped at 25% of Rs 36,000 =
  // Rs 9,000. Net = 36,000 + 1,400 + 2,600 − 9,000 = Rs 31,000.
  assert.equal(line.overtime_paisa, 140_000);
  assert.equal(line.overtime_hours, 14);
  assert.equal(line.refreshment_paisa, 260_000);
  assert.equal(line.staff_advance_deduction_paisa, 900_000);
  assert.equal(line.net_paisa, 3_100_000);
  const rows = buildSlipRows(line, "fixed");
  assert.deepEqual(
    rows.map((r) => [r.label, r.amount_paisa, r.sign]),
    [
      ["Gross salary (monthly base)", 3_600_000, ""],
      ["Refreshment allowance", 260_000, "+"],
      ["Overtime (14 hrs)", 140_000, "+"],
      ["Advance balance deducted", 900_000, "−"],
    ],
  );
  assert.equal(signedSum(rows), line.net_paisa);
});

test("slip rows (advanced off): no OT/refreshment rows — the pre-191 slip unchanged", () => {
  const line = composeLine({
    salaryType: "fixed", monthlySalaryPaisa: 3_000_000, present: 10, absent: 2, leave: 1,
    overtimeMinutes: 840, refreshmentAmount: 10_000, // present but advanced=false
  });
  assert.equal(line.overtime_paisa, 0);
  assert.equal(line.refreshment_paisa, 0);
  assert.equal(line.net_paisa, 2_800_000);
  const rows = buildSlipRows(line, "fixed");
  assert.deepEqual(
    rows.map((r) => r.label),
    ["Gross salary (monthly base)", "Absence deduction"],
  );
  assert.equal(signedSum(rows), line.net_paisa);
});

test("slip rows (Urdu): same figures and order, Urdu labels", () => {
  const line = composeLine({
    salaryType: "fixed", monthlySalaryPaisa: 3_600_000, present: 26,
    advanced: true, overtimeMinutes: 840, refreshmentAmount: 10_000,
  });
  const en = buildSlipRows(line, "fixed", "en");
  const ur = buildSlipRows(line, "fixed", "ur");
  assert.equal(ur.length, en.length);
  assert.deepEqual(
    ur.map((r) => [r.amount_paisa, r.sign, r.section]),
    en.map((r) => [r.amount_paisa, r.sign, r.section]),
  );
  assert.equal(ur[1].label, "ریفریشمنٹ الاؤنس");
  assert.equal(ur[2].label, "اوور ٹائم (14 گھنٹے)");
  assert.equal(signedSum(ur), line.net_paisa);
});

test("formatHours: whole hours plain, fractions trimmed", () => {
  assert.equal(formatHours(14), "14");
  assert.equal(formatHours(12.5), "12.5");
  assert.equal(formatHours(0), "0");
  assert.equal(formatHours(7.25), "7.25");
});

// --- monthLabel --------------------------------------------------------------

test("monthLabel: period → long month + year", () => {
  assert.equal(monthLabel("2026-10"), "October 2026");
  assert.equal(monthLabel("2026-01"), "January 2026");
  assert.equal(monthLabel("2025-12"), "December 2025");
});
