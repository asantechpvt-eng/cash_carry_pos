// My Money assembly pins (finance privacy build, Oct 22 2026).
// The owner's rule: a staff member sees ONLY his own salary, each
// deduction WITH its reason, his bonuses and his net — and the
// lines must tie to the salary engine's figures to the paisa.
// These tests pin the ASSEMBLY (lib/my-money.ts is pure): every
// bucket of the engine's computation appears as its own labelled
// line, the itemised parts sum to their buckets, and the totals
// reproduce the documented net identity. The DB-side tie to the
// owner's sheet is proven by the staging drive (myMoneyView picks
// its figures via pickSlipFigures — the slip's own picker — so
// there is no second maths to drift).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assembleMyMoney,
  type MyMoneyFigures,
} from "./my-money.ts";

function figures(over: Partial<MyMoneyFigures> = {}): MyMoneyFigures {
  return {
    days_present: 26,
    days_absent: 0,
    days_leave: 0,
    base_paisa: 2_000_000,
    absence_deduction_paisa: 0,
    advances_paisa: 0,
    fines_paisa: 0,
    bonuses_paisa: 0,
    commission_paisa: 0,
    commission_sales_paisa: 0,
    staff_advance_deduction_paisa: 0,
    staff_advance_outstanding_paisa: 0,
    self_order_deduction_paisa: 0,
    self_order_outstanding_paisa: 0,
    overtime_hours: 0,
    overtime_paisa: 0,
    refreshment_paisa: 0,
    net_paisa: 2_000_000,
    ...over,
  };
}

const sum = (lines: { amount_paisa: number }[]) =>
  lines.reduce((s, l) => s + l.amount_paisa, 0);

test("fixed salary: every deduction kind appears with its reason, sums tie to the paisa", () => {
  const f = figures({
    days_absent: 2,
    absence_deduction_paisa: 133_333,
    advances_paisa: 50_000,
    fines_paisa: 10_000,
    bonuses_paisa: 25_000,
    staff_advance_outstanding_paisa: 300_000,
    staff_advance_deduction_paisa: 200_000,
    self_order_outstanding_paisa: 45_050,
    self_order_deduction_paisa: 45_050,
    net_paisa:
      2_000_000 + 25_000 - 133_333 - 50_000 - 10_000 - 200_000 - 45_050,
  });
  const v = assembleMyMoney({
    salaryType: "fixed",
    perDayPaisa: 66_667,
    commissionPercent: 0,
    figures: f,
    adjustments: [
      { kind: "advance", amount_paisa: 50_000, note: "Family emergency", date: "2026-10-05" },
      { kind: "fine", amount_paisa: 10_000, note: "Late three days", date: "2026-10-12" },
      { kind: "bonus", amount_paisa: 25_000, note: "Eid rush performance", date: "2026-10-20" },
    ],
    absentDates: [
      { date: "2026-10-03", half: false },
      { date: "2026-10-04", half: false },
    ],
    advanceParts: [
      { given_on: "2026-09-15", note: "Bike repair", outstanding_paisa: 300_000, deducted_paisa: 200_000 },
    ],
    selfOrderParts: [
      { order_number: 123, order_date: "2026-10-09", outstanding_paisa: 45_050, deducted_paisa: 45_050 },
    ],
  });

  // Earnings: gross + the one bonus line (with its reason).
  assert.equal(v.earnings.length, 2);
  assert.equal(v.earnings[0].kind, "gross");
  const bonus = v.earnings.find((l) => l.kind === "bonus");
  assert.ok(bonus && bonus.detail?.includes("Eid rush performance"));

  // Deductions: absence (with dates), the month's advance, the
  // fine (with reason), the tracked-advance repayment (oldest
  // advance named), the self-order dues (order # named).
  const kinds = v.deductions.map((l) => l.kind);
  assert.deepEqual(kinds, [
    "absence",
    "advance_taken",
    "fine",
    "advance_balance",
    "self_order",
  ]);
  const absence = v.deductions.find((l) => l.kind === "absence");
  assert.ok(absence?.detail?.includes("2026-10-03"));
  assert.ok(absence?.detail?.includes("2026-10-04"));
  const fine = v.deductions.find((l) => l.kind === "fine");
  assert.ok(fine?.detail?.includes("Late three days"));
  const advBal = v.deductions.find((l) => l.kind === "advance_balance");
  assert.ok(advBal?.detail?.includes("2026-09-15"));
  assert.ok(advBal?.detail?.includes("Bike repair"));
  const selfOrder = v.deductions.find((l) => l.kind === "self_order");
  assert.ok(selfOrder?.detail?.includes("Order #123"));

  // The paisa tie: lines sum to the buckets; totals reproduce
  // the net identity exactly.
  assert.equal(sum(v.deductions), v.totals.deductions_paisa);
  assert.equal(
    v.totals.deductions_paisa,
    f.absence_deduction_paisa + f.advances_paisa + f.fines_paisa +
      f.staff_advance_deduction_paisa + f.self_order_deduction_paisa,
  );
  assert.equal(v.totals.additions_paisa, f.bonuses_paisa);
  assert.equal(
    v.totals.gross_paisa + v.totals.additions_paisa - v.totals.deductions_paisa,
    f.net_paisa,
  );
  assert.equal(v.totals.net_paisa, f.net_paisa);

  // Balances after: advance still owes the unrepaid part; the
  // self-order is fully settled by this month.
  assert.equal(v.balances_after_paisa.advances, 100_000);
  assert.equal(v.balances_after_paisa.self_orders, 0);
});

test("per-day salary: gross is days × rate, absences are a note — never a deduction line", () => {
  const f = figures({
    days_present: 20,
    days_absent: 3,
    base_paisa: 20 * 80_000,
    absence_deduction_paisa: 0,
    net_paisa: 20 * 80_000,
  });
  const v = assembleMyMoney({
    salaryType: "per_day",
    perDayPaisa: 80_000,
    commissionPercent: 0,
    figures: f,
    adjustments: [],
    absentDates: [
      { date: "2026-10-06", half: false },
      { date: "2026-10-13", half: false },
      { date: "2026-10-20", half: true },
    ],
    advanceParts: [],
    selfOrderParts: [],
  });
  assert.equal(v.deductions.length, 0);
  assert.equal(v.earnings[0].kind, "gross");
  assert.ok(v.earnings[0].detail?.includes("20 days worked"));
  assert.equal(v.notes.length, 1);
  assert.ok(v.notes[0].includes("2026-10-06"));
  assert.ok(v.notes[0].includes("half day"));
  assert.equal(v.totals.net_paisa, 1_600_000);
});

test("commission is an earnings line with its workings; a missing note says so plainly", () => {
  const f = figures({
    bonuses_paisa: 5_000,
    commission_sales_paisa: 400_000,
    commission_paisa: 20_000,
    net_paisa: 2_000_000 + 5_000 + 20_000,
  });
  const v = assembleMyMoney({
    salaryType: "fixed",
    perDayPaisa: 66_667,
    commissionPercent: 5,
    figures: f,
    adjustments: [
      { kind: "bonus", amount_paisa: 5_000, note: null, date: "2026-10-11" },
    ],
    absentDates: [],
    advanceParts: [],
    selfOrderParts: [],
  });
  const commission = v.earnings.find((l) => l.kind === "commission");
  assert.ok(commission?.detail?.includes("5%"));
  const bonus = v.earnings.find((l) => l.kind === "bonus");
  assert.ok(bonus?.detail?.includes("no reason recorded"));
  assert.equal(v.totals.additions_paisa, 25_000);
  assert.equal(v.totals.net_paisa, f.net_paisa);
});

test("advanced (191): overtime + refreshment are their own earnings lines and tie to the net", () => {
  const f = figures({
    overtime_hours: 14,
    overtime_paisa: 140_000,
    refreshment_paisa: 260_000,
    net_paisa: 2_000_000 + 140_000 + 260_000,
  });
  const v = assembleMyMoney({
    salaryType: "fixed",
    perDayPaisa: 66_667,
    commissionPercent: 0,
    figures: f,
    adjustments: [],
    absentDates: [],
    advanceParts: [],
    selfOrderParts: [],
  });
  const ot = v.earnings.find((l) => l.kind === "overtime");
  assert.ok(ot?.detail?.includes("14 overtime hours"));
  const rf = v.earnings.find((l) => l.kind === "refreshment");
  assert.equal(rf?.amount_paisa, 260_000);
  assert.equal(v.totals.additions_paisa, 400_000);
  assert.equal(sum(v.earnings) - sum(v.deductions), f.net_paisa);
  assert.equal(v.totals.net_paisa, f.net_paisa);
});

test("a clean month renders gross and net only — no phantom lines", () => {
  const v = assembleMyMoney({
    salaryType: "fixed",
    perDayPaisa: 66_667,
    commissionPercent: 0,
    figures: figures(),
    adjustments: [],
    absentDates: [],
    advanceParts: [],
    selfOrderParts: [],
  });
  assert.equal(v.earnings.length, 1);
  assert.equal(v.deductions.length, 0);
  assert.equal(v.notes.length, 0);
  assert.equal(v.totals.net_paisa, 2_000_000);
});
