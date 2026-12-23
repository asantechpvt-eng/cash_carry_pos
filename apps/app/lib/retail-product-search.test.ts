import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isNumericProductQuery,
  matchesRetailProductSearch,
  retailProductSearchPatterns,
} from "./retail-product-search.ts";

const PRODUCTS = [
  { name: "Exact Code Item", sku: "112", barcode: "112" },
  { name: "Prefix Code Item", sku: "112278", barcode: "112278" },
  { name: "Middle Code Item", sku: "111278", barcode: "073911205017" },
  { name: "Name Number 112 Item", sku: "ABC-1", barcode: "999" },
  {
    name: "Nested Item",
    sku: "NEST-1",
    barcode: "555",
    altBarcodes: ["112999"],
    units: [{ unit_name: "Carton", barcode: "99112" }],
  },
  { name: "Tapal Tea 900g", sku: "TEA-900", barcode: "8964000010110" },
];

test("112: exact and prefix codes only, never middle-of-barcode", () => {
  assert.deepEqual(
    PRODUCTS.filter((p) => matchesRetailProductSearch(p, "112")).map(
      (p) => p.name,
    ),
    ["Exact Code Item", "Prefix Code Item", "Nested Item"],
  );
});

test("numeric query does not fall back to a number in the name", () => {
  assert.equal(matchesRetailProductSearch(PRODUCTS[3], "112"), false);
  assert.equal(isNumericProductQuery("112"), true);
  assert.equal(isNumericProductQuery("tea112"), false);
});

test("name search is preserved for text queries", () => {
  assert.equal(matchesRetailProductSearch(PRODUCTS[5], "tapal"), true);
  assert.equal(matchesRetailProductSearch(PRODUCTS[5], "tea 900"), true);
  assert.equal(matchesRetailProductSearch(PRODUCTS[4], "carton"), true);
});

test("text code search is prefix-only too", () => {
  assert.equal(matchesRetailProductSearch(PRODUCTS[5], "tea-9"), true);
  assert.equal(matchesRetailProductSearch(PRODUCTS[5], "ea-900"), false);
});

test("SQL patterns: numeric has no contains arm and escapes LIKE chars", () => {
  assert.deepEqual(retailProductSearchPatterns("112"), {
    numeric: true,
    contains: null,
    codePrefix: "112%",
  });
  assert.deepEqual(retailProductSearchPatterns(" tea_900% "), {
    numeric: false,
    contains: "%tea\\_900\\%%",
    codePrefix: "tea\\_900\\%%",
  });
});
