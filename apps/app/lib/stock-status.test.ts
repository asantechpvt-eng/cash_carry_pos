// Unit tests for the stock status classification (lib/stock-status.ts).
// Run: node --test lib/stock-status.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { stockStatusOf, STOCK_STATUS_LABELS } from "./stock-status.ts";

test("zero stock is out, whatever the reorder level", () => {
  assert.equal(stockStatusOf(0, 0), "out");
  assert.equal(stockStatusOf(0, 500), "out");
});

test("negative stock (oversold) is out, not low", () => {
  assert.equal(stockStatusOf(-250, 500), "out");
  assert.equal(stockStatusOf(-0.5, 0), "out");
});

test("positive stock at or under reorder is low", () => {
  assert.equal(stockStatusOf(500, 500), "low");
  assert.equal(stockStatusOf(1, 500), "low");
  assert.equal(stockStatusOf(0.25, 0.5), "low");
});

test("stock above reorder is ok", () => {
  assert.equal(stockStatusOf(501, 500), "ok");
  assert.equal(stockStatusOf(10, 0), "ok");
});

test("no reorder level set: any positive stock is ok", () => {
  assert.equal(stockStatusOf(1, 0), "ok");
  assert.equal(stockStatusOf(0.001, 0), "ok");
});

test("every status has a non-empty owner-facing label", () => {
  for (const s of ["out", "low", "ok"] as const) {
    assert.equal(typeof STOCK_STATUS_LABELS[s], "string");
    assert.ok(STOCK_STATUS_LABELS[s].length > 0);
  }
  assert.match(STOCK_STATUS_LABELS.out, /out of stock/i);
});
