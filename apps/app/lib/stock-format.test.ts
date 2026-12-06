import { test } from "node:test";
import assert from "node:assert/strict";
import { formatStockQty, formatStockQtyText } from "./stock-format.ts";

/* The owner's rule (Oct 22, 2026): a kg-measured ingredient's stock
 * reads in kg first — "152000 g" was unreadable at a glance — with
 * the exact grams kept beside it. These cases pin the spec's own
 * examples plus the edges around them. */

test("weight at or over 1 kg: kg primary, exact grams secondary", () => {
  assert.deepEqual(formatStockQty(152000, "g"), {
    primary: "152 kg",
    secondary: "152,000 g",
  });
  assert.deepEqual(formatStockQty(75620, "g"), {
    primary: "75.62 kg",
    secondary: "75,620 g",
  });
  // The primary is display rounding (2 decimals); the secondary
  // never loses the stored figure.
  assert.deepEqual(formatStockQty(2977.51, "g"), {
    primary: "2.98 kg",
    secondary: "2,977.51 g",
  });
  assert.deepEqual(formatStockQty(1000, "g"), {
    primary: "1 kg",
    secondary: "1,000 g",
  });
  assert.deepEqual(formatStockQty(2500, "g"), {
    primary: "2.5 kg",
    secondary: "2,500 g",
  });
});

test("weight under 1 kg and zero: grams only, no secondary", () => {
  assert.deepEqual(formatStockQty(850, "g"), { primary: "850 g", secondary: null });
  assert.deepEqual(formatStockQty(999, "g"), { primary: "999 g", secondary: null });
  assert.deepEqual(formatStockQty(0, "g"), { primary: "0 g", secondary: null });
  assert.deepEqual(formatStockQty(0.5, "g"), { primary: "0.5 g", secondary: null });
});

test("volume mirrors weight with L / ml", () => {
  assert.deepEqual(formatStockQty(17000, "ml"), {
    primary: "17 L",
    secondary: "17,000 ml",
  });
  assert.deepEqual(formatStockQty(500, "ml"), { primary: "500 ml", secondary: null });
  assert.deepEqual(formatStockQty(0, "ml"), { primary: "0 ml", secondary: null });
  assert.deepEqual(formatStockQty(1234, "ml"), {
    primary: "1.23 L",
    secondary: "1,234 ml",
  });
});

test("pcs passes through untouched", () => {
  assert.deepEqual(formatStockQty(12, "pcs"), { primary: "12 pcs", secondary: null });
  assert.deepEqual(formatStockQty(0, "pcs"), { primary: "0 pcs", secondary: null });
  assert.deepEqual(formatStockQty(1500, "pcs"), {
    primary: "1,500 pcs",
    secondary: null,
  });
});

test("negative stock keeps its sign on both figures", () => {
  assert.deepEqual(formatStockQty(-1500, "g"), {
    primary: "-1.5 kg",
    secondary: "-1,500 g",
  });
  assert.deepEqual(formatStockQty(-250, "g"), { primary: "-250 g", secondary: null });
});

test("the one-line text form parenthesises the exact figure", () => {
  assert.equal(formatStockQtyText(152000, "g"), "152 kg (152,000 g)");
  assert.equal(formatStockQtyText(850, "g"), "850 g");
  assert.equal(formatStockQtyText(17000, "ml"), "17 L (17,000 ml)");
  assert.equal(formatStockQtyText(12, "pcs"), "12 pcs");
});
