// DB access for retail stock-health reports (060, Wave 1 c6/c7).
// Reads per-product stock + sales facts and batch ages, then lets
// lib/retail-stock-health.ts do every classification and figure —
// the SQL only gathers, the pure lib decides.
import type { PoolClient } from "pg";
import {
  buildReorderSuggestions,
  buildSlowStockRows,
  categoryCounts,
  DEAD_STOCK_PAGE_SIZE,
  filterFactsByCategory,
  filterFactsByLastSoldRange,
  filterFactsByQuery,
  findDeadStock,
  pageOf,
  rankMovers,
  summarizeAgeing,
  type BatchAgeFact,
  type CategoryCount,
  type DeadStockRow,
  type ProductSalesFact,
} from "@/lib/retail-stock-health";
import {
  defaultDiscountValueOf,
} from "@/lib/retail-schemes";
import {
  fetchProductDefaultDiscountSchemes,
} from "@/lib/retail-schemes-store";
import type { RetailWave1Settings } from "@/lib/retail-wave1-settings";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

/** Today as YYYY-MM-DD in Asia/Karachi — the shop's business day,
 *  the same date basis the sales report uses. (Was UTC: at 08:11 PKT
 *  the API said Dec 7 while the shop was on Dec 8, so a DB count on
 *  the PKT date read 12-13 products higher than the API — the
 *  boundary products flipped a day late. Last-sale and received
 *  dates below use the same Karachi basis so idle days are exact.) */
export function todayIso(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export interface StockHealthOptions {
  /** Idle threshold in days; defaults to the tenant setting. */
  deadDays?: number;
  /** Category filter: "" = all, "__none__" = no category set. */
  category?: string;
  /** Name/SKU substring filter. */
  q?: string;
  /** When set, the dead-stock list is paged (1-based). */
  page?: number;
  /** Page size, default 100, max 200. */
  pageSize?: number;
  /** Last-sold date range (inclusive YYYY-MM-DD, "" = no bound).
   *  Narrows the dead/slow lists like the search filter. */
  lastSoldFrom?: string;
  lastSoldTo?: string;
  /** Branch scope: a branch id narrows stock (by batch location)
   *  and sales to that branch; null/undefined = all branches
   *  (owner only — the route resolves the branch lock, staff are
   *  always bound to their own branch). Legacy NULL-location
   *  batches and NULL-branch sales belong to the main branch. */
  branchId?: string | null;
  /** Per-day average window: units sold in the last N days
   *  (7 / 30 / 90). Default 30 — the historic window. */
  windowDays?: number;
  /** Main (oldest) branch id — owner of the legacy NULL pools. */
  mainBranchId?: string | null;
}

export async function fetchStockHealth(
  client: PoolClient,
  settings: RetailWave1Settings,
  today = todayIso(),
  opts: StockHealthOptions = {},
) {
  const deadDays = opts.deadDays ?? settings.retail_dead_stock_days;
  // (speed round 2) Aggregate joins, not four correlated
  // subqueries per product (46,817 x 4 probes). Same facts.
  const branchId = opts.branchId ?? null;
  const windowDays = [7, 30, 90].includes(opts.windowDays ?? 30) ? (opts.windowDays as number) : 30;
  const mainBranchId = opts.mainBranchId ?? null;
  // (speed audit Dec 14) Search push-down: with a q the catalog
  // scan narrows in SQL (trigram indexes on name/sku); the JS
  // filterFactsByQuery below still applies, so figures are exact
  // even if the ILIKE pattern is a superset.
  const qNeedle = (opts.q ?? "").trim();
  const products = await client.query(
    `SELECT p.id, p.sku, p.name, p.base_unit, p.category, p.retail_price_paisa,
            COALESCE(b.stock_qty, 0) AS stock_qty,
            COALESCE(b.stock_value, 0) AS stock_value,
            s.last_sale_date,
            COALESCE(s.units_sold_30d, 0) AS units_sold_30d
       FROM products p
       LEFT JOIN (
         SELECT sb.product_id, SUM(sb.qty_on_hand) AS stock_qty,
                SUM(sb.qty_on_hand * sb.cost_paisa) AS stock_value
           FROM stock_batches sb
           LEFT JOIN stock_locations loc ON loc.id = sb.location_id
          WHERE ($1::uuid IS NULL OR loc.branch_id = $1
                 OR (loc.branch_id IS NULL AND $1 = $2::uuid))
          GROUP BY sb.product_id
       ) b ON b.product_id = p.id
       LEFT JOIN (
         SELECT i.product_id,
                MAX((s.created_at AT TIME ZONE 'Asia/Karachi')::date)::text AS last_sale_date,
                SUM(i.base_qty) FILTER (
                  WHERE s.created_at >= (now() - make_interval(days => $3))
                ) AS units_sold_30d
           FROM retail_sale_items i
           JOIN retail_sales s ON s.id = i.sale_id
          WHERE s.status = 'completed'
            AND ($1::uuid IS NULL OR s.branch_id = $1
                 OR (s.branch_id IS NULL AND $1 = $2::uuid))
          GROUP BY i.product_id
       ) s ON s.product_id = p.id
      WHERE p.is_active = true
        AND ($4::text = '' OR p.name ILIKE '%' || $4 || '%' OR p.sku ILIKE '%' || $4 || '%')
        -- (speed audit Dec 14) Every section (dead/slow stock>0,
        -- movers/reorder units>0) ignores products with neither
        -- stock nor window sales, yet all ~46k catalog rows were
        -- shipped to JS and classified on every load. Exact same
        -- facts for every figure the report produces.
        AND (COALESCE(b.stock_qty, 0) > 0 OR COALESCE(s.units_sold_30d, 0) > 0)
      ORDER BY p.name`,
    [branchId, mainBranchId, windowDays, qNeedle],
  );
  const facts: ProductSalesFact[] = products.rows.map((r) => ({
    product_id: r.id as string,
    sku: r.sku as string,
    name: r.name as string,
    base_unit: r.base_unit as string,
    stock_qty: num(r.stock_qty),
    stock_value_paisa: Math.round(num(r.stock_value)),
    last_sale_date: (r.last_sale_date as string | null) ?? null,
    units_sold_30d: num(r.units_sold_30d),
    category: (r.category as string | null) ?? null,
    retail_price_paisa: num(r.retail_price_paisa),
  }));

  // Specific slice (owner Dec 14, 2026): search + category narrow
  // EVERY section — dead, slow, reorder, fast/slow movers and
  // ageing — so a searched product prints alone from any section.
  // No search/category = whole catalog, exactly as before.
  const searched = filterFactsByLastSoldRange(
    filterFactsByQuery(facts, opts.q),
    opts.lastSoldFrom,
    opts.lastSoldTo,
  );
  const deadAll = findDeadStock(searched, deadDays, today);
  // Chip-bar counts are computed on the dead list BEFORE the
  // category filter (so every chip stays visible), and the totals
  // below are the category-filtered figures the screen shows.
  const counts: CategoryCount[] = categoryCounts(deadAll);
  const deadInCategory = filterFactsByCategory(deadAll, opts.category);
  const deadTotal = deadInCategory.length;
  const deadValue = deadInCategory.reduce((s, d) => s + d.stock_value_paisa, 0);
  const paged =
    opts.page === undefined
      ? deadInCategory
      : pageOf(deadInCategory, opts.page, opts.pageSize ?? DEAD_STOCK_PAGE_SIZE);
  const slow = buildSlowStockRows(searched, deadDays, today);

  // Standing Default Discounts, attached only for the rows the
  // screen actually shows (one page + the 50 slow rows): the
  // batched read resolves per product, so attaching for an
  // unpaged 46k-row list would be unbounded work. The slow list
  // is capped at 50, so its rows always carry their discount.
  // Only ACTIVE resolutions are shown — an inactive scheme
  // applies nothing anywhere, so no surface may show its saving.
  const attachDiscounts = opts.page !== undefined || deadTotal <= 500;
  let dead_stock: DeadStockRow[] = paged;
  let slow_stock = slow;
  {
    const deadIds = attachDiscounts ? paged.map((r) => r.product_id) : [];
    const ids = [...new Set([...deadIds, ...slow.map((r) => r.product_id)])];
    const schemes = await fetchProductDefaultDiscountSchemes(client, ids);
    const attach = <T extends { product_id: string }>(row: T) => {
      const scheme = schemes.get(row.product_id);
      return {
        ...row,
        default_discount:
          scheme && scheme.is_active ? defaultDiscountValueOf(scheme) : null,
      };
    };
    if (attachDiscounts) dead_stock = paged.map(attach);
    slow_stock = slow.map(attach);
  }

  const sectionFacts = filterFactsByCategory(searched, opts.category);
  const sectionIds = new Set(sectionFacts.map((f) => f.product_id));
  // (speed audit Dec 14) With a search, ageing only needs the
  // searched products' batches — scope in SQL instead of reading
  // every batch and filtering in JS.
  const batchValues: unknown[] = [branchId, mainBranchId];
  let batchScopeSql = "";
  if (qNeedle) {
    batchValues.push([...sectionIds]);
    batchScopeSql = ` AND sb.product_id = ANY($${batchValues.length})`;
  }
  const batches = await client.query(
    `SELECT sb.product_id, sb.qty_on_hand, sb.cost_paisa,
            (sb.received_at AT TIME ZONE 'Asia/Karachi')::date::text AS received_date
       FROM stock_batches sb
       LEFT JOIN stock_locations loc ON loc.id = sb.location_id
      WHERE sb.qty_on_hand > 0
        AND ($1::uuid IS NULL OR loc.branch_id = $1
             OR (loc.branch_id IS NULL AND $1 = $2::uuid))${batchScopeSql}`,
    batchValues,
  );
  const batchFacts: BatchAgeFact[] = batches.rows.map((r) => ({
    product_id: r.product_id as string,
    qty_on_hand: num(r.qty_on_hand),
    cost_paisa: num(r.cost_paisa),
    received_date: r.received_date as string,
  }));
  const sectionBatches =
    (opts.q ?? "").trim() || (opts.category ?? "") !== ""
      ? batchFacts.filter((b) => sectionIds.has(b.product_id))
      : batchFacts;

  return {
    generated_for_date: today,
    settings: {
      retail_dead_stock_days: settings.retail_dead_stock_days,
      retail_forecast_lead_days: settings.retail_forecast_lead_days,
    },
    dead_stock,
    dead_stock_total: deadTotal,
    dead_stock_value_paisa: deadValue,
    // Totals before the category filter (threshold + search still
    // apply) — the stat cards use these so a category click does
    // not rewrite the report summary.
    dead_stock_total_all: deadAll.length,
    dead_stock_value_all_paisa: deadAll.reduce((s, d) => s + d.stock_value_paisa, 0),
    dead_stock_days: deadDays,
    category_counts: counts,
    category_filter: opts.category ?? "",
    q_filter: opts.q ?? "",
    last_sold_from: opts.lastSoldFrom ?? "",
    last_sold_to: opts.lastSoldTo ?? "",
    branch_id: branchId,
    // (T9 3.7) One ranked Slow / Dead list for the Top Selling
    // page's second tab — same facts, dead first.
    slow_stock,
    window_days: windowDays,
    movers: rankMovers(sectionFacts),
    ageing: summarizeAgeing(sectionBatches, today),
    suggested_reorder: buildReorderSuggestions(sectionFacts, settings.retail_forecast_lead_days, windowDays),
  };
}
