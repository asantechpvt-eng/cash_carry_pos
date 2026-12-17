// Retail monthly sales / profit — pure aggregation (Phase 5, Xona
// parity). No DB, no server imports, so lib/retail-monthly.test.ts
// can cover it directly with node --test.
//
// One row per calendar month (Jan–Dec) of the requested year, from
// the completed retail_sales of that year and their lines valued at
// the products' CURRENT cost — the same gross-profit ESTIMATE
// convention as lib/retail-dashboard.ts (037/036 store no sale-time
// cost snapshot), so the chart is labelled "profit (est.)" on screen
// and in every export. Days are Asia/Karachi calendar days, the
// day-close rule; the store hands rows already dated that way.

export const MONTH_LABELS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
] as const;

export interface MonthlySaleRow {
  /** YYYY-MM-DD (tenant calendar day). */
  date: string;
  status: string;
  total_paisa: number;
}

export interface MonthlyItemRow {
  /** YYYY-MM-DD (its sale's tenant calendar day). */
  date: string;
  /** Quantity sold, in base units. */
  base_qty: number;
  /** The product's CURRENT cost per base unit, integer paisa. */
  cost_paisa: number | null;
}

export interface MonthlyRow {
  /** "2026-01". */
  month: string;
  label: string;
  revenue_paisa: number;
  cost_paisa: number | null;
  /** revenue − cost, at current cost: an ESTIMATE, see above. */
  profit_paisa: number | null;
  bills: number;
}

function roundPaisa(n: number): number {
  return Math.round(n);
}

/**
 * Twelve rows (Jan–Dec of `year`), oldest first. Rows outside the
 * year, non-completed sales, and items whose sale is not completed
 * are ignored — the caller passes only the year's rows, but the
 * guard keeps a stray row from leaking into a month.
 */
export function computeMonthlySalesProfit(args: {
  sales: readonly MonthlySaleRow[];
  items: readonly MonthlyItemRow[];
  year: number;
}): MonthlyRow[] {
  const rows: MonthlyRow[] = MONTH_LABELS.map((label, i) => ({
    month: `${args.year}-${String(i + 1).padStart(2, "0")}`,
    label,
    revenue_paisa: 0,
    cost_paisa: 0,
    profit_paisa: 0,
    bills: 0,
  }));
  const completedByDate = new Set<string>();
  for (const sale of args.sales) {
    if (sale.status !== "completed") continue;
    if (!sale.date.startsWith(`${args.year}-`)) continue;
    completedByDate.add(sale.date);
    const monthIdx = Number(sale.date.slice(5, 7)) - 1;
    if (monthIdx < 0 || monthIdx > 11) continue;
    rows[monthIdx].revenue_paisa += sale.total_paisa;
    rows[monthIdx].bills += 1;
  }
  for (const item of args.items) {
    if (!completedByDate.has(item.date)) continue;
    const monthIdx = Number(item.date.slice(5, 7)) - 1;
    if (monthIdx < 0 || monthIdx > 11) continue;
    rows[monthIdx].cost_paisa = (rows[monthIdx].cost_paisa ?? 0) + roundPaisa(
      Number(item.base_qty) * Number(item.cost_paisa),
    );
  }
  for (const row of rows) row.profit_paisa = row.revenue_paisa - (row.cost_paisa ?? 0);
  return rows;
}

/** Calendar-year totals for a computed twelve months. */
export function monthlyTotals(months: readonly MonthlyRow[]): {
  revenue_paisa: number;
  cost_paisa: number;
  profit_paisa: number;
  bills: number;
} {
  return months.reduce(
    (t, m) => ({
      revenue_paisa: t.revenue_paisa + m.revenue_paisa,
      cost_paisa: t.cost_paisa + (m.cost_paisa ?? 0),
      profit_paisa: t.profit_paisa + (m.profit_paisa ?? 0),
      bills: t.bills + m.bills,
    }),
    { revenue_paisa: 0, cost_paisa: 0, profit_paisa: 0, bills: 0 },
  );
}
