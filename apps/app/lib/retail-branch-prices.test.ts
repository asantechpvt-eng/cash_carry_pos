// Unit tests for per-branch price overrides
// (lib/retail-branch-prices.ts): an override replaces the catalog
// price as the line's fallback (including 0 — free at this branch);
// absence means the catalog price stands. Each side (retail /
// wholesale) is independent: a branch may override one side only.
// The replace body validates shape, ids and duplicates.
// Run: node --test lib/retail-branch-prices.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildBranchPriceMap,
  lookupBranchPrice,
  parseBranchPricesBody,
  resolveBranchPricePaisa,
} from "./retail-branch-prices.ts";

const B1 = "11111111-1111-4111-8111-111111111111";
const B2 = "22222222-2222-4222-8222-222222222222";
const P1 = "33333333-3333-4333-8333-333333333333";
const U1 = "44444444-4444-4444-8444-444444444444";

test("branch prices: the override wins, including 0; absence falls back to the catalog", () => {
  assert.equal(resolveBranchPricePaisa({ fallbackPaisa: 50000, overridePaisa: 40000 }), 40000);
  assert.equal(resolveBranchPricePaisa({ fallbackPaisa: 50000, overridePaisa: 0 }), 0);
  assert.equal(resolveBranchPricePaisa({ fallbackPaisa: 50000, overridePaisa: null }), 50000);
});

test("branch prices: the map keys branch + product + unit; branches do not leak into each other; sides are independent", () => {
  const map = buildBranchPriceMap([
    { branch_id: B1, product_id: P1, unit_id: null, retail_price_paisa: 40000, wholesale_price_paisa: 38000 },
    { branch_id: B1, product_id: P1, unit_id: U1, retail_price_paisa: 380000, wholesale_price_paisa: null },
    { branch_id: B2, product_id: P1, unit_id: null, retail_price_paisa: 45000, wholesale_price_paisa: 43000 },
  ]);
  assert.deepEqual(lookupBranchPrice(map, B1, P1, null), { retail: 40000, wholesale: 38000 });
  assert.deepEqual(lookupBranchPrice(map, B1, P1, U1), { retail: 380000, wholesale: null });
  assert.deepEqual(lookupBranchPrice(map, B2, P1, null), { retail: 45000, wholesale: 43000 });
  assert.equal(lookupBranchPrice(map, B2, P1, U1), null);
  assert.equal(lookupBranchPrice(map, null, P1, null), null);
  assert.equal(lookupBranchPrice(null, B1, P1, null), null);
});

test("branch prices: the replace body requires a branch and validates rows", () => {
  const ok = parseBranchPricesBody({
    branchId: B1,
    overrides: [
      { productId: P1, retailPrice: 150 },
      { productId: P1, unitId: U1, retailPricePaisa: 175000, wholesalePrice: 1700 },
    ],
  });
  assert.ok(!("error" in ok));
  if (!("error" in ok)) {
    assert.equal(ok.branchId, B1);
    assert.equal(ok.overrides[0].retail_price_paisa, 15000);
    assert.equal(ok.overrides[0].wholesale_price_paisa, null);
    assert.equal(ok.overrides[1].unit_id, U1);
    assert.equal(ok.overrides[1].wholesale_price_paisa, 170000);
  }
  assert.equal(
    (parseBranchPricesBody({ overrides: [] }) as { error: string }).error,
    "branchId is required",
  );
  assert.equal(
    (parseBranchPricesBody({ branchId: B1, overrides: [{ productId: P1, retailPrice: 100 }, { productId: P1, retailPrice: 110 }] }) as { error: string }).error,
    "Override 2: duplicate override for the same product and unit",
  );
  assert.equal(
    (parseBranchPricesBody({ branchId: B1, overrides: [{ productId: P1, retailPrice: 100, retailPricePaisa: 10000 }] }) as { error: string }).error,
    "Override 1 (retail): provide either retailPrice or retailPricePaisa, not both",
  );
  assert.equal(
    (parseBranchPricesBody({ branchId: B1, overrides: [{ productId: P1 }] }) as { error: string }).error,
    "Override 1: set a retail price, a wholesale price, or both",
  );
});
