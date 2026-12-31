// Retail Month Closing — pure helpers (owner order Nov 29, 2026:
// "month closing ka b"). The DB work lives in
// lib/retail-month-close-store.ts; this file only validates the
// 'YYYY-MM' month string and derives its date bounds, so the UI,
// the API and the tests all share one definition.

export const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function isValidMonth(month: unknown): month is string {
  return typeof month === "string" && MONTH_RE.test(month);
}

/** 'YYYY-MM-DD' → its 'YYYY-MM' month. */
export function monthOf(dateStr: string): string {
  return dateStr.slice(0, 7);
}

/** First and last calendar dates of a 'YYYY-MM' month (inclusive). */
export function monthBounds(month: string): { from: string; to: string } {
  const year = Number(month.slice(0, 4));
  const mon = Number(month.slice(5, 7));
  const lastDay = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  const mm = String(mon).padStart(2, "0");
  return {
    from: `${year}-${mm}-01`,
    to: `${year}-${mm}-${String(lastDay).padStart(2, "0")}`,
  };
}

/** The month after a 'YYYY-MM' month (exclusive upper bound helper). */
export function nextMonth(month: string): string {
  const year = Number(month.slice(0, 4));
  const mon = Number(month.slice(5, 7));
  const d = new Date(Date.UTC(year, mon, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export interface MonthSummary {
  month: string;
  sales_count: number;
  sales_total_paisa: number;
  /** Sales total minus batch cost of what was sold (same basis as
   *  the G product-profit report: retail_sale_batches × batch cost). */
  profit_paisa: number;
  expenses_paisa: number;
  /** Other income in the month (incl. Cash Extra hits, 207) —
   *  the A-01 "Add: Other income" basis. Optional so snapshots
   *  frozen before 207 still read. */
  other_income_paisa?: number;
  cash_counts: number;
  cash_variance_paisa: number;
  /** Customer outstanding at month end (all khata up to month end). */
  receivables_paisa: number;
  /** Supplier payable at month end (posted GRNs + supplier ledger
   *  − sent purchase returns, up to month end — the A-05 basis). */
  payables_paisa: number;
}

export function parseMonthCloseBody(
  body: Record<string, unknown>,
): { month: string; password: string } | { error: string } {
  if (!isValidMonth(body.month)) {
    return { error: "Month must be in YYYY-MM format" };
  }
  const password = body.password;
  if (typeof password !== "string" || password.length === 0) {
    return { error: "Enter your password to confirm" };
  }
  return { month: body.month, password };
}
