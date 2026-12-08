// Tests for lib/retail-top-selling.ts (Phase 5).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  attachStockCover,
  computeStockCover,
  computeTopSelling,
  sortTopSellingByUnits,
  topSellingTotals,
} from "./retail-top-selling.ts";

const items = [
  { product_id: "p1", product_name: "Rice 1kg", sale_id: "s1", base_qty: 2, line_total_paisa: 100000, cost_paisa: 30000 },
  { product_id: "p1", product_name: "Rice 1kg", sale_id: "s2", base_qty: 3, line_total_paisa: 150000, cost_paisa: 30000 },
  { product_id: "p2", product_name: "Oil 1L", sale_id: "s1", base_qty: 1, line_total_paisa: 80000, cost_paisa: 60000 },
  { product_id: "p2", product_name: "Oil 1L", sale_id: "s1", base_qty: 1, line_total_paisa: 80000, cost_paisa: 60000 },
  { product_id: "p3", product_name: "Sugar", sale_id: "s3", base_qty: 10, line_total_paisa: 50000, cost_paisa: 4000 },
];

test("top selling: ranked by revenue, with bills, avg price and profit estimate", () => {
  const rows = computeTopSelling(items);
  assert.equal(rows.length, 3);
  // Rice: revenue 250000, units 5, bills 2, avg 50000, cost 150000, profit 100000
  assert.deepEqual(rows[0], {
    rank: 1, product_id: "p1", product_name: "Rice 1kg", category: "",
    units_sold: 5, bills: 2, avg_price_paisa: 50000,
    revenue_paisa: 250000, cost_paisa: 150000, profit_paisa: 100000,
    // Stock cover is attached later by the store; the ranking alone
    // honestly reports unknown stock.
    stock_qty: 0, daily_rate: 0, days_cover: null, reorder_status: "unknown",
  });
  // Oil: revenue 160000, units 2, bills 1 (same sale twice = 1 bill)
  assert.equal(rows[1].product_name, "Oil 1L");
  assert.equal(rows[1].bills, 1);
  assert.equal(rows[1].units_sold, 2);
  assert.equal(rows[1].avg_price_paisa, 80000);
  assert.equal(rows[1].profit_paisa, 40000);
  // Sugar last by revenue despite most units
  assert.equal(rows[2].product_name, "Sugar");
  assert.equal(rows[2].units_sold, 10);
  assert.equal(rows[2].profit_paisa, 10000);
  const totals = topSellingTotals(rows);
  assert.equal(totals.revenue_paisa, 460000);
  assert.equal(totals.profit_paisa, 150000);
  assert.equal(totals.units_sold, 17);
});

test("top selling: limit is honoured and empty input ranks nothing", () => {
  assert.deepEqual(computeTopSelling([]), []);
  assert.equal(computeTopSelling(items, { limit: 1 }).length, 1);
  assert.equal(computeTopSelling(items, { limit: 1 })[0].rank, 1);
});

test("top selling: category travels from the sale line into the row", () => {
  const rows = computeTopSelling([
    { product_id: "p1", product_name: "Rice 1kg", sale_id: "s1", base_qty: 2, line_total_paisa: 100000, cost_paisa: 30000, category: "Grocery" },
    { product_id: "p2", product_name: "Oil 1L", sale_id: "s1", base_qty: 1, line_total_paisa: 80000, cost_paisa: 60000 },
  ]);
  assert.equal(rows.find((r) => r.product_id === "p1")!.category, "Grocery");
  assert.equal(rows.find((r) => r.product_id === "p2")!.category, "");
});

test("stock cover: daily rate, days cover and the order/low/ok thresholds", () => {
  // 30 units in 30 days = 1/day; 70 in stock = 70 days of cover.
  assert.deepEqual(computeStockCover(70, 30, 30), { daily_rate: 1, days_cover: 70, reorder_status: "ok" });
  // 5 days of cover = order now (under 7).
  assert.deepEqual(computeStockCover(5, 30, 30), { daily_rate: 1, days_cover: 5, reorder_status: "order" });
  // 10 days = low stock (under 14); 7 is the boundary (low, not order).
  assert.deepEqual(computeStockCover(10, 30, 30), { daily_rate: 1, days_cover: 10, reorder_status: "low" });
  assert.deepEqual(computeStockCover(7, 30, 30), { daily_rate: 1, days_cover: 7, reorder_status: "low" });
  // 14 is the boundary the other way (ok, not low).
  assert.deepEqual(computeStockCover(14, 30, 30), { daily_rate: 1, days_cover: 14, reorder_status: "ok" });
  // No stock at all = 0 days of cover = order now.
  assert.deepEqual(computeStockCover(0, 30, 30), { daily_rate: 1, days_cover: 0, reorder_status: "order" });
  // No sales in the window = no rate, no cover, unknown.
  assert.deepEqual(computeStockCover(50, 0, 30), { daily_rate: 0, days_cover: null, reorder_status: "unknown" });
  // Cover uses the unrounded rate: 1 unit in 30 days, 10 in stock
  // is 300 days — not 333 (which the rounded 0.03/day would give).
  assert.deepEqual(computeStockCover(10, 1, 30), { daily_rate: 0.03, days_cover: 300, reorder_status: "ok" });
});

test("attachStockCover: stock + cover land on the ranked rows, ranks untouched", () => {
  const rows = computeTopSelling(items);
  const covered = attachStockCover(rows, new Map([["p1", 3], ["p3", 100]]), 30);
  const rice = covered.find((r) => r.product_id === "p1")!;
  assert.equal(rice.rank, 1);
  assert.equal(rice.stock_qty, 3);
  // Rice sold 5 in 30 days → 0.17/day; 3 in stock → 18 days cover.
  assert.equal(rice.daily_rate, 0.17);
  assert.equal(rice.days_cover, 18);
  assert.equal(rice.reorder_status, "ok");
  const sugar = covered.find((r) => r.product_id === "p3")!;
  assert.equal(sugar.stock_qty, 100);
  assert.equal(sugar.reorder_status, "ok");
  // Oil has no stock entry → 0 stock, 0 days cover, order now.
  const oil = covered.find((r) => r.product_id === "p2")!;
  assert.equal(oil.stock_qty, 0);
  assert.equal(oil.days_cover, 0);
  assert.equal(oil.reorder_status, "order");
});

test("top selling by units: the same rows re-ranked, never re-derived", () => {
  // Sugar sells the most UNITS (10) but earns the least revenue —
  // the by-units view is a re-sort of the revenue ranking above,
  // so the figures per product are identical, only the order and
  // the ranks change.
  const byRevenue = computeTopSelling(items);
  const byUnits = sortTopSellingByUnits(byRevenue);
  assert.deepEqual(
    byUnits.map((r) => r.product_name),
    ["Sugar", "Rice 1kg", "Oil 1L"],
  );
  assert.deepEqual(
    byUnits.map((r) => r.rank),
    [1, 2, 3],
  );
  for (const row of byUnits) {
    const original = byRevenue.find((r) => r.product_id === row.product_id)!;
    assert.equal(row.revenue_paisa, original.revenue_paisa);
    assert.equal(row.units_sold, original.units_sold);
    assert.equal(row.profit_paisa, original.profit_paisa);
  }
  assert.deepEqual(sortTopSellingByUnits([]), []);
});
