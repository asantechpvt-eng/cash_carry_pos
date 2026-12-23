import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isNumericProductQuery,
  filterRetailProductSearch,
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

test("112: exact code alone, prefix items hidden (owner 100000)", () => {
  assert.deepEqual(
    filterRetailProductSearch(PRODUCTS, "112").map((p) => p.name),
    ["Exact Code Item"],
  );
  // No exact code yet (partial typing): prefix suggestions remain,
  // middle-of-barcode never appears.
  assert.deepEqual(
    filterRetailProductSearch(PRODUCTS, "1122").map((p) => p.name),
    ["Prefix Code Item"],
  );
  assert.deepEqual(
    filterRetailProductSearch(
      [
        { name: "Exact", sku: "100000", barcode: "100000" },
        { name: "Prefix A", sku: "100000123", barcode: "100000123" },
        { name: "Prefix B", sku: "100000999", barcode: "100000999" },
      ],
      "100000",
    ).map((p) => p.name),
    ["Exact"],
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
    codeExact: "112",
  });
  assert.deepEqual(retailProductSearchPatterns(" tea_900% "), {
    numeric: false,
    contains: "%tea\\_900\\%%",
    codePrefix: "tea\\_900\\%%",
    codeExact: "tea_900%",
  });
});
