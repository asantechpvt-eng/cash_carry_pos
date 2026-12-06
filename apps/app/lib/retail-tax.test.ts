// Tests for lib/retail-tax.ts (Wave 3 i1/i3).
import { test } from "node:test";
import assert from "node:assert/strict";
import { allocateDiscountPaisa, computeRetailTax, summarizeTaxReport } from "./retail-tax.ts";

test("disabled or zero rate: no tax, payable is subtotal - discount", () => {
  const off = computeRetailTax({ lineTotalsPaisa: [10000], discountPaisa: 0, ratePercent: 18, inclusive: false, enabled: false });
  assert.deepEqual(off, { tax_paisa: 0, line_tax_paisa: [0], payable_paisa: 10000 });
  const zero = computeRetailTax({ lineTotalsPaisa: [10000], discountPaisa: 500, ratePercent: 0, inclusive: false, enabled: true });
  assert.deepEqual(zero, { tax_paisa: 0, line_tax_paisa: [0], payable_paisa: 9500 });
});

test("exclusive: tax is charged on top and added to the payable", () => {
  const r = computeRetailTax({ lineTotalsPaisa: [10000, 5000], discountPaisa: 0, ratePercent: 18, inclusive: false, enabled: true });
  assert.deepEqual(r.line_tax_paisa, [1800, 900]);
  assert.equal(r.tax_paisa, 2700);
  assert.equal(r.payable_paisa, 17700);
});

test("inclusive: tax is extracted from the line amounts, payable unchanged", () => {
  // Rs 118 incl. 18% GST → tax = 11800 * 18/118 = 1800 exactly.
  const r = computeRetailTax({ lineTotalsPaisa: [11800], discountPaisa: 0, ratePercent: 18, inclusive: true, enabled: true });
  assert.equal(r.tax_paisa, 1800);
  assert.equal(r.payable_paisa, 11800);
});

test("rounding: per-line tax rounds to the nearest paisa and sums to the header", () => {
  // 333 paisa at 18% exclusive = 59.94 → 60; inclusive = 50.81… → 51.
  const ex = computeRetailTax({ lineTotalsPaisa: [333, 333], discountPaisa: 0, ratePercent: 18, inclusive: false, enabled: true });
  assert.deepEqual(ex.line_tax_paisa, [60, 60]);
  assert.equal(ex.tax_paisa, 120);
  const inc = computeRetailTax({ lineTotalsPaisa: [333], discountPaisa: 0, ratePercent: 18, inclusive: true, enabled: true });
  assert.equal(inc.tax_paisa, 51);
});

test("discount is allocated pro-rata before tax, allocations sum exactly", () => {
  assert.deepEqual(allocateDiscountPaisa([10000, 5000], 1000), [667, 333]);
  assert.deepEqual(allocateDiscountPaisa([100, 100, 100], 100), [34, 33, 33]);
  assert.deepEqual(allocateDiscountPaisa([10000], 99999), [10000]); // capped at subtotal
  const r = computeRetailTax({ lineTotalsPaisa: [10000, 5000], discountPaisa: 1500, ratePercent: 10, inclusive: false, enabled: true });
  // Taxable: 9000 and 4500 → tax 900 + 450.
  assert.equal(r.tax_paisa, 1350);
  assert.equal(r.payable_paisa, 15000 - 1500 + 1350);
});

test("free (zero) lines carry no tax", () => {
  const r = computeRetailTax({ lineTotalsPaisa: [10000, 0], discountPaisa: 0, ratePercent: 18, inclusive: false, enabled: true });
  assert.deepEqual(r.line_tax_paisa, [1800, 0]);
});

test("tax report summary groups per authority + rate and totals", () => {
  const s = summarizeTaxReport([
    { tax_rate_percent: "18", tax_authority: "FBR", taxable_paisa: "10000", tax_paisa: "1800" },
    { tax_rate_percent: 18, tax_authority: "FBR", taxable_paisa: 5000, tax_paisa: 900 },
    { tax_rate_percent: 5, tax_authority: "PRA", taxable_paisa: 2000, tax_paisa: 100 },
  ]);
  assert.equal(s.groups.length, 2);
  assert.deepEqual(s.groups[0], { tax_rate_percent: 18, tax_authority: "FBR", taxable_paisa: 15000, tax_paisa: 2700, bills: 2 });
  assert.equal(s.total_taxable_paisa, 17000);
  assert.equal(s.total_tax_paisa, 2800);
});

// Candela C2 (170): per-product sales tax — a line rate replaces
// the tenant rate for that line only, 0 exempts it, and a fixed
// value replaces the percent computation for the line.
test("per-line rates: a product rate replaces the tenant rate on its line only", () => {
  const r = computeRetailTax({
    lineTotalsPaisa: [10000, 10000, 10000],
    discountPaisa: 0,
    ratePercent: 18,
    inclusive: false,
    enabled: true,
    lineRatesPercent: [5, null, 0],
  });
  assert.deepEqual(r.line_tax_paisa, [500, 1800, 0]);
  assert.equal(r.tax_paisa, 2300);
  assert.equal(r.payable_paisa, 30000 + 2300);
});

test("per-line fixed value: a fixed tax amount per line, free lines carry none", () => {
  const r = computeRetailTax({
    lineTotalsPaisa: [10000, 0],
    discountPaisa: 0,
    ratePercent: 18,
    inclusive: false,
    enabled: true,
    lineFixedTaxPaisa: [250, 250],
  });
  assert.deepEqual(r.line_tax_paisa, [250, 0]);
  assert.equal(r.tax_paisa, 250);
  assert.equal(r.payable_paisa, 10000 + 250);
});

test("per-line rates: tenant rate 0 still taxes a product with its own rate", () => {
  const r = computeRetailTax({
    lineTotalsPaisa: [10000],
    discountPaisa: 0,
    ratePercent: 0,
    inclusive: false,
    enabled: true,
    lineRatesPercent: [5],
  });
  assert.equal(r.tax_paisa, 500);
  assert.equal(r.payable_paisa, 10500);
});
