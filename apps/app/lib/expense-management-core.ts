// Complete expense management (Train 36B, 072) — the PURE core:
// the design's rules as data + functions with no database and no
// path aliases, so lib/expense-management.test.ts can pin them
// directly. lib/expense-management.ts re-exports everything here and
// adds the database halves.
//
// The rules:
//   * Two AUTO lines are computed, never recorded by hand: stock
//     purchases and finalized salaries. Their categories are seeded
//     as system categories (AUTO_CATEGORY_NAMES); manual expenses
//     sitting in them are excluded from the manual total so nothing
//     is ever counted twice.
//   * The P&L expense line is manual + salaries — NEVER stock
//     purchases, whose cost already reaches the P&L through Food
//     cost (the design's double-counting rule).
//   * A salary sheet counts in a period only when its whole month
//     lies inside it (sheets are monthly figures, never sliced).
//   * A recurring draft is due once the template's day has arrived
//     in the month and the month has no resolution (confirm/dismiss)
//     — the decision that makes lazy generation idempotent.

/** The categories whose money is computed, not recorded by hand. */
export const AUTO_CATEGORY_NAMES: readonly string[] = [
  "Salaries",
  "Stock Purchases",
];

/** An AUTO category is one of the seeded system categories carrying
 *  money the AUTO lines compute. A tenant's own hand-made category
 *  that merely shares the name (is_system = false) is NOT auto —
 *  its expenses stay manual. */
export function isAutoCategory(cat: {
  name: string;
  is_system: boolean;
}): boolean {
  return (
    cat.is_system &&
    AUTO_CATEGORY_NAMES.some(
      (n) => n.toLowerCase() === cat.name.trim().toLowerCase(),
    )
  );
}

export interface ExpenseSeed {
  name: string;
  /** Existing system names that already satisfy this seed — if any
   *  is present (case-insensitive), the seed is skipped. */
  coveredBy: string[];
  /** Chart account CODE to map the category to when seeded
   *  (lib/accounting.ts ACCOUNT_CODES: salaryExpense = "5300",
   *  inventory = "1200"). */
  accountCode?: string;
  /** No accountCode and not covered → a fresh expense account is
   *  created, exactly like POST /api/accounting/categories does. */
  freshAccount?: boolean;
  system: boolean;
}

export const EXPENSE_SEED_CATEGORIES: readonly ExpenseSeed[] = [
  // Already seeded for every tenant by ensureChartOfAccounts
  // (DEFAULT_CATEGORIES) — listed so the full design set is visible
  // in one place; the coveredBy check makes these no-ops.
  { name: "Rent", coveredBy: ["Rent"], system: true },
  {
    name: "Electricity & Utilities",
    coveredBy: ["Utilities", "Electricity & Utilities"],
    system: true,
  },
  { name: "Gas", coveredBy: ["Gas"], freshAccount: true, system: false },
  {
    name: "Salaries",
    coveredBy: ["Salaries"],
    accountCode: "5300",
    system: true,
  },
  {
    name: "Stock Purchases",
    coveredBy: ["Stock Purchases"],
    accountCode: "1200",
    system: true,
  },
  {
    name: "Maintenance & Repair",
    coveredBy: ["Repairs & Maintenance", "Maintenance & Repair"],
    system: true,
  },
  { name: "Marketing", coveredBy: ["Marketing"], system: true },
  { name: "Transport", coveredBy: ["Transport"], freshAccount: true, system: false },
  { name: "Other", coveredBy: ["Miscellaneous", "Other"], system: true },
];

/** First and last day of a 'YYYY-MM' month (leap-aware). */
export function monthBounds(period: string): { start: string; end: string } {
  const [y, m] = period.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return {
    start: `${period}-01`,
    end: `${period}-${String(last).padStart(2, "0")}`,
  };
}

/** The salary-sheet attribution rule: a sheet counts in a period
 *  only when its whole month lies inside the period. */
export function monthFullyWithin(
  period: string,
  from: string,
  to: string,
): boolean {
  const b = monthBounds(period);
  return b.start >= from && b.end <= to;
}

/** The expense date a recurring draft lands on: the template's
 *  day-of-month clamped to the month's length (a "31st" template
 *  drafts on Feb 28/29). */
export function clampDayToMonth(month: string, dayOfMonth: number): string {
  const { end } = monthBounds(month);
  const last = Number(end.slice(8, 10));
  const day = Math.min(Math.max(dayOfMonth, 1), last);
  return `${month}-${String(day).padStart(2, "0")}`;
}

/** A draft is due once the template's day has arrived in the month
 *  of `today` (a trading-day string from the canonical helpers).
 *  The day is CLAMPED first: a "31st" template falls due on Feb 28 —
 *  without the clamp it would never fall due in a short month and
 *  would silently roll into the next month instead. */
export function isDraftDue(dayOfMonth: number, today: string): boolean {
  const effective = clampDayToMonth(today.slice(0, 7), dayOfMonth);
  return Number(effective.slice(8, 10)) <= Number(today.slice(8, 10));
}

export interface RecurringTemplateLike {
  id: string;
  branch_id: string;
  category_id: string;
  category_name?: string;
  amount_paisa: number;
  day_of_month: number;
  note: string | null;
  paid_from: "cash" | "bank";
  is_active: boolean;
}

export interface RecurringDraft {
  template_id: string;
  month: string;
  expense_date: string;
  branch_id: string;
  category_id: string;
  category_name: string | null;
  amount_paisa: number;
  note: string | null;
  paid_from: "cash" | "bank";
}

/** Draft resolution — the idempotency decision, kept pure: a draft
 *  is due for (template, month) when the template is active, its day
 *  has arrived, and no resolution row exists for that month. The
 *  resolution row is written by confirm/dismiss (UNIQUE in the DB),
 *  so re-reading any number of times, by any number of users, yields
 *  the draft exactly until it is resolved — and never after. */
export function resolveDraft(
  template: RecurringTemplateLike,
  today: string,
  resolvedMonths: ReadonlySet<string>,
): RecurringDraft | null {
  if (!template.is_active) return null;
  const month = today.slice(0, 7);
  if (resolvedMonths.has(month)) return null;
  if (!isDraftDue(template.day_of_month, today)) return null;
  return {
    template_id: template.id,
    month,
    expense_date: clampDayToMonth(month, template.day_of_month),
    branch_id: template.branch_id,
    category_id: template.category_id,
    category_name: template.category_name ?? null,
    amount_paisa: template.amount_paisa,
    note: template.note,
    paid_from: template.paid_from,
  };
}

export interface ExpenseTotals {
  manual_paisa: number;
  stock_purchases_paisa: number;
  salaries_paisa: number;
  /** What the P&L counts as expenses: manual + salaries. Stock
   *  purchases are DELIBERATELY absent — their cost is already in
   *  Food cost (the design's double-counting rule). */
  pnl_expenses_paisa: number;
}

export function combineExpenseTotals(input: {
  manual_paisa: number;
  stock_purchases_paisa: number;
  salaries_paisa: number;
}): ExpenseTotals {
  return {
    manual_paisa: input.manual_paisa,
    stock_purchases_paisa: input.stock_purchases_paisa,
    salaries_paisa: input.salaries_paisa,
    pnl_expenses_paisa: input.manual_paisa + input.salaries_paisa,
  };
}

export interface PnlComposition {
  sales_paisa: number;
  food_cost_paisa: number;
  gross_profit_paisa: number;
  expenses_paisa: number;
  net_profit_paisa: number;
}

/** The P&L arithmetic, pure: Sales − Food cost = Gross profit;
 *  Gross − Expenses (manual + salaries, see combineExpenseTotals) =
 *  Net. A negative net is a loss and is returned as-is. */
export function composePnl(input: {
  sales_paisa: number;
  food_cost_paisa: number;
  manual_expenses_paisa: number;
  salaries_paisa: number;
}): PnlComposition {
  const gross = input.sales_paisa - input.food_cost_paisa;
  const expenses = input.manual_expenses_paisa + input.salaries_paisa;
  return {
    sales_paisa: input.sales_paisa,
    food_cost_paisa: input.food_cost_paisa,
    gross_profit_paisa: gross,
    expenses_paisa: expenses,
    net_profit_paisa: gross - expenses,
  };
}
