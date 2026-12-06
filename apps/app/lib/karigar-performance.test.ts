// Unit tests for karigar performance helpers
// (lib/karigar-performance.ts, 164, Phase 3 People/Shop).
// Run: npm test lib/karigar-performance.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parsePerformancePeriod,
  performanceTotals,
  toQty,
  wastagePct,
} from "./karigar-performance.ts";

test("wastagePct: wasted over everything made, 0 when nothing made", () => {
  assert.equal(wastagePct({ unitsProduced: 90, unitsWasted: 10 }), 10);
  assert.equal(wastagePct({ unitsProduced: 0, unitsWasted: 0 }), 0);
  assert.equal(wastagePct({ unitsProduced: 0, unitsWasted: 5 }), 100);
});

test("toQty: pg numeric strings become numbers, junk becomes 0", () => {
  assert.equal(toQty("20.000"), 20);
  assert.equal(toQty(7), 7);
  assert.equal(toQty(null), 0);
  assert.equal(toQty("abc"), 0);
});

test("performanceTotals: sums rows and derives the overall waste %", () => {
  const totals = performanceTotals([
    { userId: "a", name: "A", completedOrders: 2, unitsProduced: 40, unitsWasted: 2, inProgressOrders: 1 },
    { userId: "b", name: "B", completedOrders: 1, unitsProduced: 10, unitsWasted: 0, inProgressOrders: 0 },
  ]);
  assert.equal(totals.karigars, 2);
  assert.equal(totals.completedOrders, 3);
  assert.equal(totals.unitsProduced, 50);
  assert.equal(totals.unitsWasted, 2);
  assert.equal(totals.inProgressOrders, 1);
  assert.equal(totals.wastagePct, (2 / 52) * 100);
  assert.deepEqual(performanceTotals([]), {
    karigars: 0,
    completedOrders: 0,
    unitsProduced: 0,
    unitsWasted: 0,
    inProgressOrders: 0,
    wastagePct: 0,
  });
});

test("parsePerformancePeriod: presets and explicit ranges", () => {
  const now = new Date(2026, 10, 10, 12, 0); // 2026-11-10
  assert.deepEqual(parsePerformancePeriod({ preset: "7d" }, now), {
    from: "2026-11-04",
    to: "2026-11-11",
    label: "Last 7 days",
  });
  assert.deepEqual(parsePerformancePeriod({ preset: "month" }, now), {
    from: "2026-11-01",
    to: "2026-11-11",
    label: "This month",
  });
  assert.deepEqual(parsePerformancePeriod({}, now), {
    from: "2026-10-12",
    to: "2026-11-11",
    label: "Last 30 days",
  });
  assert.deepEqual(
    parsePerformancePeriod({ from: "2026-10-01", to: "2026-10-31" }, now),
    { from: "2026-10-01", to: "2026-11-01", label: "2026-10-01 to 2026-10-31" },
  );
  // Bad explicit range falls back to the default, never an error.
  assert.equal(parsePerformancePeriod({ from: "2026-10-31", to: "2026-10-01" }, now).label, "Last 30 days");
  assert.equal(parsePerformancePeriod({ from: "not-a-date", to: "2026-10-01" }, now).label, "Last 30 days");
});
