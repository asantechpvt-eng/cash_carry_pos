// Unit tests for the per-customer price overrides popup logic
// (lib/retail-customer-price-overrides-ui.ts): display rows resolve
// names, units and catalog prices; add/edit/delete only touch the
// local working list; the Save body round-trips through the API's
// own parser. Run: node --test lib/retail-customer-price-overrides-ui.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildOverrideDisplayRows,
  catalogPriceFor,
  overridesPutBody,
  removeOverrideRow,
  searchOverrideProducts,
  unitOptionsFor,
  upsertOverrideRow,
  type OverrideProduct,
} from "./retail-customer-price-overrides-ui.ts";
import { parseCustomerPricesBody } from "./retail-customer-prices.ts";

const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";
const U1 = "33333333-3333-4333-8333-333333333333";
const U2 = "44444444-4444-4444-8444-444444444444";

const PRODUCTS: OverrideProduct[] = [
  {
    id: P1,
    name: "Basmati Rice 5kg",
    sku: "RICE-5",
    barcode: "8961000000011",
    base_unit: "bag",
    retail_price_paisa: 50000,
    units: [{ id: U1, unit_name: "Pack of 10", retail_price_paisa: 480000 }],
  },
  {
    id: P2,
    name: "Sugar 1kg",
    sku: "SUG-1",
    base_unit: "kg",
    retail_price_paisa: 18000,
    units: [
      { id: U2, unit_name: "50kg sack", retail_price_paisa: null },
    ],
  },
];

test("overrides UI: display rows resolve names, units and catalog prices, sorted by product", () => {
  const rows = buildOverrideDisplayRows(
    [
      { productId: P2, unitId: null, pricePaisa: 17000 },
      { productId: P1, unitId: U1, pricePaisa: 470000 },
      { productId: P1, unitId: null, pricePaisa: 0 },
    ],
    PRODUCTS,
  );
  assert.equal(rows.length, 3);
  // Sorted by product name: Basmati first.
  assert.equal(rows[0].productName, "Basmati Rice 5kg");
  assert.equal(rows[0].unitName, "Base unit");
  assert.equal(rows[0].catalogPricePaisa, 50000);
  assert.equal(rows[0].overridePricePaisa, 0);
  assert.equal(rows[1].unitName, "Pack of 10");
  assert.equal(rows[1].catalogPricePaisa, 480000);
  assert.equal(rows[2].productName, "Sugar 1kg");
  assert.equal(rows[2].catalogPricePaisa, 18000);
});

test("overrides UI: a removed product stays visible (deletable) with no catalog price", () => {
  const rows = buildOverrideDisplayRows(
    [{ productId: "99999999-9999-4999-8999-999999999999", unitId: null, pricePaisa: 100 }],
    PRODUCTS,
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].productName, "(removed product)");
  assert.equal(rows[0].catalogPricePaisa, null);
  assert.equal(rows[0].overridePricePaisa, 100);
});

test("overrides UI: catalog price falls back to the base price when a unit has none", () => {
  assert.equal(catalogPriceFor(PRODUCTS[1], U2), 18000);
  assert.equal(catalogPriceFor(PRODUCTS[0], U1), 480000);
  assert.equal(catalogPriceFor(PRODUCTS[0], null), 50000);
  assert.deepEqual(unitOptionsFor(PRODUCTS[0]), [
    { id: null, label: "Base unit (bag)" },
    { id: U1, label: "Pack of 10" },
  ]);
});

test("overrides UI: upsert replaces the same product+unit and appends a new one, sorted", () => {
  const rows = buildOverrideDisplayRows(
    [{ productId: P1, unitId: null, pricePaisa: 45000 }],
    PRODUCTS,
  );
  const edited = upsertOverrideRow(rows, PRODUCTS[0], null, 40000);
  assert.equal(edited.length, 1);
  assert.equal(edited[0].overridePricePaisa, 40000);
  // The original list is untouched (immutable working copy).
  assert.equal(rows[0].overridePricePaisa, 45000);
  const added = upsertOverrideRow(edited, PRODUCTS[1], null, 17000);
  assert.equal(added.length, 2);
  assert.equal(added[0].productName, "Basmati Rice 5kg");
  assert.equal(added[1].productName, "Sugar 1kg");
});

test("overrides UI: one-tap delete drops only that row", () => {
  const rows = buildOverrideDisplayRows(
    [
      { productId: P1, unitId: null, pricePaisa: 40000 },
      { productId: P2, unitId: null, pricePaisa: 17000 },
    ],
    PRODUCTS,
  );
  const kept = removeOverrideRow(rows, rows[0].key);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].productId, P2);
  assert.equal(removeOverrideRow(rows, "no-such-key").length, 2);
});

test("overrides UI: the Save body is exactly what the API parser accepts", () => {
  const rows = buildOverrideDisplayRows(
    [
      { productId: P1, unitId: null, pricePaisa: 0 },
      { productId: P1, unitId: U1, pricePaisa: 470000 },
    ],
    PRODUCTS,
  );
  const body = overridesPutBody(rows);
  assert.deepEqual(body, {
    overrides: [
      { productId: P1, unitId: null, pricePaisa: 0 },
      { productId: P1, unitId: U1, pricePaisa: 470000 },
    ],
  });
  const parsed = parseCustomerPricesBody(body);
  assert.ok(!("error" in parsed));
  // An empty working list clears: the body is a valid empty replace.
  assert.deepEqual(overridesPutBody([]), { overrides: [] });
  assert.deepEqual(parseCustomerPricesBody({ overrides: [] }), { overrides: [] });
});

test("overrides UI: product search matches name, SKU and barcode, case-insensitive", () => {
  assert.equal(searchOverrideProducts(PRODUCTS, "").length, 2);
  assert.deepEqual(
    searchOverrideProducts(PRODUCTS, "basmati").map((p) => p.id),
    [P1],
  );
  assert.deepEqual(
    searchOverrideProducts(PRODUCTS, "SUG-1").map((p) => p.id),
    [P2],
  );
  assert.deepEqual(
    searchOverrideProducts(PRODUCTS, "8961000000011").map((p) => p.id),
    [P1],
  );
  assert.deepEqual(searchOverrideProducts(PRODUCTS, "no such product"), []);
});
