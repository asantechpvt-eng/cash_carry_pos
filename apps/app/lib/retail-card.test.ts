// Unit tests for the retail imageless card helpers
// (lib/retail-card.ts): category accent colours, stock labels and
// the hero-price candidate pick.
// Run: node --test lib/retail-card.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  RETAIL_CATEGORY_DEFAULT_COLOR,
  cheapestPriceCandidate,
  retailCategoryColor,
  retailStockCountText,
  retailStockLabel,
  retailStockState,
  retailUnitLabel,
} from "./retail-card.ts";

test("category colour: fixed map covers the standard retail categories", () => {
  assert.equal(retailCategoryColor("Grocery"), "#16a34a");
  assert.equal(retailCategoryColor("Beverages"), "#0284c7");
  assert.equal(retailCategoryColor("Dairy & Bakery"), "#d97706");
  assert.equal(retailCategoryColor("Household"), "#7c3aed");
  assert.equal(retailCategoryColor("Personal Care"), "#db2777");
});

test("category colour: lookup is case- and whitespace-insensitive", () => {
  assert.equal(retailCategoryColor("grocery"), "#16a34a");
  assert.equal(retailCategoryColor("  GROCERY "), "#16a34a");
  assert.equal(retailCategoryColor("dairy & bakery"), "#d97706");
});

test("category colour: unmapped categories are deterministic and never neutral", () => {
  const a = retailCategoryColor("Pet Supplies");
  const b = retailCategoryColor("Pet Supplies");
  assert.equal(a, b);
  assert.notEqual(a, RETAIL_CATEGORY_DEFAULT_COLOR);
  assert.match(a, /^#[0-9a-f]{6}$/);
});

test("category colour: no category gets the neutral default", () => {
  assert.equal(retailCategoryColor(null), RETAIL_CATEGORY_DEFAULT_COLOR);
  assert.equal(retailCategoryColor(undefined), RETAIL_CATEGORY_DEFAULT_COLOR);
  assert.equal(retailCategoryColor(""), RETAIL_CATEGORY_DEFAULT_COLOR);
  assert.equal(retailCategoryColor("   "), RETAIL_CATEGORY_DEFAULT_COLOR);
});

test("stock state + label: thresholds follow stockBadge (<=0 out, <=5 low)", () => {
  assert.equal(retailStockState(50), "in");
  assert.equal(retailStockLabel(50), "In Stock · 50");
  assert.equal(retailStockState(6), "in");
  assert.equal(retailStockState(5), "low");
  assert.equal(retailStockLabel(3), "Low · 3");
  assert.equal(retailStockState(0), "out");
  assert.equal(retailStockState(-2), "out");
  assert.equal(retailStockLabel(0), "Out of Stock");
});

test("stock label: fractional (weighted) quantities keep their decimals", () => {
  assert.equal(retailStockLabel(2.5), "Low · 2.5");
  assert.equal(retailStockLabel(12.25), "In Stock · 12.25");
});

test("stock count text: bare quantity for the list row's 'N left'", () => {
  assert.equal(retailStockCountText(20), "20");
  assert.equal(retailStockCountText(0), "0");
  assert.equal(retailStockCountText(2.5), "2.5");
  assert.equal(retailStockCountText(12.25), "12.25");
});

test("hero price: the cheapest candidate wins and carries its unit label", () => {
  const hero = cheapestPriceCandidate([
    { label: "Piece", pricePaisa: 16000 },
    { label: "Pack of 6", pricePaisa: 93000 },
    { label: "Carton", pricePaisa: 180000 },
  ]);
  assert.deepEqual(hero, { label: "Piece", pricePaisa: 16000 });
});

test("hero price: a cheaper pack becomes the hero with the pack label", () => {
  const hero = cheapestPriceCandidate([
    { label: "Piece", pricePaisa: 50000 },
    { label: "Pack of 3", pricePaisa: 27500 },
  ]);
  assert.deepEqual(hero, { label: "Pack of 3", pricePaisa: 27500 });
});

test("hero price: ties keep the base unit; empty list is null", () => {
  const hero = cheapestPriceCandidate([
    { label: "Piece", pricePaisa: 10000 },
    { label: "Pack", pricePaisa: 10000 },
  ]);
  assert.equal(hero?.label, "Piece");
  assert.equal(cheapestPriceCandidate([]), null);
});

test("unit label: trims and capitalises the first letter only", () => {
  assert.equal(retailUnitLabel("piece"), "Piece");
  assert.equal(retailUnitLabel("  kg "), "Kg");
  assert.equal(retailUnitLabel("Pack of 6"), "Pack of 6");
  assert.equal(retailUnitLabel(""), "");
});
