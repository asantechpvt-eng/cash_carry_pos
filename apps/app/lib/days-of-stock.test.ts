import { test } from "node:test";
import assert from "node:assert/strict";
import { daysOfStock, daysOfStockText, roundDays } from "./days-of-stock.ts";

test("daysOfStock: on-hand ÷ average daily usage over the last 7 days", () => {
  // 70 kg used in 7 days = 10/day; 50 kg on hand → 5 days.
  assert.equal(daysOfStock(50, 70), 5);
  // 3 used in 7 days; 2 on hand → 2 ÷ (3/7) = 4.666… → 4.7 (1dp half-up).
  assert.equal(daysOfStock(2, 3), 4.7);
  // Fractional on-hand: 166.5 g left, 333 g used → 166.5×7/333 = 3.5.
  assert.equal(daysOfStock(166.5, 333), 3.5);
});

test("daysOfStock: zero usage means no forecast (never Infinity)", () => {
  assert.equal(daysOfStock(500, 0), null);
  assert.equal(daysOfStock(0, 0), null);
  assert.equal(daysOfStock(500, -4), null); // net-reversed window clamps to no-use
});

test("daysOfStock: zero on-hand with real usage is a true 0", () => {
  assert.equal(daysOfStock(0, 70), 0);
  assert.equal(daysOfStock(-5, 70), 0); // a negative shelf figure never yields negative days
});

test("daysOfStock: non-finite inputs yield no forecast", () => {
  assert.equal(daysOfStock(Number.NaN, 70), null);
  assert.equal(daysOfStock(50, Number.POSITIVE_INFINITY), null);
});

test("roundDays: half-up to one decimal", () => {
  assert.equal(roundDays(4.65), 4.7);
  assert.equal(roundDays(4.64), 4.6);
  assert.equal(roundDays(5), 5);
});

test("daysOfStockText: the design's hint phrasing", () => {
  assert.equal(daysOfStockText(null), null);
  assert.equal(daysOfStockText(5), "≈ 5 days at the last 7 days' use");
  assert.equal(daysOfStockText(1), "≈ 1 day at the last 7 days' use");
  assert.equal(daysOfStockText(4.7), "≈ 4.7 days at the last 7 days' use");
  assert.equal(daysOfStockText(0.4), "Less than a day at the last 7 days' use");
  assert.equal(daysOfStockText(0), "≈ 0 days at the last 7 days' use");
});
