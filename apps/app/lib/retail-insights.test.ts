// Tests for lib/retail-insights.ts (Wave 2 h7).
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyDailyUnits, computeSalesInsights, dateWindow } from "./retail-insights.ts";

test("dateWindow is inclusive, oldest first", () => {
  assert.deepEqual(dateWindow("2026-10-19", 3), ["2026-10-17", "2026-10-18", "2026-10-19"]);
  assert.deepEqual(dateWindow("2026-10-19", 1), ["2026-10-19"]);
});

test("computeSalesInsights aggregates trend, tops, category and counter", () => {
  const insights = computeSalesInsights({
    endDate: "2026-10-19",
    days: 7,
    sales: [
      { date: "2026-10-19", counter_no: 1, status: "completed", total_paisa: 10000 },
      { date: "2026-10-19", counter_no: 2, status: "completed", total_paisa: 4000 },
      { date: "2026-10-18", counter_no: 1, status: "completed", total_paisa: 6000 },
      { date: "2026-10-18", counter_no: 1, status: "void", total_paisa: 99999 },
      { date: "2026-09-01", counter_no: 1, status: "completed", total_paisa: 7777 },
    ],
    items: [
      { product_id: "p1", product_name: "Rice", category: "Grocery", qty: 5, line_total_paisa: 12000 },
      { product_id: "p2", product_name: "Oil", category: "Grocery", qty: 2, line_total_paisa: 5000 },
      { product_id: "p1", product_name: "Rice", category: "Grocery", qty: 1, line_total_paisa: 3000 },
    ],
  });
  assert.equal(insights.trend.length, 7);
  assert.equal(insights.total_revenue_paisa, 20000);
  assert.equal(insights.total_bills, 3);
  assert.equal(insights.total_units, 8);
  assert.equal(insights.top_by_revenue[0].product_id, "p1");
  assert.equal(insights.top_by_revenue[0].revenue_paisa, 15000);
  assert.equal(insights.top_by_units[0].units, 6);
  assert.equal(insights.top_category?.category, "Grocery");
  assert.equal(insights.best_counter?.counter_no, 1);
  assert.equal(insights.best_counter?.revenue_paisa, 16000);
  const day19 = insights.trend.find((t) => t.date === "2026-10-19");
  assert.equal(day19?.revenue_paisa, 14000);
  assert.equal(day19?.bills, 2);
});

test("applyDailyUnits folds per-day units into the trend", () => {
  const base = computeSalesInsights({ endDate: "2026-10-19", days: 2, sales: [], items: [] });
  const trend = applyDailyUnits(base.trend, [
    { date: "2026-10-19", qty: 3 },
    { date: "2026-10-19", qty: 1.5 },
    { date: "2026-10-18", qty: 2 },
  ]);
  assert.equal(trend.find((t) => t.date === "2026-10-19")?.units, 4.5);
  assert.equal(trend.find((t) => t.date === "2026-10-18")?.units, 2);
});

test("empty window yields zeroed insights, no top category/counter", () => {
  const insights = computeSalesInsights({ endDate: "2026-10-19", days: 30, sales: [], items: [] });
  assert.equal(insights.total_revenue_paisa, 0);
  assert.equal(insights.top_category, null);
  assert.equal(insights.best_counter, null);
});
