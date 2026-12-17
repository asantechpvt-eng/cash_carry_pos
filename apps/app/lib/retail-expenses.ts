// Retail Expenses — pure rules (Xona full-parity, Nov 2026):
// the 8 date-filter presets, their date ranges, the footer
// labels, and the 3-field add-form validation. No I/O here, so
// the list page, the add page and the API route all share one
// definition of every preset — a chip click, the KPI card, the
// footer label and the export can never disagree about what a
// filter means.
//
// Ranges are computed from a "today" YYYY-MM-DD string (Asia/
// Karachi on the server, the browser's local day on the client —
// both pass the same shape, so the maths is identical). All
// arithmetic is UTC-day based on the string, never on a local
// Date, so a Karachi evening never shifts a boundary.

export const EXPENSE_NAME_MAX = 100;

export const EXPENSE_FILTERS = [
  "all",
  "today",
  "yesterday",
  "last7",
  "thisMonth",
  "lastMonth",
  "thisYear",
  "lastYear",
] as const;

export type ExpenseFilter = (typeof EXPENSE_FILTERS)[number];

export const EXPENSE_FILTER_LABELS: Record<ExpenseFilter, string> = {
  all: "All",
  today: "Today",
  yesterday: "Yesterday",
  last7: "Last 7 Days",
  thisMonth: "This Month",
  lastMonth: "Last Month",
  thisYear: "This Year",
  lastYear: "Last Year",
};

/** Footer label for a filter, Xona's wording: "TODAY TOTAL EXPENSE". */
export const EXPENSE_FILTER_FOOTER_LABELS: Record<ExpenseFilter, string> = {
  all: "ALL TOTAL EXPENSE",
  today: "TODAY TOTAL EXPENSE",
  yesterday: "YESTERDAY TOTAL EXPENSE",
  last7: "LAST 7 DAYS TOTAL EXPENSE",
  thisMonth: "THIS MONTH TOTAL EXPENSE",
  lastMonth: "LAST MONTH TOTAL EXPENSE",
  thisYear: "THIS YEAR TOTAL EXPENSE",
  lastYear: "LAST YEAR TOTAL EXPENSE",
};

export function isExpenseFilter(value: unknown): value is ExpenseFilter {
  return (
    typeof value === "string" &&
    (EXPENSE_FILTERS as readonly string[]).includes(value)
  );
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isRealDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function parseDay(s: string): { y: number; m: number; d: number } {
  const [y, m, d] = s.split("-").map(Number);
  return { y, m, d };
}

function fmt(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function addDays(s: string, n: number): string {
  const { y, m, d } = parseDay(s);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return fmt(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

function lastDayOfMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/**
 * The inclusive [from, to] date range a preset covers for a given
 * "today". "all" has no bounds (null = unbounded both ends); the
 * API turns it into the widest range the table can hold.
 */
export function resolveExpenseFilterRange(
  filter: ExpenseFilter,
  today: string,
): { from: string | null; to: string | null } {
  const { y, m } = parseDay(today);
  switch (filter) {
    case "all":
      return { from: null, to: null };
    case "today":
      return { from: today, to: today };
    case "yesterday": {
      const d = addDays(today, -1);
      return { from: d, to: d };
    }
    case "last7":
      return { from: addDays(today, -6), to: today };
    case "thisMonth":
      return { from: fmt(y, m, 1), to: today };
    case "lastMonth": {
      const py = m === 1 ? y - 1 : y;
      const pm = m === 1 ? 12 : m - 1;
      return { from: fmt(py, pm, 1), to: fmt(py, pm, lastDayOfMonth(py, pm)) };
    }
    case "thisYear":
      return { from: fmt(y, 1, 1), to: today };
    case "lastYear":
      return { from: fmt(y - 1, 1, 1), to: fmt(y - 1, 12, 31) };
  }
}

/** "PKR 1,234" / "PKR 1,234.50" — Xona's KPI/footer format. */
export function formatPKR(paisa: number): string {
  const sign = paisa < 0 ? "-" : "";
  const abs = Math.abs(paisa);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  return `PKR ${sign}${whole.toLocaleString("en-PK")}${
    frac ? `.${String(frac).padStart(2, "0")}` : ""
  }`;
}

// ---------------------------------------------------------------------------
// Shared SQL + totals (store + dashboard + export agree by construction)
// ---------------------------------------------------------------------------

/**
 * The manual-expense predicate — the ONE definition of "a
 * hand-recorded expense". AUTO categories (Salaries, Stock
 * Purchases — lib/expense-management-core.ts AUTO_CATEGORY_NAMES)
 * carry money the system computes, not money a person recorded,
 * so they are excluded from the manual total. This is the exact
 * predicate the dashboard TOTAL EXPENSE KPI uses, factored out
 * here (pure — no DB import) so the dashboard, the Expenses page
 * and the export can never drift into two definitions: same
 * fragment, same totals.
 */
export const MANUAL_EXPENSE_CATEGORY_SQL =
  `NOT (c.is_system AND lower(btrim(c.name)) IN ('salaries', 'stock purchases'))`;

/**
 * The Expenses list query (the same LIST_COLS the accounting API
 * lists — the store supplies the column list). manualOnly adds
 * the predicate, so the list, the by-category totals and the
 * footer total all agree — and agree with the dashboard's month
 * total for the same range. The Reports section keeps
 * manualOnly=false, so its by-category view is unchanged.
 */
export function buildRetailExpensesListQuery(args: {
  listCols: string;
  from: string;
  to: string;
  manualOnly?: boolean;
  // (Mix audit Dec 17, B2) Branch lock: bound staff list only
  // their branch's expenses. Null/absent = all branches.
  branchId?: string | null;
}): { text: string; values: (string | null)[] } {
  const manualClause = args.manualOnly
    ? ` AND ${MANUAL_EXPENSE_CATEGORY_SQL}`
    : "";
  return {
    text: `SELECT ${args.listCols}
       FROM expenses e
       JOIN branches b ON b.id = e.branch_id
       JOIN expense_categories c ON c.id = e.category_id
       JOIN accounts a ON a.id = e.account_id
       JOIN users u ON u.id = e.created_by
       LEFT JOIN retail_banks rb ON rb.id = e.bank_id
       LEFT JOIN h_office_accounts h ON h.id = e.h_office_account_id
      WHERE e.expense_date >= $1::date AND e.expense_date <= $2::date${manualClause}
        AND ($3::uuid IS NULL OR e.branch_id = $3)
      ORDER BY e.expense_date DESC, e.created_at DESC
      LIMIT 500`,
    values: [args.from, args.to, args.branchId ?? null],
  };
}

/** The dashboard TOTAL EXPENSE KPI, as a direct SUM. */
export function buildManualExpenseTotalQuery(args: {
  from: string;
  to: string;
  branchId?: string | null;
}): { text: string; values: (string | null)[] } {
  return {
    text: `SELECT COALESCE(SUM(e.amount_paisa), 0) AS total_paisa
       FROM expenses e
       JOIN expense_categories c ON c.id = e.category_id
      WHERE e.status = 'active'
        AND e.expense_date >= $1::date
        AND e.expense_date <= $2::date
        AND ${MANUAL_EXPENSE_CATEGORY_SQL}
        AND ($3::uuid IS NULL OR e.branch_id = $3)`,
    values: [args.from, args.to, args.branchId ?? null],
  };
}

export interface ExpenseTotalRow {
  amount_paisa: number;
  status: string;
  category_name: string;
}

/** Paid From, as the Expenses page shows it (exact labels). */
export const PAID_FROM_LABELS: Record<string, string> = {
  cash: "Cash",
  bank: "Bank Transfer",
  card: "Card",
  h_office: "Head Office",
  owner_pocket: "ACC Account",
};

export interface PaidFromTotals {
  cash: number;
  bank: number;
  card: number;
  h_office: number;
  other: number;
  total: number;
  count: number;
}

/**
 * Totals by Paid From over fetched rows (owner Dec 12, 2026:
 * the premium Expenses page shows what Cash / Bank Transfer /
 * Card / Head Office each paid). Active rows only — a voided row
 * stays listed for the audit trail but never counts, the same
 * rule as summarizeRetailExpenseRows. Legacy owner_pocket rows
 * land in `other` (the method no longer exists, but old rows do).
 */
export function summarizePaidFrom(
  rows: { amount_paisa: number; status: string; paid_from: string }[],
): PaidFromTotals {
  const out: PaidFromTotals = {
    cash: 0,
    bank: 0,
    card: 0,
    h_office: 0,
    other: 0,
    total: 0,
    count: 0,
  };
  for (const e of rows) {
    if (e.status !== "active") continue;
    out.total += e.amount_paisa;
    out.count += 1;
    if (e.paid_from === "cash") out.cash += e.amount_paisa;
    else if (e.paid_from === "bank") out.bank += e.amount_paisa;
    else if (e.paid_from === "card") out.card += e.amount_paisa;
    else if (e.paid_from === "h_office") out.h_office += e.amount_paisa;
    else out.other += e.amount_paisa;
  }
  return out;
}

/**
 * The Reports shortcut from the Expenses page: the A-06 Shop
 * Accounting Transaction / Expense Report, deep-linked with the
 * page's current range and manual=1 — so the report lands on the
 * SAME figures as the page (manual-only, AUTO categories
 * excluded), never the all-rows view.
 */
export function expenseReportHref(from: string, to: string): string {
  return `/retail/reports?report=expenses&from=${from}&to=${to}&manual=1`;
}

export interface ExpenseCategoryTotal {
  category: string;
  total_paisa: number;
  count: number;
}

/**
 * By-category totals over fetched rows: active rows only (a
 * voided row stays listed for the audit trail but never counts),
 * sorted by total descending. total_paisa is the sum of the
 * active rows — the figure the Expenses page KPI and footer
 * show, and the figure the dashboard SUM must equal for the
 * same range (reconciliation test in retail-expenses.test.ts).
 */
export function summarizeRetailExpenseRows(rows: ExpenseTotalRow[]): {
  by_category: ExpenseCategoryTotal[];
  total_paisa: number;
} {
  const byCategoryMap = new Map<string, ExpenseCategoryTotal>();
  for (const e of rows) {
    if (e.status !== "active") continue;
    const c = byCategoryMap.get(e.category_name) ?? {
      category: e.category_name,
      total_paisa: 0,
      count: 0,
    };
    c.total_paisa += e.amount_paisa;
    c.count += 1;
    byCategoryMap.set(e.category_name, c);
  }
  const by_category = [...byCategoryMap.values()].sort(
    (a, b) => b.total_paisa - a.total_paisa,
  );
  return {
    by_category,
    total_paisa: by_category.reduce((s, c) => s + c.total_paisa, 0),
  };
}

export interface ExpenseFormInput {
  name: string;
  /** Rupees as typed (string from the input, or a number). */
  amount: string | number;
  /** YYYY-MM-DD. */
  date: string;
}

export interface ExpenseFormErrors {
  name?: string;
  amount?: string;
  date?: string;
}

/**
 * The add-expense form's validation, in plain language. The Save
 * button is disabled while any error is present; the API route
 * re-runs exactly this check server-side, so a client bypass
 * cannot create a nameless, zero or future-dated expense.
 *
 * Rules (Xona-verified): name required, max 100 chars; amount
 * required, a positive number; date required, a real date, never
 * in the future (against the same "today" the range presets use).
 */
export function validateExpenseForm(
  input: ExpenseFormInput,
  today: string,
): ExpenseFormErrors {
  const errors: ExpenseFormErrors = {};
  const name = input.name.trim();
  if (!name) {
    errors.name = "Enter an expense name.";
  } else if (name.length > EXPENSE_NAME_MAX) {
    errors.name = `Expense name must be ${EXPENSE_NAME_MAX} characters or fewer.`;
  }
  const amount =
    typeof input.amount === "number"
      ? input.amount
      : Number(String(input.amount).trim());
  if (
    String(input.amount).trim() === "" ||
    !Number.isFinite(amount) ||
    amount <= 0
  ) {
    errors.amount = "Enter an amount greater than 0.";
  }
  if (!input.date || !isRealDate(input.date)) {
    errors.date = "Pick a valid expense date.";
  } else if (input.date > today) {
    errors.date = "Expense date cannot be in the future.";
  }
  return errors;
}

/** Save is enabled exactly when the form has no errors. */
export function isExpenseFormComplete(
  input: ExpenseFormInput,
  today: string,
): boolean {
  return Object.keys(validateExpenseForm(input, today)).length === 0;
}
