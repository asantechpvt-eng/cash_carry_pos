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
//
// (Owner Dec 8, dead-stock report) The dead-stock list is also a
// working list: the report screen lets the owner pick the idle
// threshold (1 / 3 / 6 months), filter by category, search by
// name/SKU, page through it, and set a Default Discount on a row
// from the list. The helpers below (parseDeadDaysParam,
// filterFactsByCategory, filterFactsByQuery, categoryCounts,
// pageOf) are the pure rules behind those controls.

import type { DefaultDiscountValue } from "./retail-schemes.ts";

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
  /** Derived product category (text), null = no category set.
   *  Optional: only the stock-health read selects it — other
   *  producers (purchase suggestions) do not carry it, and the
   *  category helpers treat a missing value as uncategorised. */
  category?: string | null;
  /** Standing retail price, paisa — the discount popup shows the
   *  net price against it. Optional for the same reason: only the
   *  stock-health read selects it; the dead-stock UI rows always
   *  carry it (see DeadRow / SlowStockRow). */
  retail_price_paisa?: number;
  /** Standing Default Discount, when the read attached it (paged
   *  reads attach it for the returned rows; unpaged bulk reads
   *  such as the export leave it undefined). Null = no discount. */
  default_discount?: DefaultDiscountValue | null;
}

/** Threshold choices the dead-stock report offers (days). */
export const DEAD_STOCK_DAY_OPTIONS = [30, 90, 180] as const;

/** Sentinel category value meaning "no category set". */
export const UNCATEGORISED = "__none__";

/** Dead-stock page size the report screen uses. */
export const DEAD_STOCK_PAGE_SIZE = 100;

/** Parse ?dead_days= — an integer 1..3650, else the fallback
 *  (the tenant setting). Never throws, never trusts the client. */
export function parseDeadDaysParam(raw: string | null, fallback: number): number {
  if (raw === null) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 3650) return fallback;
  return n;
}

/** Parse ?page= / ?page_size= — page >= 1, page size 1..200. */
/** Per-day average window choices (owner Dec 14, 2026). */
export const WINDOW_DAY_OPTIONS = [7, 30, 90] as const;
export function parseWindowDaysParam(raw: string | null): number {
  const n = Number(raw);
  return (WINDOW_DAY_OPTIONS as readonly number[]).includes(n) ? n : 30;
}

export function parsePageParams(
  rawPage: string | null,
  rawPageSize: string | null,
): { page: number; pageSize: number } {
  const page = Number(rawPage);
  const pageSize = Number(rawPageSize);
  return {
    page: rawPage === null || !Number.isInteger(page) || page < 1 ? 1 : page,
    pageSize:
      rawPageSize === null || !Number.isInteger(pageSize) || pageSize < 1
        ? DEAD_STOCK_PAGE_SIZE
        : Math.min(pageSize, 200),
  };
}

/** Per-category counts inside a dead-stock list (the chip bar).
 *  Sorted most products first; null = "No category". */
export interface CategoryCount {
  category: string | null;
  count: number;
}

export function categoryCounts(
  dead: readonly { category?: string | null }[],
): CategoryCount[] {
  const map = new Map<string | null, number>();
  for (const row of dead) {
    const key = row.category == null || row.category.trim() === "" ? null : row.category;
    map.set(key, (map.get(key) ?? 0) + 1);
  }
  return [...map.entries()]
    .map(([category, count]) => ({ category, count }))
    .sort(
      (a, b) =>
        b.count - a.count ||
        String(a.category ?? "").localeCompare(String(b.category ?? "")),
    );
}

/** Narrow facts to one category: "" / undefined = all,
 *  UNCATEGORISED = no category set, otherwise an exact match. */
export function filterFactsByCategory<T extends { category?: string | null }>(
  facts: readonly T[],
  category: string | null | undefined,
): T[] {
  if (category === undefined || category === null || category === "") return [...facts];
  if (category === UNCATEGORISED) {
    return facts.filter((f) => f.category == null || f.category.trim() === "");
  }
  return facts.filter((f) => f.category === category);
}

/** Narrow facts by name/SKU substring (case-insensitive); blank
 *  query returns everything. */
export function filterFactsByQuery<T extends { name: string; sku: string }>(
  facts: readonly T[],
  q: string | null | undefined,
): T[] {
  const needle = (q ?? "").trim().toLowerCase();
  if (!needle) return [...facts];
  return facts.filter(
    (f) =>
      f.name.toLowerCase().includes(needle) ||
      f.sku.toLowerCase().includes(needle),
  );
}

/** Narrow facts by last-sold date range (inclusive YYYY-MM-DD
 *  bounds, either may be empty). When a bound is set, never-sold
 *  products drop out — they have no last-sold date to place in
 *  the range. No bounds = everything. */
export function filterFactsByLastSoldRange<
  T extends { last_sale_date: string | null },
>(facts: readonly T[], from: string | null | undefined, to: string | null | undefined): T[] {
  const lo = (from ?? "").trim();
  const hi = (to ?? "").trim();
  if (!lo && !hi) return [...facts];
  return facts.filter(
    (f) =>
      f.last_sale_date !== null &&
      (!lo || f.last_sale_date >= lo) &&
      (!hi || f.last_sale_date <= hi),
  );
}

/** One page of rows (1-based page). Out-of-range pages return []. */
export function pageOf<T>(rows: readonly T[], page: number, pageSize: number): T[] {
  const p = Math.max(1, Math.floor(page));
  const s = Math.max(1, Math.floor(pageSize));
  return rows.slice((p - 1) * s, p * s);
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
