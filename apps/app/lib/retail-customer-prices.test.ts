// Unit tests for per-customer price overrides
// (lib/retail-customer-prices.ts): an override replaces the catalog
// price as the line's fallback (including 0 — free for this
// customer); absence means the catalog price stands. The replace
// body validates shape, ids and duplicates.
// Run: node --test lib/retail-customer-prices.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildCustomerPriceMap,
  lookupCustomerPrice,
  parseCustomerPricesBody,
  resolveCustomerPricePaisa,
} from "./retail-customer-prices.ts";

const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";
const U1 = "33333333-3333-4333-8333-333333333333";

test("customer prices: the override wins, including 0; absence falls back to the catalog", () => {
  assert.equal(resolveCustomerPricePaisa({ fallbackPaisa: 50000, overridePaisa: 40000 }), 40000);
  assert.equal(resolveCustomerPricePaisa({ fallbackPaisa: 50000, overridePaisa: 0 }), 0);
  assert.equal(resolveCustomerPricePaisa({ fallbackPaisa: 50000, overridePaisa: null }), 50000);
});

test("customer prices: the map keys product + unit, base unit is separate from a pack unit", () => {
  const map = buildCustomerPriceMap([
    { customer_id: "c", product_id: P1, unit_id: null, price_paisa: 40000 },
    { customer_id: "c", product_id: P1, unit_id: U1, price_paisa: 380000 },
  ]);
  assert.equal(lookupCustomerPrice(map, P1, null), 40000);
  assert.equal(lookupCustomerPrice(map, P1, U1), 380000);
  assert.equal(lookupCustomerPrice(map, P2, null), null);
  assert.equal(lookupCustomerPrice(null, P1, null), null);
});

test("customer prices: an empty overrides array clears, rupees and paisa spellings both parse", () => {
  assert.deepEqual(parseCustomerPricesBody({ overrides: [] }), { overrides: [] });
  const parsed = parseCustomerPricesBody({
    overrides: [
      { productId: P1, price: 400 },
      { productId: P1, unitId: U1, pricePaisa: 380000 },
    ],
  });
  assert.ok(!("error" in parsed));
  if (!("error" in parsed)) {
    assert.equal(parsed.overrides[0].price_paisa, 40000);
    assert.equal(parsed.overrides[1].unit_id, U1);
  }
});

test("customer prices: duplicates, bad ids and both price spellings are rejected", () => {
  assert.ok(
    "error" in
      parseCustomerPricesBody({
        overrides: [
          { productId: P1, pricePaisa: 1 },
          { productId: P1, pricePaisa: 2 },
        ],
      }),
  );
  assert.ok("error" in parseCustomerPricesBody({ overrides: [{ productId: "nope", pricePaisa: 1 }] }));
  assert.ok(
    "error" in
      parseCustomerPricesBody({
        overrides: [{ productId: P1, price: 1, pricePaisa: 100 }],
      }),
  );
  assert.ok("error" in parseCustomerPricesBody({ overrides: [{ productId: P1 }] }));
  assert.ok("error" in parseCustomerPricesBody({}));
});
