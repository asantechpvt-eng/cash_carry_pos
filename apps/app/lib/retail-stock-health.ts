// Retail stock-health reports + suggested reorder — pure logic
// (060, Wave 1 c6/c7). No DB, no server imports; the DB side is
// lib/retail-stock-health-store.ts, which feeds these functions the
// per-product facts and batch rows it reads.
//
// Everything here is a plain, explainable rule over recent sales:
//   * Dead stock    — stock on hand, but no sale for at least
//                     `deadStockDays` (setting, default 90); a product
//                     that has never sold and holds stock counts too.
//   * Movers        — units sold in the last 30 days, fastest first
//                     (fast movers) and slowest first among products
//                     that sold at least once (slow movers).
//   * Ageing        — batch stock grouped by batch age (days since
//                     the batch was received): 0-30, 31-90, over 90,
//                     valued at batch cost.
//   * Suggested reorder — average daily sales over the last 30 days
//                     (velocity) x lead days (setting, default 7)
//                     minus current stock, rounded up, floored at 0.
//                     This is a sales-velocity rule, labelled on
//                     screen exactly as "Suggested reorder (based on
//                     recent sales)".

export interface ProductSalesFact {
  product_id: string;
  sku: string;
  name: string;
  base_unit: string;
  stock_qty: number;
  stock_value_paisa: number;
  /** YYYY-MM-DD of the most recent completed sale, or null = never sold. */
  last_sale_date: string | null;
  units_sold_30d: number;
}

export function daysBetween(fromDate: string, toDate: string): number {
  const a = Date.parse(`${fromDate}T00:00:00Z`);
  const b = Date.parse(`${toDate}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

export interface DeadStockRow extends ProductSalesFact {
  days_since_last_sale: number | null;
}

export function findDeadStock(
  facts: readonly ProductSalesFact[],
  deadStockDays: number,
  today: string,
): DeadStockRow[] {
  const out: DeadStockRow[] = [];
  for (const fact of facts) {
    if (fact.stock_qty <= 0) continue;
    const days = fact.last_sale_date ? daysBetween(fact.last_sale_date, today) : null;
    if (days === null || days >= deadStockDays) {
      out.push({ ...fact, days_since_last_sale: days });
    }
  }
  // Never-sold first (worst), then longest-idle first.
  return out.sort((a, b) => {
    if (a.days_since_last_sale === null && b.days_since_last_sale !== null) return -1;
    if (a.days_since_last_sale !== null && b.days_since_last_sale === null) return 1;
    return (b.days_since_last_sale ?? 0) - (a.days_since_last_sale ?? 0);
  });
}

export interface SlowStockRow extends ProductSalesFact {
  /** Days since the last completed sale; null = never sold. */
  days_since_last_sale: number | null;
  /** True when the product meets the dead-stock rule (no sale in
   *  `deadStockDays`, or never sold) — the row came from
   *  findDeadStock, not the slow-movers tail. */
  dead: boolean;
}

/**
 * One ranked Slow / Dead stock list (T9 3.7): dead stock first
 * (never-sold, then longest idle — findDeadStock's order), then
 * the slowest sellers that still sold something in 30 days
 * (fewest units first). A product in both lists appears once,
 * as dead. Products with nothing on hand never appear — there
 * is no locked value to act on.
 */
export function buildSlowStockRows(
  facts: readonly ProductSalesFact[],
  deadStockDays: number,
  today: string,
  limit = 50,
): SlowStockRow[] {
  const dead = findDeadStock(facts, deadStockDays, today);
  const deadIds = new Set(dead.map((d) => d.product_id));
  const slow = facts
    .filter((f) => f.stock_qty > 0 && f.units_sold_30d > 0 && !deadIds.has(f.product_id))
    .sort(
      (a, b) =>
        a.units_sold_30d - b.units_sold_30d || a.name.localeCompare(b.name),
    );
  const rows: SlowStockRow[] = [
    ...dead.map((d) => ({ ...d, dead: true })),
    ...slow.map((f) => ({
      ...f,
      days_since_last_sale: f.last_sale_date
        ? daysBetween(f.last_sale_date, today)
        : null,
      dead: false,
    })),
  ];
  return rows.slice(0, Math.max(1, limit));
}

export interface Movers {
  fast: ProductSalesFact[];
  slow: ProductSalesFact[];
}

export function rankMovers(facts: readonly ProductSalesFact[], limit = 20): Movers {
  const sold = facts.filter((f) => f.units_sold_30d > 0);
  const fast = [...sold].sort((a, b) => b.units_sold_30d - a.units_sold_30d).slice(0, limit);
  const slow = [...sold].sort((a, b) => a.units_sold_30d - b.units_sold_30d).slice(0, limit);
  return { fast, slow };
}

// ---------------------------------------------------------------------------
// Ageing
// ---------------------------------------------------------------------------

export interface BatchAgeFact {
  product_id: string;
  qty_on_hand: number;
  cost_paisa: number;
  /** YYYY-MM-DD the batch was received. */
  received_date: string;
}

export type AgeingBucketKey = "0_30" | "31_90" | "over_90";

export interface AgeingBucket {
  key: AgeingBucketKey;
  label: string;
  qty: number;
  value_paisa: number;
  batch_count: number;
}

export function ageingBucketKey(ageDays: number): AgeingBucketKey {
  if (ageDays <= 30) return "0_30";
  if (ageDays <= 90) return "31_90";
  return "over_90";
}

export function summarizeAgeing(
  batches: readonly BatchAgeFact[],
  today: string,
): AgeingBucket[] {
  const buckets: Record<AgeingBucketKey, AgeingBucket> = {
    "0_30": { key: "0_30", label: "0–30 days", qty: 0, value_paisa: 0, batch_count: 0 },
    "31_90": { key: "31_90", label: "31–90 days", qty: 0, value_paisa: 0, batch_count: 0 },
    over_90: { key: "over_90", label: "Over 90 days", qty: 0, value_paisa: 0, batch_count: 0 },
  };
  for (const batch of batches) {
    const qty = Number(batch.qty_on_hand);
    if (qty <= 0) continue;
    const age = Math.max(0, daysBetween(batch.received_date, today));
    const bucket = buckets[ageingBucketKey(age)];
    bucket.qty = Math.round((bucket.qty + qty) * 1000) / 1000;
    bucket.value_paisa += Math.round(qty * Number(batch.cost_paisa));
    bucket.batch_count += 1;
  }
  return [buckets["0_30"], buckets["31_90"], buckets.over_90];
}

// ---------------------------------------------------------------------------
// Suggested reorder (rule-based, from recent sales velocity)
// ---------------------------------------------------------------------------

export interface ReorderSuggestion extends ProductSalesFact {
  avg_daily_sales: number;
  /** Days the current stock lasts at the recent velocity; null when
   *  the product did not sell in the window (no velocity to divide by). */
  days_of_stock_left: number | null;
  suggested_reorder_qty: number;
}

export function suggestReorder(
  fact: ProductSalesFact,
  leadDays: number,
  windowDays = 30,
): ReorderSuggestion {
  const avgDaily = fact.units_sold_30d / windowDays;
  const daysLeft = avgDaily > 0 ? Math.floor(fact.stock_qty / avgDaily) : null;
  const suggested = avgDaily > 0
    ? Math.max(0, Math.ceil(avgDaily * leadDays - fact.stock_qty))
    : 0;
  return {
    ...fact,
    avg_daily_sales: Math.round(avgDaily * 1000) / 1000,
    days_of_stock_left: daysLeft,
    suggested_reorder_qty: suggested,
  };
}

export function buildReorderSuggestions(
  facts: readonly ProductSalesFact[],
  leadDays: number,
  windowDays = 30,
): ReorderSuggestion[] {
  return facts
    .map((f) => suggestReorder(f, leadDays, windowDays))
    .filter((s) => s.suggested_reorder_qty > 0)
    .sort((a, b) => (a.days_of_stock_left ?? 0) - (b.days_of_stock_left ?? 0));
}
