import { test } from "node:test";
import assert from "node:assert/strict";
import {
  countVariance,
  foldWarehouseReport,
  VARIANCE_FLAG_VALUE_PAISA,
} from "./warehouse.ts";
import type { InOutBreakdownEntry } from "./stock-in-out.ts";

// ---------------------------------------------------------------------------
// countVariance — the flag rule: |value| >= Rs 500 OR |qty| > 10% of
// expected. Flagging is presentation only; the numbers themselves
// must always be the plain difference at the given rate.
// ---------------------------------------------------------------------------

test("countVariance: exact count is zero and unflagged", () => {
  const v = countVariance(10_000, 10_000, 50);
  assert.equal(v.variance_qty, 0);
  assert.equal(v.variance_value_paisa, 0);
  assert.equal(v.flagged, false);
  assert.deepEqual(v.reasons, []);
});

test("countVariance: small shortage is unflagged", () => {
  // 100 g short of 10 kg at 50 paisa/g = Rs 50, 1% — a normal
  // counting tolerance, no flag.
  const v = countVariance(10_000, 9_900, 50);
  assert.equal(v.variance_qty, -100);
  assert.equal(v.variance_value_paisa, -5_000);
  assert.equal(v.flagged, false);
});

test("countVariance: flags on value at exactly the Rs 500 threshold", () => {
  // 1,000 g at 50 paisa/g = exactly Rs 500 of variance value.
  const v = countVariance(20_000, 19_000, 50);
  assert.equal(Math.abs(v.variance_value_paisa), VARIANCE_FLAG_VALUE_PAISA);
  assert.equal(v.flagged, true);
  assert.ok(v.reasons.includes("value"));
});

test("countVariance: flags on qty fraction even when the value is small", () => {
  // Cheap ingredient: 200 g expected, 150 g counted = 25% short but
  // only Rs 2.50 of value at 5 paisa/g — the qty rule catches it.
  const v = countVariance(200, 150, 5);
  assert.equal(v.variance_value_paisa, -250);
  assert.equal(v.flagged, true);
  assert.deepEqual(v.reasons, ["qty"]);
});

test("countVariance: qty rule needs a positive expectation", () => {
  // Nothing expected, something counted: no qty-fraction verdict
  // (division by an absent expectation would flag every receipt
  // question); the value rule still applies on its own.
  const v = countVariance(0, 100, 5);
  assert.equal(v.flagged, false);
  const big = countVariance(0, 20_000, 50);
  assert.equal(big.flagged, true);
  assert.deepEqual(big.reasons, ["value"]);
});

test("countVariance: fractional quantities round to 3 decimals", () => {
  const v = countVariance(1.005, 1.115, 100);
  assert.equal(v.variance_qty, 0.11);
  assert.equal(v.variance_value_paisa, 11);
});

// ---------------------------------------------------------------------------
// foldWarehouseReport — every breakdown bucket lands in exactly one
// named line, the adjustments buckets net out signed, and the fold's
// net always equals the summary's own in − out (the Train 31 tie).
// ---------------------------------------------------------------------------

const B = (side: "in" | "out", label: string, value_paisa: number): InOutBreakdownEntry => ({
  side,
  label,
  value_paisa,
});

test("foldWarehouseReport: full breakdown folds with the identity intact", () => {
  const breakdown = [
    B("in", "Purchases", 1_000_00),
    B("in", "Returns", 50_00),
    B("in", "Transfers in", 20_00),
    B("in", "Production output", 10_00),
    B("in", "Adjustments & counts", 30_00),
    B("out", "Sales", 600_00),
    B("out", "Wastage", 40_00),
    B("out", "Transfers out", 15_00),
    B("out", "Production use", 25_00),
    B("out", "Adjustments & counts", 5_00),
  ];
  const totals = {
    in_value_paisa: breakdown.filter((b) => b.side === "in").reduce((a, b) => a + b.value_paisa, 0),
    out_value_paisa: breakdown.filter((b) => b.side === "out").reduce((a, b) => a + b.value_paisa, 0),
  };
  const lines = foldWarehouseReport(breakdown, totals);
  assert.equal(lines.purchases_paisa, 1_000_00);
  assert.equal(lines.usage_paisa, 600_00);
  assert.equal(lines.wastage_paisa, 40_00);
  // Adjustments: +30,000 in, −5,000 out → signed net +25,000.
  assert.equal(lines.adjustments_net_paisa, 25_00);
  // The identity: named lines recombine to the summary net exactly.
  const recombined =
    lines.purchases_paisa + lines.returns_paisa + lines.transfers_in_paisa +
    lines.production_in_paisa + lines.other_in_paisa -
    (lines.usage_paisa + lines.wastage_paisa + lines.transfers_out_paisa +
      lines.production_out_paisa + lines.other_out_paisa) +
    lines.adjustments_net_paisa;
  assert.equal(recombined, lines.net_paisa);
  assert.equal(lines.net_paisa, totals.in_value_paisa - totals.out_value_paisa);
});

test("foldWarehouseReport: empty period folds to zeros", () => {
  const lines = foldWarehouseReport([], { in_value_paisa: 0, out_value_paisa: 0 });
  assert.equal(lines.purchases_paisa, 0);
  assert.equal(lines.adjustments_net_paisa, 0);
  assert.equal(lines.net_paisa, 0);
});

test("foldWarehouseReport: unnamed kinds keep their own Other lines", () => {
  const lines = foldWarehouseReport(
    [B("in", "Other", 700), B("out", "Other", 200)],
    { in_value_paisa: 700, out_value_paisa: 200 },
  );
  assert.equal(lines.other_in_paisa, 700);
  assert.equal(lines.other_out_paisa, 200);
  assert.equal(lines.returns_paisa, 0);
  assert.equal(lines.net_paisa, 500);
});

test("foldWarehouseReport: a negative adjustments net stays negative", () => {
  const lines = foldWarehouseReport(
    [B("in", "Adjustments & counts", 100), B("out", "Adjustments & counts", 900)],
    { in_value_paisa: 100, out_value_paisa: 900 },
  );
  assert.equal(lines.adjustments_net_paisa, -800);
});
