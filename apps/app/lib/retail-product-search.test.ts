import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isNumericProductQuery,
  filterRetailProductSearch,
  matchesRetailProductSearch,
  retailProductDisplayName,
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
  // Partial digit typing shows NOTHING: prefix suggestions are
  // banned outright (owner screenshot: 100000 par 100000xxx wale
  // 4 item aa rahe thay jabke 100000 kisi ka exact code nahi tha).
  assert.deepEqual(
    filterRetailProductSearch(PRODUCTS, "1122").map((p) => p.name),
    [],
  );
  assert.deepEqual(
    filterRetailProductSearch(
      [
        { name: "Prefix A", sku: "100000123", barcode: "10000055662" },
        { name: "Prefix B", sku: "100000999", barcode: "10000028315" },
      ],
      "100000",
    ).map((p) => p.name),
    [],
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
  // Middle-of-barcode never appears either.
  assert.equal(matchesRetailProductSearch(PRODUCTS[2], "112"), false);
  assert.equal(matchesRetailProductSearch(PRODUCTS[1], "112"), false);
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

test("name search is never exact: multi-word names match word-by-word (owner: sultan ghee)", () => {
  const items = [
    { name: "Sultan Banaspati Ghee 1kg", sku: "SG-1", barcode: "111" },
    { name: "Sultan Ghee 500g", sku: "SG-2", barcode: "222" },
    { name: "Ghee Sultan Special", sku: "SG-3", barcode: "333" },
    { name: "Sultan Soap Bar", sku: "SS-1", barcode: "444" },
    { name: "National Ghee 1kg", sku: "NG-1", barcode: "555" },
  ];
  // Words need not sit side by side, and order does not matter —
  // every Sultan ghee item is a suggestion, nothing else is.
  assert.deepEqual(
    filterRetailProductSearch(items, "sultan ghee").map((p) => p.name),
    ["Sultan Banaspati Ghee 1kg", "Sultan Ghee 500g", "Ghee Sultan Special"],
  );
  assert.deepEqual(
    filterRetailProductSearch(items, "ghee sultan").map((p) => p.name),
    ["Sultan Banaspati Ghee 1kg", "Sultan Ghee 500g", "Ghee Sultan Special"],
  );
  // A single name word stays a plain substring suggestion search.
  assert.deepEqual(
    filterRetailProductSearch(items, "sultan").map((p) => p.name),
    [
      "Sultan Banaspati Ghee 1kg",
      "Sultan Ghee 500g",
      "Ghee Sultan Special",
      "Sultan Soap Bar",
    ],
  );
  // Words split across brand + name still count as a name match.
  assert.equal(
    matchesRetailProductSearch(
      { name: "Banaspati Ghee 1kg", brand: "Sultan", sku: "SG-9", barcode: "999" },
      "sultan ghee",
    ),
    true,
  );
});

test("text code search is prefix-only too", () => {
  assert.equal(matchesRetailProductSearch(PRODUCTS[5], "tea-9"), true);
  assert.equal(matchesRetailProductSearch(PRODUCTS[5], "ea-900"), false);
});

test("SQL patterns: numeric has no contains arm and escapes LIKE chars", () => {
  assert.deepEqual(retailProductSearchPatterns("112"), {
    numeric: true,
    prefixedCode: false,
    contains: null,
    // No wildcard for numeric queries: ILIKE with this pattern is
    // an exact match, so SQL paths return exact-code rows only.
    codePrefix: "112",
    codeExact: "112",
    codeExactAlt: null,
    // A barcode query never carries name words — the exact-only
    // barcode rule cannot be loosened by the name-suggestion arm.
    nameWords: [],
  });
  assert.deepEqual(retailProductSearchPatterns(" tea_900% "), {
    numeric: false,
    prefixedCode: false,
    contains: "%tea\\_900\\%%",
    codePrefix: "tea\\_900\\%%",
    codeExact: "tea_900%",
    codeExactAlt: null,
    nameWords: [],
  });
  // Multi-word name query: one %word% pattern per word, escaped;
  // the digits-only exact arm stays off for text queries.
  assert.deepEqual(retailProductSearchPatterns("Sultan  Ghee"), {
    numeric: false,
    prefixedCode: false,
    contains: "%Sultan  Ghee%",
    codePrefix: "Sultan  Ghee%",
    codeExact: "Sultan  Ghee",
    codeExactAlt: null,
    nameWords: ["%sultan%", "%ghee%"],
  });
  assert.deepEqual(retailProductSearchPatterns("100000 ghee").nameWords, [
    "%100000%",
    "%ghee%",
  ]);
});

test("display name: '..' placeholder falls back to the code (owner Dec 23)", () => {
  assert.equal(retailProductDisplayName({ name: "..", sku: "101978", barcode: "101978" }), "101978");
  assert.equal(retailProductDisplayName({ name: "  ", sku: "108960", barcode: null }), "108960");
  assert.equal(retailProductDisplayName({ name: "—", sku: "", barcode: "896200123860" }), "896200123860");
  assert.equal(retailProductDisplayName({ name: "Tapal Tea 900g", sku: "TEA-900", barcode: "1" }), "Tapal Tea 900g");
  assert.equal(retailProductDisplayName({ name: "..", sku: "", barcode: "" }), "Unnamed product");
});
