// Retail owner dashboard + branch reports aggregation (Retail POS
// C3) — the pure core. No DB, no server imports, so
// lib/retail-dashboard.test.ts can cover it directly with node --test.
//
// Every sales figure here is produced by lib/retail-day-close.ts
// (summarizeDayClose) — the SAME aggregation the day-close API uses —
// applied per group and to the whole row set. This module never
// re-derives a sale total: a group's figures are its rows' day-close
// bucket, and the totals are the day-close consolidated bucket of
// every row, so a single-day report with groupBy=day reconciles with
// the day close exactly, by construction.
//
// Gross profit ESTIMATE: total_paisa of today's completed sales minus
// Σ (sale item base_qty × the product's CURRENT cost_paisa). It is an
// estimate by definition — 037/036 store no sale-time cost snapshot —
// and it is named as an estimate in the API field and on screen.

import {
  summarizeDayClose,
  type DayCloseBucket,
  type DayCloseManualReturnRow,
  type DayCloseSaleRow,
} from "./retail-day-close.ts";

export interface RetailReportSaleRow extends DayCloseSaleRow {
  branch_id: string;
  branch_name: string | null;
  /** Karachi calendar date of the sale, YYYY-MM-DD. */
  sale_date: string;
}

export type RetailSalesGroupBy = "day" | "branch" | "counter";

export function isRetailSalesGroupBy(
  value: unknown,
): value is RetailSalesGroupBy {
  return value === "day" || value === "branch" || value === "counter";
}

export interface RetailSalesReportRow extends DayCloseBucket {
  /** "2026-10-18" (day), the branch id (branch), or "1" (counter). */
  key: string;
  date: string | null;
  branch_id: string | null;
  branch_name: string | null;
  counter_no: number | null;
}

export interface RetailSalesReport {
  rows: RetailSalesReportRow[];
  totals: DayCloseBucket & { expected_cash_paisa: number };
}

function groupKey(
  row: RetailReportSaleRow,
  groupBy: RetailSalesGroupBy,
): string {
  if (groupBy === "day") return row.sale_date;
  if (groupBy === "branch") return row.branch_id;
  // Counter history alag (owner Dec 16): Counter 1 in Branch 1 and
  // Counter 1 in Branch 2 are different tills — never one figure.
  return `${row.branch_id}::${row.counter_no}`;
}

/**
 * Aggregate retail_sales rows into a grouped sales report. Rows are
 * grouped by day / branch / counter; each group's figures and the
 * overall totals come from summarizeDayClose, so every level is a
 * plain sum of the level below it. Groups sort by date (day), by
 * branch name then id (branch), or by counter number (counter).
 */
export function summarizeRetailSales(
  rows: readonly RetailReportSaleRow[],
  groupBy: RetailSalesGroupBy,
  // (Mix3 B) Manual (bill-less) + cross-day/counter bill-return
  // refunds paid in the range: Day Close counts them, so every
  // surface on this core must too — otherwise dashboard / sales
  // report / export net + cash are higher than Day Close by
  // exactly the refund. Grouped like the sales: day by the
  // refund's business_date, branch by its branch, counter by
  // (branch, counter); unattributed refunds land on totals only
  // (and on their day/branch group when those are known).
  manualReturns: readonly DayCloseManualReturnRow[] = [],
): RetailSalesReport {
  const groups = new Map<string, RetailReportSaleRow[]>();
  for (const row of rows) {
    const key = groupKey(row, groupBy);
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }
  const manualKey = (mr: DayCloseManualReturnRow): string | null => {
    if (groupBy === "day") return mr.business_date ?? null;
    if (groupBy === "branch") return mr.branch_id ?? null;
    return mr.counter_no !== null && mr.counter_no !== undefined
      ? `${mr.branch_id ?? ""}::${mr.counter_no}`
      : null;
  };
  const manualGroups = new Map<string, DayCloseManualReturnRow[]>();
  for (const mr of manualReturns) {
    const key = manualKey(mr);
    if (key === null) continue;
    const list = manualGroups.get(key) ?? [];
    list.push(mr);
    manualGroups.set(key, list);
    if (!groups.has(key)) groups.set(key, []);
  }

  const out: RetailSalesReportRow[] = [...groups.entries()].map(
    ([key, groupRows]) => {
      const bucket = summarizeDayClose(
        groupRows,
        manualGroups.get(key) ?? [],
      ).consolidated;
      const first = groupRows[0];
      const manualFirst = (manualGroups.get(key) ?? [])[0];
      return {
        // Whole bucket — returns + Gross/Net Sales included
        // (Dec 15 audit: rows dropped returns; Dec 31: Gross
        // Sales is the before-discount figure, so the report
        // shows Gross − Discount = Net with Returns alongside).
        ...bucket,
        key,
        date: groupBy === "day" ? key : null,
        branch_id:
          groupBy === "day"
            ? null
            : (first?.branch_id ?? manualFirst?.branch_id ?? null),
        branch_name:
          groupBy === "day" ? null : (first?.branch_name ?? null),
        counter_no:
          groupBy === "counter"
            ? (first?.counter_no ?? manualFirst?.counter_no ?? null)
            : null,
      };
    },
  );

  out.sort((a, b) => {
    if (groupBy === "day") return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    if (groupBy === "counter") {
      const bn2 = (a.branch_name ?? "").localeCompare(b.branch_name ?? "");
      return bn2 || (a.counter_no ?? 0) - (b.counter_no ?? 0);
    }
    const an = (a.branch_name ?? "").toLowerCase();
    const bn = (b.branch_name ?? "").toLowerCase();
    if (an !== bn) return an < bn ? -1 : 1;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });

  return { rows: out, totals: summarizeDayClose(rows, manualReturns).consolidated };
}

// ---------------------------------------------------------------------------
// Gross profit estimate
// ---------------------------------------------------------------------------

export interface SoldItemCost {
  /** Quantity sold, in the product's base units (037 base_qty). */
  base_qty: number;
  /** The product's CURRENT cost per base unit, integer paisa (036). */
  cost_paisa: number;
}

/** Cost of one sold line: base_qty × current product cost, rounded to
 *  the nearest paisa (the retail-stock value convention). */
export function soldItemCostPaisa(item: SoldItemCost): number {
  return Math.round(Number(item.base_qty) * Number(item.cost_paisa));
}

/**
 * Gross profit ESTIMATE for a set of completed sales:
 *   total_paisa − Σ soldItemCostPaisa(item)
 * `totalPaisa` is the sales' stored total (after discounts) and the
 * items are those sales' lines valued at the products' CURRENT cost
 * — never a sale-time snapshot, because none is stored.
 */
export function grossProfitEstimatePaisa(
  totalPaisa: number,
  items: readonly SoldItemCost[],
): number {
  const cost = items.reduce((sum, item) => sum + soldItemCostPaisa(item), 0);
  return totalPaisa - cost;
}

/** F8 selected-item profit: the SELECTED line's net total minus that
 *  line's cost (qty x unit factor x current cost). Selecting another
 *  item must change the figure — a bill-wide total stays the same on
 *  every selection, which reads as a stale price (owner Dec 16).
 *  Signed: a return line (negative qty/net) gives negative profit. */
export function selectedLineProfitPaisa(input: {
  netTotalPaisa: number;
  qty: number;
  factorToBase: number;
  costPaisa: number;
}): number {
  return (
    input.netTotalPaisa -
    Math.round(input.qty * input.factorToBase * input.costPaisa)
  );
}

// ---------------------------------------------------------------------------
// Xona-style dashboard (Phase 1) — daily series, month totals, weekly
// bars and top products. All pure: the API hands in the range's
// completed-sale rows + their lines (valued at CURRENT product cost,
// the same estimate rule as grossProfitEstimatePaisa) and these
// functions derive every Xona figure from those two row sets, so the
// KPI cards, the bar/line charts, the monthly panel and the top
// products reconcile with each other by construction. A voided sale
// never reaches a row set (the queries filter status='completed'),
// so voids contribute to nothing here — exactly as in the day close.
// ---------------------------------------------------------------------------

export interface XonaDailySaleRow {
  /** Karachi calendar date of the sale, YYYY-MM-DD. */
  date: string;
  status: string;
  total_paisa: number;
  /** Line returns against this bill — sales figures are NET
   *  (Dec 15 audit: dashboard showed pre-return gross as
   *  "Total Sale" while Day Close showed net). */
  returned_paisa?: number;
}

export interface XonaDailyItemRow {
  /** Karachi calendar date of the sale this line belongs to. */
  date: string;
  product_id: string;
  product_name: string;
  /** Quantity sold, in the product's base units (037 base_qty). */
  base_qty: number;
  /** The product's CURRENT cost per base unit, integer paisa. */
  cost_paisa: number;
  line_total_paisa: number;
}

export interface XonaDailyPoint {
  date: string;
  /** Σ completed-sale totals for the day (after discounts). */
  sales_paisa: number;
  /** Sales minus Σ sold lines at current cost (the profit ESTIMATE). */
  profit_paisa: number;
  bills: number;
}

export interface XonaWeekBar {
  /** e.g. "3–9 Nov" — the actual days covered (first/last week of a
   *  month may be partial). */
  label: string;
  start: string;
  end: string;
  sales_paisa: number;
  bills: number;
}

export interface XonaTopProduct {
  product_id: string;
  product_name: string;
  revenue_paisa: number;
  /** Base-unit quantity sold, rounded to 3 decimals (the insights
   *  convention — a kg sale of 0.333 stays 0.333, not 0). */
  units: number;
}

export interface XonaMonthTotal {
  sales_paisa: number;
  profit_paisa: number;
  bills: number;
}

/** The YYYY-MM-DD dates from `from` to `to` inclusive, oldest first. */
export function xonaDateRange(from: string, to: string): string[] {
  const out: string[] = [];
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end) || start > end) return out;
  for (let t = start; t <= end; t += 86_400_000) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

/** Month bounds for a YYYY-MM-DD day: this month's first day, and
 *  the previous month's first and last days. Pure string/date math
 *  (no tenant timezone — the caller passes a Karachi date). */
export function xonaMonthBounds(today: string): {
  monthStart: string;
  prevMonthStart: string;
  prevMonthEnd: string;
} {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  const monthStart = `${today.slice(0, 7)}-01`;
  const prev = new Date(Date.UTC(y, m - 2, 1));
  const prevMonthStart = prev.toISOString().slice(0, 10);
  // Last day of the previous month = day before this month's 1st.
  const prevEnd = new Date(Date.UTC(y, m - 1, 1) - 86_400_000);
  return {
    monthStart,
    prevMonthStart,
    prevMonthEnd: prevEnd.toISOString().slice(0, 10),
  };
}

/**
 * Build the zero-filled daily series for [from, to] from the range's
 * completed sales and their lines. Every day in the range appears,
 * even with no sales, so charts never hide a dead day. Profit for a
 * day is that day's sales minus that day's lines at current cost.
 */
export function buildXonaDailySeries(args: {
  sales: readonly XonaDailySaleRow[];
  items: readonly XonaDailyItemRow[];
  from: string;
  to: string;
  /** Manual returns paid in range (mix3 B): net sales drop on
   *  the refund day, exactly like Day Close. Cash-only cross
   *  refunds already netted on the sale day — excluded. */
  manualReturns?: readonly DayCloseManualReturnRow[];
}): XonaDailyPoint[] {
  const dates = xonaDateRange(args.from, args.to);
  const byDate = new Map<string, XonaDailyPoint>(
    dates.map((d) => [
      d,
      { date: d, sales_paisa: 0, profit_paisa: 0, bills: 0 },
    ]),
  );
  for (const sale of args.sales) {
    if (sale.status !== "completed") continue;
    const p = byDate.get(sale.date);
    if (!p) continue;
    p.sales_paisa += sale.total_paisa - (sale.returned_paisa ?? 0);
    p.bills += 1;
  }
  for (const mr of args.manualReturns ?? []) {
    if (mr.cash_only || !mr.business_date) continue;
    const p = byDate.get(mr.business_date);
    if (p) p.sales_paisa -= mr.total_paisa;
  }
  const costByDate = new Map<string, number>();
  for (const item of args.items) {
    const cur = costByDate.get(item.date) ?? 0;
    costByDate.set(
      item.date,
      cur + soldItemCostPaisa(item),
    );
  }
  for (const p of byDate.values()) {
    p.profit_paisa = p.sales_paisa - (costByDate.get(p.date) ?? 0);
  }
  return [...byDate.values()];
}

/** Sum the daily points whose date starts with `monthPrefix`
 *  ("YYYY-MM"). The whole-month sum equals the sum of the month's
 *  weekly bars, and the month's KPI figures, by construction. */
export function sumXonaMonth(
  points: readonly XonaDailyPoint[],
  monthPrefix: string,
): XonaMonthTotal {
  const out: XonaMonthTotal = { sales_paisa: 0, profit_paisa: 0, bills: 0 };
  for (const p of points) {
    if (!p.date.startsWith(monthPrefix)) continue;
    out.sales_paisa += p.sales_paisa;
    out.profit_paisa += p.profit_paisa;
    out.bills += p.bills;
  }
  return out;
}

const SHORT_MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/**
 * Group ascending daily points into Monday–Sunday calendar weeks.
 * A week is labelled by the days it actually covers ("3–9 Nov") —
 * the first/last week of a month is usually partial. Weeks sort
 * oldest first and their sales sum to the points' sales exactly.
 */
export function groupXonaWeeks(
  points: readonly XonaDailyPoint[],
): XonaWeekBar[] {
  const weeks = new Map<string, XonaWeekBar>();
  for (const p of points) {
    const d = new Date(`${p.date}T00:00:00Z`);
    // Monday-start: Sunday (0) belongs to the week ending that day.
    const offset = (d.getUTCDay() + 6) % 7;
    const monday = new Date(d.getTime() - offset * 86_400_000);
    const start = monday.toISOString().slice(0, 10);
    const cur = weeks.get(start) ?? {
      label: "",
      start: p.date,
      end: p.date,
      sales_paisa: 0,
      bills: 0,
    };
    cur.sales_paisa += p.sales_paisa;
    cur.bills += p.bills;
    if (p.date < cur.start) cur.start = p.date;
    if (p.date > cur.end) cur.end = p.date;
    weeks.set(start, cur);
  }
  const out = [...weeks.values()].sort((a, b) =>
    a.start < b.start ? -1 : a.start > b.start ? 1 : 0,
  );
  for (const w of out) {
    const sDay = Number(w.start.slice(8, 10));
    const eDay = Number(w.end.slice(8, 10));
    const eMon = SHORT_MONTHS[Number(w.end.slice(5, 7)) - 1];
    w.label = `${sDay}–${eDay} ${eMon}`;
  }
  return out;
}

/**
 * Top products by revenue over items dated on/after `from`
 * (inclusive), best first, ties broken by name so the order is
 * deterministic. Revenue is Σ line_total_paisa of completed-sale
 * lines — the same lines the daily profit series values at cost.
 */
export function topXonaProducts(
  items: readonly XonaDailyItemRow[],
  from: string,
  limit = 5,
): XonaTopProduct[] {
  const byProduct = new Map<string, XonaTopProduct>();
  for (const item of items) {
    if (item.date < from) continue;
    const cur = byProduct.get(item.product_id) ?? {
      product_id: item.product_id,
      product_name: item.product_name,
      revenue_paisa: 0,
      units: 0,
    };
    cur.revenue_paisa += item.line_total_paisa;
    cur.units = Math.round((cur.units + Number(item.base_qty)) * 1000) / 1000;
    byProduct.set(item.product_id, cur);
  }
  return [...byProduct.values()]
    .sort((a, b) => {
      if (b.revenue_paisa !== a.revenue_paisa) {
        return b.revenue_paisa - a.revenue_paisa;
      }
      return a.product_name < b.product_name
        ? -1
        : a.product_name > b.product_name
          ? 1
          : 0;
    })
    .slice(0, limit);
}

// ---------------------------------------------------------------------------
// Business Overview (Xona §3a) — period buckets, today's items sold
// and stock values. All pure, all derived from the same daily series
// and stock rows the dashboard already builds, so the Business
// Overview cards reconcile with the Xona month view and the stock
// cards below by construction. Profit is the same ESTIMATE
// everywhere (sales minus sold lines at current product cost).
// ---------------------------------------------------------------------------

/** Shift a YYYY-MM-DD date by `days` (negative = back). Pure UTC
 *  date math, so month/year boundaries and leap days are exact. */
export function shiftDate(date: string, days: number): string {
  const t = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(t)) return date;
  return new Date(t + days * 86_400_000).toISOString().slice(0, 10);
}

/** Business Overview period bounds for a Karachi `today`:
 *  yesterday (single day), the last 7 days inclusive (today − 6
 *  .. today), this month's 1st, and this year's 1st (Jan 1). */
export function xonaBusinessPeriodBounds(today: string): {
  yesterday: string;
  last7DaysStart: string;
  monthStart: string;
  yearStart: string;
} {
  return {
    yesterday: shiftDate(today, -1),
    last7DaysStart: shiftDate(today, -6),
    monthStart: `${today.slice(0, 7)}-01`,
    yearStart: `${today.slice(0, 4)}-01-01`,
  };
}

export interface BusinessPeriod {
  /** Σ completed-sale totals for the period (after discounts). */
  sales_paisa: number;
  /** Sales minus Σ sold lines at current cost (the profit ESTIMATE). */
  profit_paisa: number;
  bills: number;
}

export interface BusinessPeriods {
  yesterday: BusinessPeriod;
  last7Days: BusinessPeriod;
  thisMonth: BusinessPeriod;
  thisYear: BusinessPeriod;
}

function emptyBusinessPeriod(): BusinessPeriod {
  return { sales_paisa: 0, profit_paisa: 0, bills: 0 };
}

function addPoint(
  period: BusinessPeriod,
  point: XonaDailyPoint,
): void {
  period.sales_paisa += point.sales_paisa;
  period.profit_paisa += point.profit_paisa;
  period.bills += point.bills;
}

/**
 * Bucket daily series points into the four Business Overview
 * periods. The periods overlap by design (yesterday ⊂ last 7 days
 * ⊂ this month ⊂ this year, except at month/year edges), and each
 * bucket is a plain sum of its days' points — so This Month here
 * equals the Xona month KPI, and This Year is the sum of the year's
 * daily points. Points outside every period (e.g. last year's
 * December when today is in January) contribute to nothing.
 */
export function summarizeBusinessPeriods(
  points: readonly XonaDailyPoint[],
  today: string,
): BusinessPeriods {
  const bounds = xonaBusinessPeriodBounds(today);
  const yearPrefix = today.slice(0, 4);
  const monthPrefix = today.slice(0, 7);
  const out: BusinessPeriods = {
    yesterday: emptyBusinessPeriod(),
    last7Days: emptyBusinessPeriod(),
    thisMonth: emptyBusinessPeriod(),
    thisYear: emptyBusinessPeriod(),
  };
  for (const p of points) {
    if (p.date === bounds.yesterday) addPoint(out.yesterday, p);
    if (p.date >= bounds.last7DaysStart && p.date <= today) {
      addPoint(out.last7Days, p);
    }
    if (p.date.startsWith(monthPrefix)) addPoint(out.thisMonth, p);
    if (p.date.startsWith(yearPrefix)) addPoint(out.thisYear, p);
  }
  return out;
}

/**
 * Items sold today: Σ base_qty of today's completed-sale lines,
 * rounded to 3 decimals (the top-products units convention — a kg
 * sale of 0.333 stays 0.333, not 0). Lines dated any other day
 * contribute nothing; the count is a quantity, not a line count.
 */
export function todayItemsSold(
  items: readonly XonaDailyItemRow[],
  today: string,
): number {
  let total = 0;
  for (const item of items) {
    if (item.date === today) total += Number(item.base_qty);
  }
  return Math.round(total * 1000) / 1000;
}

// ---------------------------------------------------------------------------
// Stock values for the Business Overview balance / stock cards.
// ---------------------------------------------------------------------------

export interface StockValueRow {
  /** On-hand quantity, base units (fetchStock total_qty). */
  total_qty: number;
  /** On-hand stock at batch cost (fetchStock stock_value_paisa). */
  cost_value_paisa: number;
  /** The product's CURRENT retail price per base unit. */
  retail_price_paisa: number;
  /** The product's CURRENT wholesale price per base unit, or null
   *  when the product has none — contributes 0 to the wholesale
   *  value (never falls back to the retail price). */
  wholesale_price_paisa: number | null;
}

export interface StockValues {
  /** On-hand stock at batch cost (No Profit) — equals the stock
   *  card's stock_value_paisa. */
  cost_value_paisa: number;
  /** On-hand stock at sale prices (Total Stock Value With Profit):
   *  Σ round(qty × retail price). */
  value_with_profit_paisa: number;
  /** On-hand stock at wholesale prices (Total Stock Value Wholesale
   *  Profit): Σ round(qty × wholesale price). This is a VALUE, not
   *  a profit — the wholesale profit is
   *  profit_after_sale_wholesale_paisa below. */
  wholesale_profit_paisa: number;
  /** Profit if all on-hand stock sold at sale price:
   *  value_with_profit − cost. */
  profit_after_sale_paisa: number;
  /** Profit if all on-hand stock sold at wholesale:
   *  wholesale value − cost. */
  profit_after_sale_wholesale_paisa: number;
}

/**
 * Value the on-hand stock three ways from the same rows: at batch
 * cost, at current retail price and at current wholesale price.
 * Each product's value rounds per product (the stock-value
 * convention), then sums — so value_with_profit_paisa equals
 * Σ fetchStock stock_retail_value_paisa exactly.
 */
export function summarizeStockValues(
  rows: readonly StockValueRow[],
): StockValues {
  let cost = 0;
  let retail = 0;
  let wholesale = 0;
  for (const row of rows) {
    cost += row.cost_value_paisa;
    retail += Math.round(row.total_qty * row.retail_price_paisa);
    wholesale += Math.round(
      row.total_qty * (row.wholesale_price_paisa ?? 0),
    );
  }
  return {
    cost_value_paisa: cost,
    value_with_profit_paisa: retail,
    wholesale_profit_paisa: wholesale,
    profit_after_sale_paisa: retail - cost,
    profit_after_sale_wholesale_paisa: wholesale - cost,
  };
}
