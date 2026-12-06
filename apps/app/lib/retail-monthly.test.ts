// Tests for lib/retail-monthly.ts (Phase 5).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeMonthlySalesProfit,
  monthlyTotals,
  MONTH_LABELS,
} from "./retail-monthly.ts";

test("monthly: twelve rows, Jan–Dec, empty year is all zeros", () => {
  const months = computeMonthlySalesProfit({ sales: [], items: [], year: 2026 });
  assert.equal(months.length, 12);
  assert.deepEqual(months.map((m) => m.label), [...MONTH_LABELS]);
  assert.deepEqual(months.map((m) => m.month), [
    "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06",
    "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12",
  ]);
  assert.ok(months.every((m) => m.revenue_paisa === 0 && m.bills === 0 && m.profit_paisa === 0));
});

test("monthly: revenue, bills and profit estimate per month", () => {
  const months = computeMonthlySalesProfit({
    year: 2026,
    sales: [
      { date: "2026-01-05", status: "completed", total_paisa: 100000 },
      { date: "2026-01-06", status: "completed", total_paisa: 50000 },
      { date: "2026-01-07", status: "void", total_paisa: 999999 },
      { date: "2026-02-01", status: "completed", total_paisa: 20000 },
      { date: "2025-12-31", status: "completed", total_paisa: 77700 },
    ],
    items: [
      { date: "2026-01-05", base_qty: 2, cost_paisa: 30000 },
      { date: "2026-01-06", base_qty: 1, cost_paisa: 10000 },
      { date: "2026-01-07", base_qty: 5, cost_paisa: 10000 },
      { date: "2026-02-01", base_qty: 1, cost_paisa: 25000 },
    ],
  });
  const jan = months[0];
  assert.equal(jan.revenue_paisa, 150000);
  assert.equal(jan.bills, 2);
  assert.equal(jan.cost_paisa, 70000);
  assert.equal(jan.profit_paisa, 80000);
  const feb = months[1];
  assert.equal(feb.revenue_paisa, 20000);
  assert.equal(feb.cost_paisa, 25000);
  assert.equal(feb.profit_paisa, -5000);
  assert.equal(months[11].revenue_paisa, 0, "2025 sale must not leak into 2026");
  const totals = monthlyTotals(months);
  assert.equal(totals.revenue_paisa, 170000);
  assert.equal(totals.bills, 3);
  assert.equal(totals.profit_paisa, 75000);
});
