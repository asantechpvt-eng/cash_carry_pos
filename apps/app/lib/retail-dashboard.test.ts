// Unit tests for the retail dashboard / sales-report aggregation
// (lib/retail-dashboard.ts, Retail POS C3): grouping reuses the
// day-close aggregation, totals reconcile at every level, a
// single-day day-grouped report matches the day close exactly, and
// the gross profit estimate values lines at current product cost.
// Run: node --test lib/retail-dashboard.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildXonaDailySeries,
  grossProfitEstimatePaisa,
  selectedLineProfitPaisa,
  groupXonaWeeks,
  shiftDate,
  soldItemCostPaisa,
  summarizeBusinessPeriods,
  summarizeRetailSales,
  summarizeStockValues,
  sumXonaMonth,
  todayItemsSold,
  topXonaProducts,
  xonaBusinessPeriodBounds,
  xonaDateRange,
  xonaMonthBounds,
  type XonaDailyItemRow,
  type XonaDailyPoint,
  type XonaDailySaleRow,
} from "./retail-dashboard.ts";
import { summarizeDayClose } from "./retail-day-close.ts";

const ALI = "11111111-1111-4111-8111-111111111111";
const MAIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const NORTH = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function row(partial: Partial<RetailReportSaleRow>): RetailReportSaleRow {
  return {
    counter_no: 1,
    cashier_user_id: ALI,
    cashier_name: "Ali Raza",
    status: "completed",
    payment_method: "cash",
    subtotal_paisa: 10000,
    discount_paisa: 0,
    total_paisa: 10000,
    branch_id: MAIN,
    branch_name: "Main Branch",
    sale_date: "2026-10-18",
    ...partial,
  };
}

const ROWS: RetailReportSaleRow[] = [
  row({}),
  row({
    counter_no: 2,
    payment_method: "card",
    subtotal_paisa: 25000,
    discount_paisa: 2000,
    total_paisa: 23000,
  }),
  row({
    branch_id: NORTH,
    branch_name: "North Branch",
    payment_method: "credit",
    subtotal_paisa: 9000,
    total_paisa: 9000,
  }),
  row({
    sale_date: "2026-10-17",
    payment_method: "split",
    subtotal_paisa: 30000,
    total_paisa: 30000,
  }),
  row({
    status: "void",
    payment_method: "cash",
    subtotal_paisa: 5000,
    total_paisa: 5000,
  }),
];

test("totals: every completed sale counted once, voids only in void figures", () => {
  const r = summarizeRetailSales(ROWS, "day");
  assert.equal(r.totals.bills, 4);
  assert.equal(r.totals.gross_paisa, 74000);
  assert.equal(r.totals.discount_paisa, 2000);
  assert.equal(r.totals.total_paisa, 72000);
  assert.equal(r.totals.cash_paisa, 10000);
  assert.equal(r.totals.card_paisa, 23000);
  assert.equal(r.totals.credit_paisa, 9000);
  assert.equal(r.totals.split_paisa, 30000);
  assert.equal(r.totals.voids_count, 1);
  assert.equal(r.totals.voids_paisa, 5000);
  assert.equal(
    r.totals.cash_paisa +
      r.totals.card_paisa +
      r.totals.credit_paisa +
      r.totals.split_paisa,
    r.totals.total_paisa,
  );
  assert.equal(r.totals.gross_paisa - r.totals.discount_paisa, r.totals.total_paisa);
});

test("groupBy=day: rows sort by date and sum to the totals", () => {
  const r = summarizeRetailSales(ROWS, "day");
  assert.deepEqual(
    r.rows.map((x) => x.date),
    ["2026-10-17", "2026-10-18"],
  );
  const today = r.rows[1];
  assert.equal(today.bills, 3);
  assert.equal(today.total_paisa, 42000);
  assert.equal(today.branch_id, null);
  assert.equal(
    r.rows.reduce((s, x) => s + x.total_paisa, 0),
    r.totals.total_paisa,
  );
});

test("single-day report matches the day-close aggregation exactly", () => {
  const oneDay = ROWS.filter((x) => x.sale_date === "2026-10-18");
  const report = summarizeRetailSales(oneDay, "day");
  const dayClose = summarizeDayClose(oneDay);
  assert.equal(report.rows.length, 1);
  assert.deepEqual(
    {
      bills: report.totals.bills,
      gross_paisa: report.totals.gross_paisa,
      discount_paisa: report.totals.discount_paisa,
      total_paisa: report.totals.total_paisa,
      cash_paisa: report.totals.cash_paisa,
      card_paisa: report.totals.card_paisa,
      credit_paisa: report.totals.credit_paisa,
      split_paisa: report.totals.split_paisa,
    },
    {
      bills: dayClose.consolidated.bills,
      gross_paisa: dayClose.consolidated.gross_paisa,
      discount_paisa: dayClose.consolidated.discount_paisa,
      total_paisa: dayClose.consolidated.total_paisa,
      cash_paisa: dayClose.consolidated.cash_paisa,
      card_paisa: dayClose.consolidated.card_paisa,
      credit_paisa: dayClose.consolidated.credit_paisa,
      split_paisa: dayClose.consolidated.split_paisa,
    },
  );
});

test("groupBy=branch: branch names carried, rows sum to the totals", () => {
  const r = summarizeRetailSales(ROWS, "branch");
  assert.deepEqual(
    r.rows.map((x) => x.branch_name),
    ["Main Branch", "North Branch"],
  );
  const main = r.rows[0];
  assert.equal(main.branch_id, MAIN);
  // Main Branch has the cash + card completed sales and the void.
  assert.equal(main.bills, 3);
  assert.equal(main.total_paisa, 63000);
  assert.equal(main.voids_count, 1);
  assert.equal(r.rows[1].credit_paisa, 9000);
  assert.equal(
    r.rows.reduce((s, x) => s + x.bills, 0),
    r.totals.bills,
  );
});

test("groupBy=counter: har branch ka counter alag, rows sum to the totals", () => {
  const r = summarizeRetailSales(ROWS, "counter");
  // Main Counter 1, Main Counter 2, North Counter 1 — North ka
  // Counter 1 Main ke Counter 1 mein mix nahi hota.
  assert.deepEqual(
    r.rows.map((x) => `${x.branch_name}:${x.counter_no}`),
    ["Main Branch:1", "Main Branch:2", "North Branch:1"],
  );
  assert.equal(r.rows[0].bills, 2);
  assert.equal(r.rows[0].credit_paisa, 0);
  assert.equal(r.rows[1].card_paisa, 23000);
  assert.equal(r.rows[2].credit_paisa, 9000);
  assert.equal(
    r.rows.reduce((s, x) => s + x.total_paisa, 0),
    r.totals.total_paisa,
  );
});

test("empty range: no rows, all-zero totals", () => {
  const r = summarizeRetailSales([], "branch");
  assert.deepEqual(r.rows, []);
  assert.equal(r.totals.bills, 0);
  assert.equal(r.totals.total_paisa, 0);
});

test("gross profit estimate: total minus lines at current cost, per-line rounding", () => {
  // 2.5 base units at Rs 60.10 cost = 15025 paisa exactly.
  assert.equal(soldItemCostPaisa({ base_qty: 2.5, cost_paisa: 6010 }), 15025);
  // 0.333 kg at 100 paisa rounds to 33 paisa for the line.
  assert.equal(soldItemCostPaisa({ base_qty: 0.333, cost_paisa: 100 }), 33);
  assert.equal(
    grossProfitEstimatePaisa(72000, [
      { base_qty: 2, cost_paisa: 5000 },
      { base_qty: 1.5, cost_paisa: 4000 },
    ]),
    72000 - 10000 - 6000,
  );
  assert.equal(grossProfitEstimatePaisa(5000, []), 5000);
});

test("F8 selected-line profit changes with the selected item (owner Dec 16 stale price)", () => {
  // Item A: net Rs 200, cost Rs 150 -> profit Rs 50.
  assert.equal(selectedLineProfitPaisa({ netTotalPaisa: 20000, qty: 1, factorToBase: 1, costPaisa: 15000 }), 5000);
  // Item B selected next: net Rs 1,000, cost Rs 600 -> Rs 400, not A's 50.
  assert.equal(selectedLineProfitPaisa({ netTotalPaisa: 100000, qty: 1, factorToBase: 1, costPaisa: 60000 }), 40000);
  // Nested child 500g (factor 0.5) x2: net Rs 280, cost 2x0.5xRs200=Rs200.
  assert.equal(selectedLineProfitPaisa({ netTotalPaisa: 28000, qty: 2, factorToBase: 0.5, costPaisa: 20000 }), 8000);
  // Return line: signed negative profit.
  assert.equal(selectedLineProfitPaisa({ netTotalPaisa: -20000, qty: -1, factorToBase: 1, costPaisa: 15000 }), -5000);
});

// ---------------------------------------------------------------------------
// Xona dashboard (Phase 1): daily series, month totals, weekly bars,
// top products — every figure reconciles with the row sets.
// ---------------------------------------------------------------------------

function xSale(partial: Partial<XonaDailySaleRow>): XonaDailySaleRow {
  return {
    date: "2026-11-05",
    status: "completed",
    total_paisa: 10000,
    ...partial,
  };
}

function xItem(partial: Partial<XonaDailyItemRow>): XonaDailyItemRow {
  return {
    date: "2026-11-05",
    product_id: "p1",
    product_name: "Sugar 1kg",
    base_qty: 2,
    cost_paisa: 4000,
    line_total_paisa: 10000,
    ...partial,
  };
}

test("xonaMonthBounds: month start and the previous month's span", () => {
  assert.deepEqual(xonaMonthBounds("2026-11-09"), {
    monthStart: "2026-11-01",
    prevMonthStart: "2026-10-01",
    prevMonthEnd: "2026-10-31",
  });
  // January wraps to the previous December.
  assert.deepEqual(xonaMonthBounds("2026-01-15"), {
    monthStart: "2026-01-01",
    prevMonthStart: "2025-12-01",
    prevMonthEnd: "2025-12-31",
  });
  // February in a leap year ends on the 29th.
  assert.equal(xonaMonthBounds("2024-03-10").prevMonthEnd, "2024-02-29");
});

test("xonaDateRange: inclusive, oldest first, empty when reversed", () => {
  assert.deepEqual(xonaDateRange("2026-11-03", "2026-11-05"), [
    "2026-11-03",
    "2026-11-04",
    "2026-11-05",
  ]);
  assert.deepEqual(xonaDateRange("2026-11-05", "2026-11-03"), []);
});

test("buildXonaDailySeries: zero-filled days, voids excluded, profit is sales minus current cost", () => {
  const series = buildXonaDailySeries({
    sales: [
      xSale({ date: "2026-11-03", total_paisa: 20000 }),
      xSale({ date: "2026-11-03", total_paisa: 5000 }),
      xSale({ date: "2026-11-05", status: "void", total_paisa: 99999 }),
      xSale({ date: "2026-11-05", total_paisa: 10000 }),
    ],
    items: [
      // 2026-11-03 lines cost 2 × 4000 + 1.5 × 2000 = 11000.
      xItem({ date: "2026-11-03", base_qty: 2, cost_paisa: 4000 }),
      xItem({ date: "2026-11-03", base_qty: 1.5, cost_paisa: 2000 }),
      // 2026-11-05 line costs more than the sale: negative profit.
      xItem({ date: "2026-11-05", base_qty: 3, cost_paisa: 5000 }),
    ],
    from: "2026-11-03",
    to: "2026-11-05",
  });
  assert.deepEqual(series, [
    { date: "2026-11-03", sales_paisa: 25000, profit_paisa: 14000, bills: 2 },
    { date: "2026-11-04", sales_paisa: 0, profit_paisa: 0, bills: 0 },
    { date: "2026-11-05", sales_paisa: 10000, profit_paisa: -5000, bills: 1 },
  ]);
});

test("sumXonaMonth + groupXonaWeeks reconcile with the daily series", () => {
  // 2026-11-01 is a Sunday; 2026-11-02 is a Monday.
  const series = buildXonaDailySeries({
    sales: [
      xSale({ date: "2026-11-01", total_paisa: 1000 }),
      xSale({ date: "2026-11-02", total_paisa: 2000 }),
      xSale({ date: "2026-11-08", total_paisa: 4000 }),
      xSale({ date: "2026-11-09", total_paisa: 8000 }),
      xSale({ date: "2026-10-31", total_paisa: 77700 }),
    ],
    items: [],
    from: "2026-10-31",
    to: "2026-11-09",
  });
  const month = sumXonaMonth(series, "2026-11");
  assert.deepEqual(month, { sales_paisa: 15000, profit_paisa: 15000, bills: 4 });
  // October's sale stays out of November's total.
  assert.equal(sumXonaMonth(series, "2026-10").sales_paisa, 77700);
  const weeks = groupXonaWeeks(series.filter((p) => p.date.startsWith("2026-11")));
  assert.deepEqual(
    weeks.map((w) => [w.label, w.sales_paisa, w.bills]),
    [
      ["1–1 Nov", 1000, 1],
      ["2–8 Nov", 6000, 2],
      ["9–9 Nov", 8000, 1],
    ],
  );
  assert.equal(
    weeks.reduce((s, w) => s + w.sales_paisa, 0),
    month.sales_paisa,
  );
  assert.equal(
    weeks.reduce((s, w) => s + w.bills, 0),
    month.bills,
  );
});

test("topXonaProducts: revenue order, units summed, window + limit honoured", () => {
  const items = [
    xItem({ product_id: "p1", product_name: "Sugar 1kg", base_qty: 2, line_total_paisa: 10000 }),
    xItem({ product_id: "p1", product_name: "Sugar 1kg", base_qty: 0.333, line_total_paisa: 1500 }),
    xItem({ date: "2026-11-04", product_id: "p2", product_name: "Tea 500g", base_qty: 5, line_total_paisa: 25000 }),
    xItem({ date: "2026-10-20", product_id: "p3", product_name: "Old Stock", base_qty: 9, line_total_paisa: 99999 }),
    xItem({ date: "2026-11-04", product_id: "p4", product_name: "Rice 5kg", base_qty: 1, line_total_paisa: 3000 }),
  ];
  assert.deepEqual(topXonaProducts(items, "2026-11-01", 3), [
    { product_id: "p2", product_name: "Tea 500g", revenue_paisa: 25000, units: 5 },
    { product_id: "p1", product_name: "Sugar 1kg", revenue_paisa: 11500, units: 2.333 },
    { product_id: "p4", product_name: "Rice 5kg", revenue_paisa: 3000, units: 1 },
  ]);
  // The October row is outside the window; an empty set ranks nothing.
  assert.equal(topXonaProducts(items, "2026-11-01", 5).length, 3);
  assert.deepEqual(topXonaProducts([], "2026-11-01"), []);
});

test("xona empty range: zero-filled series, zero month, no weeks, no top products", () => {
  const series = buildXonaDailySeries({
    sales: [],
    items: [],
    from: "2026-11-07",
    to: "2026-11-09",
  });
  assert.deepEqual(
    series.map((p) => p.sales_paisa),
    [0, 0, 0],
  );
  assert.deepEqual(sumXonaMonth(series, "2026-11"), {
    sales_paisa: 0,
    profit_paisa: 0,
    bills: 0,
  });
  assert.deepEqual(groupXonaWeeks(series), [
    { label: "7–8 Nov", start: "2026-11-07", end: "2026-11-08", sales_paisa: 0, bills: 0 },
    { label: "9–9 Nov", start: "2026-11-09", end: "2026-11-09", sales_paisa: 0, bills: 0 },
  ]);
});

// ---------------------------------------------------------------------------
// Business Overview (Xona §3a): period bounds + bucketing, today's
// items sold, stock values — every figure reconciles with the daily
// series and the stock rows it derives from.
// ---------------------------------------------------------------------------

test("shiftDate: month/year boundaries and leap days", () => {
  assert.equal(shiftDate("2026-11-09", -1), "2026-11-08");
  assert.equal(shiftDate("2026-01-01", -1), "2025-12-31");
  // 2024 is a leap year: the day before 1 Mar is 29 Feb.
  assert.equal(shiftDate("2024-03-01", -1), "2024-02-29");
  assert.equal(shiftDate("2026-11-03", 6), "2026-11-09");
});

test("xonaBusinessPeriodBounds: yesterday, last-7-days start, month and year starts", () => {
  assert.deepEqual(xonaBusinessPeriodBounds("2026-11-09"), {
    yesterday: "2026-11-08",
    last7DaysStart: "2026-11-03",
    monthStart: "2026-11-01",
    yearStart: "2026-01-01",
  });
  // 1 January: yesterday and the last-7-days start fall in the
  // previous year; the year starts today.
  assert.deepEqual(xonaBusinessPeriodBounds("2026-01-01"), {
    yesterday: "2025-12-31",
    last7DaysStart: "2025-12-26",
    monthStart: "2026-01-01",
    yearStart: "2026-01-01",
  });
});

function bizPoint(partial: Partial<XonaDailyPoint>): XonaDailyPoint {
  return {
    date: "2026-11-09",
    sales_paisa: 0,
    profit_paisa: 0,
    bills: 0,
    ...partial,
  };
}

test("summarizeBusinessPeriods: yesterday vs last-7-days vs month vs year boundaries", () => {
  // Today is Monday 2026-11-09. Yesterday 8 Nov; last 7 days start
  // 3 Nov; 2 Nov is inside the month but OUTSIDE the last 7 days;
  // 31 Oct is inside the year but outside the month; 31 Dec 2025
  // is outside the year entirely.
  const points = [
    bizPoint({ date: "2026-11-09", sales_paisa: 10000, profit_paisa: 6000, bills: 2 }),
    bizPoint({ date: "2026-11-08", sales_paisa: 8000, profit_paisa: 5000, bills: 1 }),
    bizPoint({ date: "2026-11-03", sales_paisa: 3000, profit_paisa: 2000, bills: 1 }),
    bizPoint({ date: "2026-11-02", sales_paisa: 2000, profit_paisa: 2000, bills: 1 }),
    bizPoint({ date: "2026-10-31", sales_paisa: 77700, profit_paisa: 77700, bills: 1 }),
    bizPoint({ date: "2025-12-31", sales_paisa: 55500, profit_paisa: 55500, bills: 1 }),
  ];
  assert.deepEqual(summarizeBusinessPeriods(points, "2026-11-09"), {
    yesterday: { sales_paisa: 8000, profit_paisa: 5000, bills: 1 },
    last7Days: { sales_paisa: 21000, profit_paisa: 13000, bills: 4 },
    thisMonth: { sales_paisa: 23000, profit_paisa: 15000, bills: 5 },
    thisYear: { sales_paisa: 100700, profit_paisa: 92700, bills: 6 },
  });
});

test("summarizeBusinessPeriods: year boundary through the daily series", () => {
  // A sale on 31 Dec 2025 must not leak into This Year on 2 Jan
  // 2026, and Yesterday (1 Jan) is exactly the 1 Jan sale.
  const series = buildXonaDailySeries({
    sales: [
      xSale({ date: "2025-12-31", total_paisa: 31000 }),
      xSale({ date: "2026-01-01", total_paisa: 1000 }),
    ],
    items: [],
    from: "2025-12-30",
    to: "2026-01-02",
  });
  const periods = summarizeBusinessPeriods(series, "2026-01-02");
  assert.deepEqual(periods.yesterday, {
    sales_paisa: 1000,
    profit_paisa: 1000,
    bills: 1,
  });
  assert.deepEqual(periods.thisYear, {
    sales_paisa: 1000,
    profit_paisa: 1000,
    bills: 1,
  });
  assert.deepEqual(periods.thisMonth, {
    sales_paisa: 1000,
    profit_paisa: 1000,
    bills: 1,
  });
});

test("summarizeBusinessPeriods: empty series is all zeros", () => {
  assert.deepEqual(
    summarizeBusinessPeriods([], "2026-11-09"),
    {
      yesterday: { sales_paisa: 0, profit_paisa: 0, bills: 0 },
      last7Days: { sales_paisa: 0, profit_paisa: 0, bills: 0 },
      thisMonth: { sales_paisa: 0, profit_paisa: 0, bills: 0 },
      thisYear: { sales_paisa: 0, profit_paisa: 0, bills: 0 },
    },
  );
});

test("todayItemsSold: today's lines only, quantities summed to 3 decimals", () => {
  const items = [
    xItem({ date: "2026-11-09", base_qty: 2 }),
    xItem({ date: "2026-11-09", base_qty: 0.333 }),
    xItem({ date: "2026-11-09", base_qty: 0.333 }),
    // Yesterday's line and a void-day line never count.
    xItem({ date: "2026-11-08", base_qty: 99 }),
  ];
  assert.equal(todayItemsSold(items, "2026-11-09"), 2.666);
  assert.equal(todayItemsSold(items, "2026-11-08"), 99);
  assert.equal(todayItemsSold([], "2026-11-09"), 0);
});

test("summarizeStockValues: cost, retail, wholesale and both profits reconcile", () => {
  const values = summarizeStockValues([
    // 10 units: cost 50000, retail 80000, wholesale 70000.
    { total_qty: 10, cost_value_paisa: 50000, retail_price_paisa: 8000, wholesale_price_paisa: 7000 },
    // 0.333 kg at Rs 60.10 retail rounds per product (2001), no
    // wholesale price contributes 0 to the wholesale value.
    { total_qty: 0.333, cost_value_paisa: 100, retail_price_paisa: 6010, wholesale_price_paisa: null },
    // Zero stock contributes nothing anywhere.
    { total_qty: 0, cost_value_paisa: 0, retail_price_paisa: 9999, wholesale_price_paisa: 8888 },
  ]);
  assert.deepEqual(values, {
    cost_value_paisa: 50100,
    value_with_profit_paisa: 82001,
    wholesale_profit_paisa: 70000,
    profit_after_sale_paisa: 31901,
    profit_after_sale_wholesale_paisa: 19900,
  });
  // The profits are exactly the values minus the cost.
  assert.equal(
    values.profit_after_sale_paisa,
    values.value_with_profit_paisa - values.cost_value_paisa,
  );
  assert.equal(
    values.profit_after_sale_wholesale_paisa,
    values.wholesale_profit_paisa - values.cost_value_paisa,
  );
});

test("summarizeStockValues: empty stock is all zeros", () => {
  assert.deepEqual(summarizeStockValues([]), {
    cost_value_paisa: 0,
    value_with_profit_paisa: 0,
    wholesale_profit_paisa: 0,
    profit_after_sale_paisa: 0,
    profit_after_sale_wholesale_paisa: 0,
  });
});
