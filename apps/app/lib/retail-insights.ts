// Retail sales insights — pure, rule-based aggregation
// (Wave 2 h7). No DB, no server imports, and no forecasting: every
// figure is a plain sum or count over the completed retail_sales /
// retail_sale_items rows the store hands in. Labels on screen are
// factual ("Top products by revenue"), never predictive.

export interface InsightSaleRow {
  /** YYYY-MM-DD (tenant calendar day). */
  date: string;
  counter_no: number;
  status: string;
  total_paisa: number;
}

export interface InsightItemRow {
  product_id: string;
  product_name: string;
  category: string | null;
  /** Base-unit quantity sold (line base_qty). */
  qty: number;
  line_total_paisa: number;
}

export interface DayTrend {
  date: string;
  revenue_paisa: number;
  units: number;
  bills: number;
}

export interface ProductRank {
  product_id: string;
  product_name: string;
  revenue_paisa: number;
  units: number;
}

export interface SalesInsights {
  days: number;
  trend: DayTrend[];
  total_revenue_paisa: number;
  total_units: number;
  total_bills: number;
  top_by_revenue: ProductRank[];
  top_by_units: ProductRank[];
  top_category: { category: string; revenue_paisa: number } | null;
  best_counter: { counter_no: number; revenue_paisa: number; bills: number } | null;
}

/** The `days` calendar dates ending at `endDate` (inclusive), oldest
 *  first, as YYYY-MM-DD strings. */
export function dateWindow(endDate: string, days: number): string[] {
  const out: string[] = [];
  const end = Date.parse(`${endDate}T00:00:00Z`);
  for (let i = days - 1; i >= 0; i--) {
    out.push(new Date(end - i * 86_400_000).toISOString().slice(0, 10));
  }
  return out;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function computeSalesInsights(args: {
  sales: readonly InsightSaleRow[];
  items: readonly InsightItemRow[];
  endDate: string;
  days: number;
}): SalesInsights {
  const dates = dateWindow(args.endDate, args.days);
  const inWindow = new Set(dates);
  const trendByDate = new Map<string, DayTrend>(
    dates.map((d) => [d, { date: d, revenue_paisa: 0, units: 0, bills: 0 }]),
  );
  // Items are aggregated over the whole window here; daily units
  // are folded into the trend separately by applyDailyUnits (the
  // store joins each item to its sale's date for that).
  let totalRevenue = 0;
  let totalBills = 0;
  const counterMap = new Map<number, { revenue: number; bills: number }>();
  for (const sale of args.sales) {
    if (sale.status !== "completed" || !inWindow.has(sale.date)) continue;
    const t = trendByDate.get(sale.date);
    if (t) {
      t.revenue_paisa += sale.total_paisa;
      t.bills += 1;
    }
    totalRevenue += sale.total_paisa;
    totalBills += 1;
    const c = counterMap.get(sale.counter_no) ?? { revenue: 0, bills: 0 };
    c.revenue += sale.total_paisa;
    c.bills += 1;
    counterMap.set(sale.counter_no, c);
  }

  const productMap = new Map<string, ProductRank>();
  const categoryMap = new Map<string, number>();
  let totalUnits = 0;
  for (const item of args.items) {
    let p = productMap.get(item.product_id);
    if (!p) {
      p = { product_id: item.product_id, product_name: item.product_name, revenue_paisa: 0, units: 0 };
      productMap.set(item.product_id, p);
    }
    p.revenue_paisa += item.line_total_paisa;
    p.units = round3(p.units + Number(item.qty));
    totalUnits = round3(totalUnits + Number(item.qty));
    const cat = item.category?.trim() ? item.category : "Uncategorised";
    categoryMap.set(cat, (categoryMap.get(cat) ?? 0) + item.line_total_paisa);
  }

  const products = [...productMap.values()];
  const topByRevenue = [...products].sort((a, b) => b.revenue_paisa - a.revenue_paisa).slice(0, 10);
  const topByUnits = [...products].sort((a, b) => b.units - a.units).slice(0, 10);
  let topCategory: SalesInsights["top_category"] = null;
  for (const [category, revenue] of categoryMap) {
    if (!topCategory || revenue > topCategory.revenue_paisa) {
      topCategory = { category, revenue_paisa: revenue };
    }
  }
  let bestCounter: SalesInsights["best_counter"] = null;
  for (const [counter_no, c] of counterMap) {
    if (!bestCounter || c.revenue > bestCounter.revenue_paisa) {
      bestCounter = { counter_no, revenue_paisa: c.revenue, bills: c.bills };
    }
  }

  return {
    days: args.days,
    trend: dates.map((d) => trendByDate.get(d) as DayTrend),
    total_revenue_paisa: totalRevenue,
    total_units: totalUnits,
    total_bills: totalBills,
    top_by_revenue: topByRevenue,
    top_by_units: topByUnits,
    top_category: topCategory,
    best_counter: bestCounter,
  };
}

/**
 * Daily units for the trend: the store joins items to their sale's
 * date and hands rows shaped { date, qty }; this folds them into the
 * trend produced by computeSalesInsights.
 */
export function applyDailyUnits(
  trend: DayTrend[],
  rows: readonly { date: string; qty: number }[],
): DayTrend[] {
  const byDate = new Map(trend.map((t) => [t.date, { ...t }]));
  for (const row of rows) {
    const t = byDate.get(row.date);
    if (t) t.units = round3(t.units + Number(row.qty));
  }
  return trend.map((t) => byDate.get(t.date) as DayTrend);
}
