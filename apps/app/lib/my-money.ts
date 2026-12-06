// My Money — the staff member's OWN salary view (owner order,
// Oct 22 2026: "staff just apni salaries, katooti or ku katooti
// hui — deduction ki wajah — dakh skta h"). Pure assembly: the
// figures arrive from computeSalaryLine / the frozen sheet line
// (the SAME numbers the owner's salary sheet shows — this module
// never recomputes pay), and the itemised parts arrive from the
// rows those figures were built from. This module only turns
// them into labelled lines, each deduction carrying its reason,
// and checks the identity the slip documents:
//
//   net = gross + bonuses + commission + overtime + refreshment
//       − absence − advances − fines − advance balance − self orders
//
// Kept DB-free so lib/my-money.test.ts pins the assembly: the
// line sums always tie to the engine's buckets, and to the paisa.

import { formatPaisa } from "./money.ts";

/** The engine figures the view explains (SalaryLineComputation's
 *  money fields, or the frozen sheet line's — same shape). */
export interface MyMoneyFigures {
  days_present: number;
  days_absent: number;
  days_leave: number;
  base_paisa: number;
  absence_deduction_paisa: number;
  advances_paisa: number;
  fines_paisa: number;
  bonuses_paisa: number;
  commission_paisa: number;
  commission_sales_paisa: number;
  staff_advance_deduction_paisa: number;
  staff_advance_outstanding_paisa: number;
  self_order_deduction_paisa: number;
  self_order_outstanding_paisa: number;
  /** Advanced payroll (191) — 0 when advanced payroll is off. */
  overtime_hours: number;
  overtime_paisa: number;
  refreshment_paisa: number;
  net_paisa: number;
}

/** One payroll_adjustments row (kind advance/fine/bonus) — the
 *  month's hand-entered items, each with its recorded reason. */
export interface MyMoneyAdjustment {
  kind: "advance" | "fine" | "bonus";
  amount_paisa: number;
  note: string | null;
  /** YYYY-MM-DD the item was recorded. */
  date: string;
}

/** One tracked advance's share of this month's deduction (FIFO
 *  allocation — or the finalized month's actual settlement). */
export interface MyMoneyAdvancePart {
  given_on: string;
  note: string | null;
  /** What this advance still owed when the month's deduction ran. */
  outstanding_paisa: number;
  /** How much of it this month's salary repays. */
  deducted_paisa: number;
}

/** One self-order's share of this month's dues deduction. */
export interface MyMoneySelfOrderPart {
  order_number: number;
  /** YYYY-MM-DD the order was placed. */
  order_date: string;
  outstanding_paisa: number;
  deducted_paisa: number;
}

export interface MyMoneyLine {
  kind:
    | "gross"
    | "bonus"
    | "commission"
    | "overtime"
    | "refreshment"
    | "absence"
    | "advance_taken"
    | "fine"
    | "advance_balance"
    | "self_order";
  label: string;
  /** The reason / workings, in plain words. Null only for gross
   *  on a per-day setup, whose workings ARE the label detail. */
  detail: string | null;
  amount_paisa: number;
}

export interface MyMoneyAssembly {
  earnings: MyMoneyLine[];
  deductions: MyMoneyLine[];
  /** Plain-language notes that carry no money (paid leave, unpaid
   *  absent days for per-day staff). */
  notes: string[];
  totals: {
    gross_paisa: number;
    additions_paisa: number;
    deductions_paisa: number;
    net_paisa: number;
  };
  /** Still owed AFTER this month's deduction lands. */
  balances_after_paisa: {
    advances: number;
    self_orders: number;
  };
}

const rs = (p: number) => formatPaisa(p);
const dayWord = (n: number) => (n === 1 ? "day" : "days");

function dateNote(date: string, note: string | null): string {
  return note ? `${date} — ${note}` : `${date} — no reason recorded`;
}

export function assembleMyMoney(input: {
  salaryType: "fixed" | "per_day";
  perDayPaisa: number;
  commissionPercent: number;
  figures: MyMoneyFigures;
  adjustments: MyMoneyAdjustment[];
  absentDates: { date: string; half: boolean }[];
  advanceParts: MyMoneyAdvancePart[];
  selfOrderParts: MyMoneySelfOrderPart[];
}): MyMoneyAssembly {
  const f = input.figures;
  const earnings: MyMoneyLine[] = [];
  const deductions: MyMoneyLine[] = [];
  const notes: string[] = [];

  // ---- Gross --------------------------------------------------
  if (input.salaryType === "per_day") {
    earnings.push({
      kind: "gross",
      label: "Gross pay",
      detail: `${f.days_present} ${dayWord(f.days_present)} worked × ${rs(input.perDayPaisa)} per day`,
      amount_paisa: f.base_paisa,
    });
    if (f.days_absent > 0) {
      const dates = input.absentDates
        .map((d) => (d.half ? `${d.date} (half day)` : d.date))
        .join(", ");
      notes.push(
        `Absent ${f.days_absent} ${dayWord(f.days_absent)}${dates ? ` (${dates})` : ""} — per-day salary pays worked days only, so these days are not in the gross pay.`,
      );
    }
  } else {
    earnings.push({
      kind: "gross",
      label: "Gross salary",
      detail: `${f.days_present} ${dayWord(f.days_present)} present this month`,
      amount_paisa: f.base_paisa,
    });
    if (f.days_leave > 0) {
      notes.push(
        `Leave: ${f.days_leave} ${dayWord(f.days_leave)} — approved leave is paid; it never deducts from a fixed salary.`,
      );
    }
  }

  // ---- Additions: every bonus its own line, then commission ---
  for (const a of input.adjustments) {
    if (a.kind !== "bonus") continue;
    earnings.push({
      kind: "bonus",
      label: "Bonus",
      detail: dateNote(a.date, a.note),
      amount_paisa: a.amount_paisa,
    });
  }
  if (f.commission_paisa > 0) {
    earnings.push({
      kind: "commission",
      label: "Commission",
      detail: `${input.commissionPercent}% of ${rs(f.commission_sales_paisa)} sales`,
      amount_paisa: f.commission_paisa,
    });
  }
  // Advanced payroll (191): overtime + refreshment, each its own
  // line (refreshment is never merged into the gross — owner rule).
  if (f.overtime_paisa > 0) {
    earnings.push({
      kind: "overtime",
      label: "Overtime",
      detail: `${f.overtime_hours} overtime hours beyond duty`,
      amount_paisa: f.overtime_paisa,
    });
  }
  if (f.refreshment_paisa > 0) {
    earnings.push({
      kind: "refreshment",
      label: "Refreshment allowance",
      detail: "Separate allowance — not part of the base salary",
      amount_paisa: f.refreshment_paisa,
    });
  }

  // ---- Deductions: each one with its reason -------------------
  if (f.absence_deduction_paisa > 0) {
    const dates = input.absentDates
      .map((d) => (d.half ? `${d.date} (half day)` : d.date))
      .join(", ");
    deductions.push({
      kind: "absence",
      label: "Absence deduction",
      detail: `Absent ${f.days_absent} ${dayWord(f.days_absent)}${dates ? `: ${dates}` : ""}`,
      amount_paisa: f.absence_deduction_paisa,
    });
  }
  for (const a of input.adjustments) {
    if (a.kind === "advance") {
      deductions.push({
        kind: "advance_taken",
        label: "Advance taken this month",
        detail: dateNote(a.date, a.note),
        amount_paisa: a.amount_paisa,
      });
    } else if (a.kind === "fine") {
      deductions.push({
        kind: "fine",
        label: "Fine",
        detail: dateNote(a.date, a.note),
        amount_paisa: a.amount_paisa,
      });
    }
  }
  for (const p of input.advanceParts) {
    if (p.deducted_paisa <= 0) continue;
    deductions.push({
      kind: "advance_balance",
      label: "Advance balance repaid",
      detail: `Advance of ${p.given_on}${p.note ? ` — ${p.note}` : ""} · ${rs(p.outstanding_paisa)} was outstanding`,
      amount_paisa: p.deducted_paisa,
    });
  }
  for (const p of input.selfOrderParts) {
    if (p.deducted_paisa <= 0) continue;
    deductions.push({
      kind: "self_order",
      label: "Self-order dues",
      detail: `Order #${p.order_number} · ${p.order_date} · ${rs(p.outstanding_paisa)} was outstanding`,
      amount_paisa: p.deducted_paisa,
    });
  }

  const additions = earnings
    .filter((l) => l.kind !== "gross")
    .reduce((s, l) => s + l.amount_paisa, 0);
  const deducted = deductions.reduce((s, l) => s + l.amount_paisa, 0);

  return {
    earnings,
    deductions,
    notes,
    totals: {
      gross_paisa: f.base_paisa,
      additions_paisa: additions,
      deductions_paisa: deducted,
      net_paisa: f.net_paisa,
    },
    balances_after_paisa: {
      advances: f.staff_advance_outstanding_paisa - f.staff_advance_deduction_paisa,
      self_orders: f.self_order_outstanding_paisa - f.self_order_deduction_paisa,
    },
  };
}
