// Owner Clarity — the "at a glance" strip on the Accounting
// Dashboard (/owner-dashboard): five LIVE figures for the current
// period — Sales, Stock in, Stock out, Expenses, Estimated profit —
// plus the expenses breakdown (category totals + recent entries).
//
// This module is the PURE half (period selection, the stock in/out
// sign split, the profit formula, expense grouping). The DB
// aggregation lives in lib/owner-glance-server.ts and feeds these
// helpers the raw values, so the math that is unit-tested here is
// the math the page runs.
//
// Provenance (each figure is a canonical source's figure, never a
// second definition):
//   Sales      lib/reports.ts dailySales() net (gross − refunds) —
//              the Daily Sales report's own total for the period.
//   Stock in   Σ stock_movements.value_paisa over rows with a
//   Stock out  positive value (in) / |Σ over rows with a negative
//              value| (out). A movement's value_paisa carries its
//              qty's sign (lib/inventory.ts), so the sign split IS
//              the in/out split of the stock ledger.
//   Expenses   Σ expenses.amount_paisa over ACTIVE rows of the
//              existing expense store (the Accounting → Expenses
//              list), grouped by its expense_categories.
//   Estimated  Sales − Stock out − Expenses. A LIVE estimate,
//   profit     labelled as such: the official profit is the posted
//              journal P&L (Accounting, after Post Day), which this
//              strip never touches.
//
// Period semantics match the rest of the app: trading days ARE
// the Asia/Karachi calendar date (midnight boundary — owner
// decision Oct 21, 2026; lib/reports.ts tradingDayOf for
// timestamps; expense_date is already a plain calendar date).
// Bounds come from SQL (see owner-glance-server.ts, mirroring the
// bounds query in lib/owner-dashboard.ts); this module only
// selects the window.

export type GlancePreset = "today" | "week" | "month";

export const GLANCE_PRESETS: { key: GlancePreset; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "week", label: "This week" },
  { key: "month", label: "This month" },
];

export function isGlancePreset(v: string | null): v is GlancePreset {
  return v === "today" || v === "week" || v === "month";
}

/** Karachi calendar bounds, computed in SQL by the server module:
 *  `today` is the current calendar day (the trading day, midnight
 *  boundary); `weekFrom` the Monday of the current week (never
 *  after `today`); `monthFrom` the 1st of the current month (never
 *  after `today`). */
export interface GlanceBounds {
  today: string;
  weekFrom: string;
  monthFrom: string;
}

export interface GlancePeriod {
  preset: GlancePreset;
  from: string;
  to: string;
}

/** The period window for a preset: today is the single current
 *  trading day; week runs Monday → today; month runs the 1st →
 *  today — the same windows the Owner Dashboard presets use. */
export function glancePeriod(
  preset: GlancePreset,
  bounds: GlanceBounds,
): GlancePeriod {
  switch (preset) {
    case "week":
      return { preset, from: bounds.weekFrom, to: bounds.today };
    case "month":
      return { preset, from: bounds.monthFrom, to: bounds.today };
    default:
      return { preset, from: bounds.today, to: bounds.today };
  }
}

/** One movement value split by sign: a positive value is stock IN,
 *  a negative value is stock OUT (returned as a positive amount),
 *  zero is neither. */
export function splitMovementValue(valuePaisa: number): {
  inPaisa: number;
  outPaisa: number;
} {
  if (valuePaisa > 0) return { inPaisa: valuePaisa, outPaisa: 0 };
  if (valuePaisa < 0) return { inPaisa: 0, outPaisa: -valuePaisa };
  return { inPaisa: 0, outPaisa: 0 };
}

/** Stock in/out totals over signed movement values. Invariant:
 *  inPaisa − outPaisa === Σ values (the ledger's net movement). */
export function sumStockInOut(values: Iterable<number>): {
  stockInPaisa: number;
  stockOutPaisa: number;
} {
  let stockInPaisa = 0;
  let stockOutPaisa = 0;
  for (const v of values) {
    const s = splitMovementValue(v);
    stockInPaisa += s.inPaisa;
    stockOutPaisa += s.outPaisa;
  }
  return { stockInPaisa, stockOutPaisa };
}

/** The glance profit: what was sold, minus the stock that left the
 *  store, minus the recorded expenses. Nothing else is subtracted
 *  here — payroll/rider lines belong to the posted P&L below. */
export function estimatedProfitPaisa(
  salesPaisa: number,
  stockOutPaisa: number,
  expensesPaisa: number,
): number {
  return salesPaisa - stockOutPaisa - expensesPaisa;
}

export interface ExpenseAmountRow {
  category_id: string;
  category_name: string;
  amount_paisa: number;
}

export interface ExpenseCategoryTotal {
  category_id: string;
  category_name: string;
  entries: number;
  total_paisa: number;
}

/** Category totals over expense rows: grouped by category, entry
 *  counts kept, sorted by total (largest first), name as the
 *  tie-break so the order is stable. */
export function groupExpensesByCategory(
  rows: ExpenseAmountRow[],
): ExpenseCategoryTotal[] {
  const byId = new Map<string, ExpenseCategoryTotal>();
  for (const r of rows) {
    const cur = byId.get(r.category_id);
    if (cur) {
      cur.entries += 1;
      cur.total_paisa += r.amount_paisa;
    } else {
      byId.set(r.category_id, {
        category_id: r.category_id,
        category_name: r.category_name,
        entries: 1,
        total_paisa: r.amount_paisa,
      });
    }
  }
  return [...byId.values()].sort(
    (a, b) =>
      b.total_paisa - a.total_paisa ||
      a.category_name.localeCompare(b.category_name),
  );
}

/** The period's recorded-expenses total over the same rows the
 *  category grouping consumes — the two can never disagree. */
export function sumExpensesPaisa(rows: ExpenseAmountRow[]): number {
  return rows.reduce((a, r) => a + r.amount_paisa, 0);
}

// ---------------------------------------------------------------------------
// The glance payload (produced by lib/owner-glance-server.ts,
// rendered by app/owner-dashboard/OwnerGlance.tsx).
// ---------------------------------------------------------------------------
export interface GlanceRecentExpense {
  id: string;
  expense_date: string;
  category_name: string;
  note: string | null;
  amount_paisa: number;
  branch_name: string;
  created_by_name: string;
}

export interface OwnerGlanceData {
  period: GlancePeriod;
  /** dailySales net (gross − refunds) — the Reports figure. */
  sales_paisa: number;
  stock_in_paisa: number;
  stock_out_paisa: number;
  expenses_paisa: number;
  estimated_profit_paisa: number;
  expenses_by_category: ExpenseCategoryTotal[];
  expenses_recent: GlanceRecentExpense[];
}
