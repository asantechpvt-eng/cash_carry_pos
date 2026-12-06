// Tests for lib/retail-top-selling.ts (Phase 5).
import { test } from "node:test";
import assert from "node:assert/strict";
import { computeTopSelling, sortTopSellingByUnits, topSellingTotals } from "./retail-top-selling.ts";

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
    rank: 1, product_id: "p1", product_name: "Rice 1kg",
    units_sold: 5, bills: 2, avg_price_paisa: 50000,
    revenue_paisa: 250000, cost_paisa: 150000, profit_paisa: 100000,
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
