// Counter History (owner Dec 16, 2026): har system/counter ki
// session history alag — Counter 1, Counter 2 aur owner/main till
// ka hisaab kabhi mix nahi. A session row is one
// (branch, counter_no, business_date) cash-count row; sales are
// matched to it by the SAME triple, so two counters (or the same
// counter number in two branches) can never share a figure.

export interface CounterSessionHistoryRow {
  id: string;
  branch_id: string | null;
  branch_name: string | null;
  counter_no: number;
  business_date: string;
  status: "open" | "closed";
  opened_by_name: string | null;
  counted_by_name: string | null;
  opened_at: string | null;
  closed_at: string | null;
  opening_float_paisa: number;
  bills: number;
  net_sales_paisa: number;
  cash_sales_paisa: number;
  card_sales_paisa: number;
  credit_sales_paisa: number;
  expected_cash_paisa: number | null;
  counted_cash_paisa: number | null;
  variance_paisa: number | null;
  deposit_paisa: number;
  next_float_paisa: number | null;
}

export interface CounterHistorySummary {
  branch_id: string | null;
  branch_name: string | null;
  counter_no: number;
  sessions: number;
  open_sessions: number;
  bills: number;
  net_sales_paisa: number;
  cash_sales_paisa: number;
  variance_paisa: number;
  last_business_date: string | null;
}

/** Group session rows per (branch, counter) — exact sums, no mix. */
export function summarizeCounterHistory(
  rows: CounterSessionHistoryRow[],
): CounterHistorySummary[] {
  const byCounter = new Map<string, CounterHistorySummary>();
  for (const row of rows) {
    const key = `${row.branch_id ?? ""}::${row.counter_no}`;
    let summary = byCounter.get(key);
    if (!summary) {
      summary = {
        branch_id: row.branch_id,
        branch_name: row.branch_name,
        counter_no: row.counter_no,
        sessions: 0,
        open_sessions: 0,
        bills: 0,
        net_sales_paisa: 0,
        cash_sales_paisa: 0,
        variance_paisa: 0,
        last_business_date: null,
      };
      byCounter.set(key, summary);
    }
    summary.sessions += 1;
    if (row.status === "open") summary.open_sessions += 1;
    summary.bills += row.bills;
    summary.net_sales_paisa += row.net_sales_paisa;
    summary.cash_sales_paisa += row.cash_sales_paisa;
    summary.variance_paisa += row.variance_paisa ?? 0;
    if (
      summary.last_business_date === null ||
      row.business_date > summary.last_business_date
    ) {
      summary.last_business_date = row.business_date;
    }
  }
  return [...byCounter.values()].sort(
    (a, b) =>
      (a.branch_name ?? "").localeCompare(b.branch_name ?? "") ||
      a.counter_no - b.counter_no,
  );
}
