// Unit tests for the Owner Clarity glance helpers
// (lib/owner-glance.ts): period selection from SQL bounds, the
// stock in/out sign split over signed movement values, the profit
// formula, and expense category grouping. The server module feeds
// these helpers the canonical sources' raw values, so these are
// the figures the Accounting Dashboard strip runs.
// Run: node --test lib/owner-glance.test.ts   (from apps/app)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  estimatedProfitPaisa,
  glancePeriod,
  groupExpensesByCategory,
  isGlancePreset,
  splitMovementValue,
  sumExpensesPaisa,
  sumStockInOut,
  type GlanceBounds,
} from "./owner-glance.ts";

// A Wednesday trading day; week began Monday, month began the 1st.
const BOUNDS: GlanceBounds = {
  today: "2026-10-21",
  weekFrom: "2026-10-19",
  monthFrom: "2026-10-01",
};

test("period: today is the single current trading day", () => {
  assert.deepEqual(glancePeriod("today", BOUNDS), {
    preset: "today",
    from: "2026-10-21",
    to: "2026-10-21",
  });
});

test("period: week runs Monday to today", () => {
  assert.deepEqual(glancePeriod("week", BOUNDS), {
    preset: "week",
    from: "2026-10-19",
    to: "2026-10-21",
  });
});

test("period: month runs the 1st to today", () => {
  assert.deepEqual(glancePeriod("month", BOUNDS), {
    preset: "month",
    from: "2026-10-01",
    to: "2026-10-21",
  });
});

test("period: on the 1st of a month (and a Monday) every window collapses to today", () => {
  // The SQL bounds LEAST() guarantees weekFrom/monthFrom never run
  // past the trading day; with all three equal, every preset is the
  // single day — the bounds can never invert a window.
  const b: GlanceBounds = {
    today: "2026-09-30",
    weekFrom: "2026-09-30",
    monthFrom: "2026-09-30",
  };
  for (const p of ["today", "week", "month"] as const) {
    const w = glancePeriod(p, b);
    assert.equal(w.from, "2026-09-30");
    assert.equal(w.to, "2026-09-30");
  }
});

test("isGlancePreset accepts only the three presets", () => {
  assert.equal(isGlancePreset("today"), true);
  assert.equal(isGlancePreset("week"), true);
  assert.equal(isGlancePreset("month"), true);
  assert.equal(isGlancePreset("custom"), false);
  assert.equal(isGlancePreset(""), false);
  assert.equal(isGlancePreset(null), false);
});

test("splitMovementValue: positive is in, negative is out, zero is neither", () => {
  assert.deepEqual(splitMovementValue(150_00), { inPaisa: 150_00, outPaisa: 0 });
  assert.deepEqual(splitMovementValue(-275_50), { inPaisa: 0, outPaisa: 275_50 });
  assert.deepEqual(splitMovementValue(0), { inPaisa: 0, outPaisa: 0 });
});

test("sumStockInOut: sums each side and keeps in − out === net movement", () => {
  const values = [500_00, -120_00, 250_00, -30_00, 0, -450_00];
  const { stockInPaisa, stockOutPaisa } = sumStockInOut(values);
  assert.equal(stockInPaisa, 750_00);
  assert.equal(stockOutPaisa, 600_00);
  const net = values.reduce((a, v) => a + v, 0);
  assert.equal(stockInPaisa - stockOutPaisa, net);
});

test("sumStockInOut: the server's two sign-bucket sums classify identically to per-row", () => {
  // owner-glance-server sums positives and negatives in SQL and
  // feeds the two bucket sums through this helper — the result must
  // equal the per-row split for any ledger.
  const rows = [900_00, -100_00, -250_00, 400_00, -50_00, 0];
  const perRow = sumStockInOut(rows);
  const bucketed = sumStockInOut([
    rows.filter((v) => v > 0).reduce((a, v) => a + v, 0),
    rows.filter((v) => v < 0).reduce((a, v) => a + v, 0),
  ]);
  assert.deepEqual(bucketed, perRow);
});

test("sumStockInOut: empty ledger is zero on both sides", () => {
  assert.deepEqual(sumStockInOut([]), { stockInPaisa: 0, stockOutPaisa: 0 });
});

test("estimatedProfitPaisa: sales minus stock out minus expenses", () => {
  assert.equal(estimatedProfitPaisa(1000_00, 300_00, 200_00), 500_00);
  assert.equal(estimatedProfitPaisa(0, 0, 0), 0);
  // A loss-making period stays a plain negative — no clamping.
  assert.equal(estimatedProfitPaisa(100_00, 300_00, 50_00), -250_00);
});

const EXPENSE_ROWS = [
  { category_id: "c-rent", category_name: "Rent", amount_paisa: 50000_00 },
  { category_id: "c-util", category_name: "Utilities", amount_paisa: 4200_00 },
  { category_id: "c-util", category_name: "Utilities", amount_paisa: 1800_00 },
  { category_id: "c-gas", category_name: "Gas", amount_paisa: 6000_00 },
];

test("groupExpensesByCategory: totals + counts, largest first", () => {
  assert.deepEqual(groupExpensesByCategory(EXPENSE_ROWS), [
    { category_id: "c-rent", category_name: "Rent", entries: 1, total_paisa: 50000_00 },
    { category_id: "c-gas", category_name: "Gas", entries: 1, total_paisa: 6000_00 },
    { category_id: "c-util", category_name: "Utilities", entries: 2, total_paisa: 6000_00 },
  ]);
});

test("groupExpensesByCategory: equal totals order by name (stable)", () => {
  const rows = [
    { category_id: "b", category_name: "Utilities", amount_paisa: 100 },
    { category_id: "a", category_name: "Gas", amount_paisa: 100 },
  ];
  assert.deepEqual(
    groupExpensesByCategory(rows).map((g) => g.category_name),
    ["Gas", "Utilities"],
  );
});

test("groupExpensesByCategory: no rows, no groups", () => {
  assert.deepEqual(groupExpensesByCategory([]), []);
});

test("sumExpensesPaisa ties to the category grouping's total", () => {
  const grouped = groupExpensesByCategory(EXPENSE_ROWS);
  assert.equal(
    sumExpensesPaisa(EXPENSE_ROWS),
    grouped.reduce((a, g) => a + g.total_paisa, 0),
  );
  assert.equal(sumExpensesPaisa(EXPENSE_ROWS), 62000_00);
  assert.equal(sumExpensesPaisa([]), 0);
});
