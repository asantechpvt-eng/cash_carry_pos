// Retail Product List popup (Dec 1, Candela completion T3) —
// node --test. The popup's search + category filtering and the
// pack-unit choice are pure lib functions; the browser drive
// proves the rendered popup.
import test from "node:test";
import assert from "node:assert/strict";
import {
  filterProductList,
  largestPackUnit,
  productListCategories,
  type ProductListProductLike,
} from "./retail-product-list.ts";

const SUGAR: ProductListProductLike = {
  id: "p-sugar",
  name: "Cheeni (Sugar)",
  sku: "TEST-001",
  barcode: "10001",
  altBarcodes: ["10002"],
  category: "Groceries",
  brand: "Test Brand",
  base_unit: "kg",
  stock_qty: 120,
  units: [
    { id: "u1", unit_name: "5kg Bag", factor_to_base: 5 },
    { id: "u2", unit_name: "50kg Bori", factor_to_base: 50 },
  ],
};
const TEA: ProductListProductLike = {
  id: "p-tea",
  name: "Chai Patti",
  sku: "TEST-002",
  barcode: "10003",
  altBarcodes: [],
  category: "Groceries",
  brand: "Tapal",
  base_unit: "piece",
  stock_qty: 0,
  units: [],
};
const SOAP: ProductListProductLike = {
  id: "p-soap",
  name: "Sabun (Soap)",
  sku: "TEST-003",
  barcode: "10004",
  altBarcodes: [],
  category: "Household",
  brand: null,
  base_unit: "piece",
  stock_qty: 48,
  units: [{ id: "u3", unit_name: "Dozen", factor_to_base: 12 }],
};
const ALL = [SUGAR, TEA, SOAP];
// (Dec 2, owner: "product add kr raha hu product list m ni
// aaraha") A product saved with NO category (blank in the form →
// NULL in the DB) is valid and must list + search exactly like a
// categorized one.
const POINTER: ProductListProductLike = {
  id: "p-pointer",
  name: "POINTER",
  sku: "154",
  barcode: "693879390680",
  altBarcodes: [],
  category: null,
  brand: null,
  base_unit: "piece",
  stock_qty: 0,
  units: [],
};
const WITH_NOCAT = [...ALL, POINTER];

test("product list: empty search shows everything (catalog order kept)", () => {
  assert.deepEqual(filterProductList(ALL, "", null), ALL);
  assert.deepEqual(filterProductList(ALL, "   ", null), ALL);
});

test("product list: search matches name, sku, barcode, alt barcode, brand, category", () => {
  assert.deepEqual(filterProductList(ALL, "cheeni", null), [SUGAR]);
  assert.deepEqual(filterProductList(ALL, "TEST-002", null), [TEA]);
  assert.deepEqual(filterProductList(ALL, "10004", null), [SOAP]);
  assert.deepEqual(filterProductList(ALL, "10002", null), [SUGAR], "alt barcode matches");
  assert.deepEqual(filterProductList(ALL, "tapal", null), [TEA], "brand matches");
  assert.deepEqual(
    filterProductList(ALL, "household", null),
    [SOAP],
    "category name matches",
  );
  assert.deepEqual(filterProductList(ALL, "xyz-not-there", null), []);
});

test("product list: category filter narrows; search applies inside it", () => {
  assert.deepEqual(filterProductList(ALL, "", "Groceries"), [SUGAR, TEA]);
  assert.deepEqual(filterProductList(ALL, "chai", "Groceries"), [TEA]);
  assert.deepEqual(filterProductList(ALL, "chai", "Household"), []);
  assert.deepEqual(filterProductList(ALL, "", null), ALL, "null category = all");
});

test("product list: categories are distinct, sorted, nulls dropped", () => {
  assert.deepEqual(productListCategories(ALL), ["Groceries", "Household"]);
  assert.deepEqual(productListCategories([]), []);
});

test("product list: a no-category product lists + searches like any other", () => {
  assert.deepEqual(
    filterProductList(WITH_NOCAT, "", null),
    WITH_NOCAT,
    "All (null category) includes the uncategorised product",
  );
  assert.deepEqual(
    filterProductList(WITH_NOCAT, "pointer", null),
    [POINTER],
    "name search finds it",
  );
  assert.deepEqual(
    filterProductList(WITH_NOCAT, "693879390680", null),
    [POINTER],
    "barcode search finds it",
  );
  assert.deepEqual(
    filterProductList(WITH_NOCAT, "", "Groceries"),
    [SUGAR, TEA],
    "a specific category filter still excludes it (correct)",
  );
  assert.deepEqual(
    productListCategories(WITH_NOCAT),
    ["Groceries", "Household"],
    "no phantom empty category option",
  );
});

test("product list: pack = largest pack unit above base; base-only = none", () => {
  assert.deepEqual(largestPackUnit(SUGAR), {
    id: "u2",
    unit_name: "50kg Bori",
    factor_to_base: 50,
  });
  assert.deepEqual(largestPackUnit(SOAP), {
    id: "u3",
    unit_name: "Dozen",
    factor_to_base: 12,
  });
  assert.equal(largestPackUnit(TEA), null, "no units at all");
  assert.equal(
    largestPackUnit({
      units: [{ id: "u4", unit_name: "Piece", factor_to_base: 1 }],
    }),
    null,
    "the base unit itself is not a pack",
  );
  assert.equal(largestPackUnit({}), null, "units may be absent");
});
