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
  cost_paisa: number | null;
  /** The product's category ("" = uncategorised). Optional: older
   *  callers pass sale lines without it. */
  category?: string;
}

export interface TopSellingRow {
  rank: number;
  product_id: string;
  product_name: string;
  /** The product's category ("" = uncategorised). */
  category: string;
  units_sold: number;
  /** Distinct completed bills containing the product. */
  bills: number;
  /** revenue ÷ units, integer paisa (0 when nothing sold). */
  avg_price_paisa: number;
  revenue_paisa: number;
  cost_paisa: number | null;
  /** revenue − cost, at current cost: an ESTIMATE, see above. */
  profit_paisa: number | null;
  /** Units on hand across batches right now (0 when unknown). */
  stock_qty: number;
  /** Units sold per day over the window (units ÷ days). */
  daily_rate: number;
  /** Days the current stock lasts at the window's daily rate
   *  (stock ÷ daily rate, 1 decimal) — null when nothing sold. */
  days_cover: number | null;
  /** Reorder flag from the cover: "order" below
   *  REORDER_COVER_DAYS, "low" below LOW_COVER_DAYS, "ok" above,
   *  "unknown" when no cover could be computed. */
  reorder_status: ReorderStatus;
}

export type ReorderStatus = "order" | "low" | "ok" | "unknown";

/** Stock cover below this many days means "Order now" (red). */
export const REORDER_COVER_DAYS = 7;
/** Stock cover below this many days means "Low stock" (amber). */
export const LOW_COVER_DAYS = 14;

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** The label shown for a reorder status, on screen and in exports. */
export function reorderStatusLabel(status: string): string {
  return status === "order" ? "Order now" : status === "low" ? "Low stock" : status === "ok" ? "OK" : "—";
}

/**
 * Stock cover for one product: how many units sell per day over
 * the window, how many days the stock on hand lasts at that rate,
 * and the reorder flag. Pure, so the tests pin the thresholds:
 * cover < 7 days = "order", < 14 = "low", otherwise "ok"; no sales
 * in the window means no rate and no cover ("unknown").
 */
export function computeStockCover(
  stockQty: number,
  unitsSold: number,
  days: number,
): { daily_rate: number; days_cover: number | null; reorder_status: ReorderStatus } {
  const stock = Number.isFinite(stockQty) && stockQty > 0 ? stockQty : 0;
  const daily_rate = days > 0 && unitsSold > 0 ? round2(unitsSold / days) : 0;
  if (daily_rate <= 0) {
    return { daily_rate: 0, days_cover: null, reorder_status: "unknown" };
  }
  // Cover from the UNROUNDED rate (stock × days ÷ units) — the
  // rounded daily rate is display-only; using it here would skew
  // slow sellers (e.g. 1 unit in 30 days: 300 days, not 333).
  const days_cover = round1((stock * days) / unitsSold);
  const reorder_status: ReorderStatus =
    days_cover < REORDER_COVER_DAYS ? "order" : days_cover < LOW_COVER_DAYS ? "low" : "ok";
  return { daily_rate, days_cover, reorder_status };
}

/**
 * Attach current stock + cover to already-ranked rows. `stockById`
 * maps product id → units on hand (missing = 0). Ranks and figures
 * are untouched — only the stock columns are added.
 */
export function attachStockCover(
  rows: readonly TopSellingRow[],
  stockById: ReadonlyMap<string, number> | Record<string, number>,
  days: number,
): TopSellingRow[] {
  const get = (id: string): number => {
    // NOTE (Dec 8, 2026): the `as Record` is load-bearing. The false
    // branch of `instanceof Map` does NOT narrow
    // `ReadonlyMap<string, number> | Record<string, number>` — a
    // ReadonlyMap is not assignable to Map, so TS keeps the union and
    // indexing it is TS7053 (this killed the first VPS `next build`).
    // At runtime the non-Map case is always the Record.
    const v = stockById instanceof Map ? stockById.get(id) : (stockById as Record<string, number>)[id];
    return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
  };
  return rows.map((row) => {
    const stock_qty = get(row.product_id);
    const cover = computeStockCover(stock_qty, row.units_sold, days);
    return { ...row, stock_qty, ...cover };
  });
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
    { name: string; category: string; units: number; revenue: number; cost: number; bills: Set<string> }
  >();
  for (const item of items) {
    let p = byProduct.get(item.product_id);
    if (!p) {
      p = { name: item.product_name, category: (item.category ?? "").trim(), units: 0, revenue: 0, cost: 0, bills: new Set() };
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
      category: p.category,
      units_sold: p.units,
      bills: p.bills.size,
      avg_price_paisa: p.units > 0 ? Math.round(p.revenue / p.units) : 0,
      revenue_paisa: p.revenue,
      cost_paisa: p.cost,
      profit_paisa: p.revenue - p.cost,
      // Stock cover is attached later by attachStockCover (the
      // store knows the stock); without it the row honestly reports
      // unknown stock rather than inventing a cover.
      stock_qty: 0,
      daily_rate: 0,
      days_cover: null,
      reorder_status: "unknown" as ReorderStatus,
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
      profit_paisa: t.profit_paisa + (r.profit_paisa ?? 0),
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
