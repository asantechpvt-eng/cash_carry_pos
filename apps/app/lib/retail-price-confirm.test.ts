// Pins for the Dec 7, 2026 price-change confirmation (owner:
// "price km or zyada confirmation krni h stock movement m").
// A cost / marked price change must show old → new, the
// difference, and the effect on the stock on hand before saving.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  costChangeSummary,
  markedPricePaisa,
  markdownChangeSummary,
} from "./retail-price-confirm.ts";

test("cost up: per-unit delta and whole-pile revalue", () => {
  const s = costChangeSummary(28500, 30000, 20);
  assert.equal(s.deltaPaisa, 1500);
  assert.equal(s.valueDeltaPaisa, 30000);
  assert.equal(s.direction, "up");
});

test("cost down: negative delta and revalue", () => {
  const s = costChangeSummary(30000, 28500, 20);
  assert.equal(s.deltaPaisa, -1500);
  assert.equal(s.valueDeltaPaisa, -30000);
  assert.equal(s.direction, "down");
});

test("unchanged cost: zero delta, zero revalue", () => {
  const s = costChangeSummary(28500, 28500, 20);
  assert.equal(s.deltaPaisa, 0);
  assert.equal(s.valueDeltaPaisa, 0);
  assert.equal(s.direction, "same");
});

test("fractional quantities revalue on the exact on-hand qty", () => {
  const s = costChangeSummary(10000, 10100, 2.5);
  assert.equal(s.valueDeltaPaisa, 250);
});

test("marked price: 10% off Rs 440 is Rs 396", () => {
  assert.equal(markedPricePaisa(44000, 10), 39600);
});

test("marked price: no markdown is the full price", () => {
  assert.equal(markedPricePaisa(44000, null), 44000);
  assert.equal(markedPricePaisa(44000, 0), 44000);
});

test("marked price: rounds to the paisa like the counter", () => {
  assert.equal(markedPricePaisa(999, 10), 899);
});

test("markdown set: 10% off drops the marked price", () => {
  const s = markdownChangeSummary(44000, null, 10);
  assert.equal(s.oldMarkedPaisa, 44000);
  assert.equal(s.newMarkedPaisa, 39600);
  assert.equal(s.deltaPaisa, -4400);
  assert.equal(s.direction, "down");
});

test("markdown clear: full price comes back", () => {
  const s = markdownChangeSummary(44000, 10, null);
  assert.equal(s.oldMarkedPaisa, 39600);
  assert.equal(s.newMarkedPaisa, 44000);
  assert.equal(s.deltaPaisa, 4400);
  assert.equal(s.direction, "up");
});

test("markdown same percent is no change", () => {
  const s = markdownChangeSummary(44000, 10, 10);
  assert.equal(s.deltaPaisa, 0);
  assert.equal(s.direction, "same");
});
