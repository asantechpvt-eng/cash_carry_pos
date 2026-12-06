// Retail Top Selling ranking — pure aggregation (Phase 5, Xona
// parity). No DB, no server imports, so lib/retail-top-selling.test.ts
// can cover it directly with node --test.
//
// Ranked by REVENUE descending (Xona's "Top Selling Products"
// ranking); units, bills, average price and profit are shown for the
// same rank so the table answers both "what sells most" and "what
// earns most". Profit is revenue − Σ base_qty × CURRENT cost — the
// gross-profit ESTIMATE convention from lib/retail-dashboard.ts
// (no sale-time cost snapshot is stored) — and is labelled
// "Profit (est.)" wherever it is shown.

export interface TopSellingItemRow {
  product_id: string;
  product_name: string;
  /** The completed sale this line belongs to. */
  sale_id: string;
  /** Quantity sold, in base units. */
  base_qty: number;
  line_total_paisa: number;
  /** The product's CURRENT cost per base unit, integer paisa. */
  cost_paisa: number;
}

export interface TopSellingRow {
  rank: number;
  product_id: string;
  product_name: string;
  units_sold: number;
  /** Distinct completed bills containing the product. */
  bills: number;
  /** revenue ÷ units, integer paisa (0 when nothing sold). */
  avg_price_paisa: number;
  revenue_paisa: number;
  cost_paisa: number;
  /** revenue − cost, at current cost: an ESTIMATE, see above. */
  profit_paisa: number;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/**
 * Rank the products in `items` by revenue, highest first, keeping
 * the best `limit` (default 20). Ties break by units sold, then by
 * product name, so the ranking is stable run to run.
 */
export function computeTopSelling(
  items: readonly TopSellingItemRow[],
  opts: { limit?: number } = {},
): TopSellingRow[] {
  const limit = opts.limit ?? 20;
  const byProduct = new Map<
    string,
    { name: string; units: number; revenue: number; cost: number; bills: Set<string> }
  >();
  for (const item of items) {
    let p = byProduct.get(item.product_id);
    if (!p) {
      p = { name: item.product_name, units: 0, revenue: 0, cost: 0, bills: new Set() };
      byProduct.set(item.product_id, p);
    }
    p.units = round3(p.units + Number(item.base_qty));
    p.revenue += item.line_total_paisa;
    p.cost += Math.round(Number(item.base_qty) * Number(item.cost_paisa));
    p.bills.add(item.sale_id);
  }
  return [...byProduct.entries()]
    .map(([product_id, p]) => ({
      product_id,
      product_name: p.name,
      units_sold: p.units,
      bills: p.bills.size,
      avg_price_paisa: p.units > 0 ? Math.round(p.revenue / p.units) : 0,
      revenue_paisa: p.revenue,
      cost_paisa: p.cost,
      profit_paisa: p.revenue - p.cost,
    }))
    .sort(
      (a, b) =>
        b.revenue_paisa - a.revenue_paisa ||
        b.units_sold - a.units_sold ||
        a.product_name.localeCompare(b.product_name),
    )
    .slice(0, Math.max(1, limit))
    .map((row, i) => ({ rank: i + 1, ...row }));
}

/** Period totals across a computed ranking. */
export function topSellingTotals(rows: readonly TopSellingRow[]): {
  revenue_paisa: number;
  profit_paisa: number;
  units_sold: number;
  bills: number;
} {  return rows.reduce(
    (t, r) => ({
      revenue_paisa: t.revenue_paisa + r.revenue_paisa,
      profit_paisa: t.profit_paisa + r.profit_paisa,
      units_sold: round3(t.units_sold + r.units_sold),
      bills: t.bills + r.bills,
    }),
    { revenue_paisa: 0, profit_paisa: 0, units_sold: 0, bills: 0 },
  );
}

/**
 * Re-rank an already-computed ranking by UNITS sold instead of
 * revenue — the Top Selling page's second view. This re-sorts the
 * SAME rows from the SAME query (computeTopSelling): it is a
 * display order, never a second definition of "top selling".
 * Ties break by revenue, then by product name; ranks are
 * renumbered from 1.
 */
export function sortTopSellingByUnits(
  rows: readonly TopSellingRow[],
): TopSellingRow[] {
  return [...rows]
    .sort(
      (a, b) =>
        b.units_sold - a.units_sold ||
        b.revenue_paisa - a.revenue_paisa ||
        a.product_name.localeCompare(b.product_name),
    )
    .map((row, i) => ({ ...row, rank: i + 1 }));
}
