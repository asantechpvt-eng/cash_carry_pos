// Unit tests for retail tier pricing (lib/retail-tiers.ts, 056).
// Run: node --test lib/retail-tiers.test.ts   (from apps/app)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseTiersBody,
  pickTier,
  resolveTierAwarePrice,
  tierPricePaisa,
  type PriceTier,
} from "./retail-tiers.ts";

const P = "11111111-1111-4111-8111-111111111111";
const U = "22222222-2222-4222-8222-222222222222";

function tier(partial: Partial<PriceTier>): PriceTier {
  return {
    product_id: P,
    unit_id: null,
    min_qty: 10,
    retail_price_paisa: 9000,
    wholesale_price_paisa: 8000,
    ...partial,
  };
}

test("pickTier returns the highest tier at or below qty", () => {
  const tiers = [tier({ min_qty: 10 }), tier({ min_qty: 50, retail_price_paisa: 8000 }), tier({ min_qty: 5, retail_price_paisa: 9500 })];
  assert.equal(pickTier(tiers, null, 4), null);
  assert.equal(pickTier(tiers, null, 5)?.retail_price_paisa, 9500);
  assert.equal(pickTier(tiers, null, 49)?.min_qty, 10);
  assert.equal(pickTier(tiers, null, 50)?.retail_price_paisa, 8000);
  assert.equal(pickTier(tiers, null, 500)?.min_qty, 50);
});

test("unit-specific tiers win over product tiers for that unit only", () => {
  const tiers = [tier({ min_qty: 10 }), tier({ unit_id: U, min_qty: 3, retail_price_paisa: 7000 })];
  assert.equal(pickTier(tiers, U, 3)?.retail_price_paisa, 7000);
  // The unit has its own tiers, so product tiers do not leak in at qty 10.
  assert.equal(pickTier(tiers, U, 10)?.retail_price_paisa, 7000);
  assert.equal(pickTier(tiers, null, 10)?.retail_price_paisa, 9000);
  // A different unit with no tiers uses product tiers.
  assert.equal(pickTier(tiers, "33333333-3333-4333-8333-333333333333", 10)?.retail_price_paisa, 9000);
});

test("tierPricePaisa: wholesale NULL falls back, retail always tier price", () => {
  const t = tier({ wholesale_price_paisa: null });
  assert.equal(tierPricePaisa(t, "retail", 5000), 9000);
  assert.equal(tierPricePaisa(t, "wholesale", 5000), 5000);
  assert.equal(tierPricePaisa(tier({}), "wholesale", 5000), 8000);
});

test("resolveTierAwarePrice applies tier only when enabled and reached", () => {
  const tiers = [tier({})];
  const base = { fallbackPaisa: 10000, fallbackWholesalePaisa: 8500, tiers, unitId: null, rateType: "retail" as const };
  assert.deepEqual(resolveTierAwarePrice({ ...base, qty: 9, enabled: true }), { unitPricePaisa: 10000, tier: null, isTierPrice: false });
  const hit = resolveTierAwarePrice({ ...base, qty: 10, enabled: true });
  assert.equal(hit.unitPricePaisa, 9000);
  assert.equal(hit.isTierPrice, true);
  assert.equal(resolveTierAwarePrice({ ...base, qty: 10, enabled: false }).unitPricePaisa, 10000);
  assert.equal(resolveTierAwarePrice({ ...base, qty: 10, enabled: true, tiers: [] }).unitPricePaisa, 10000);
});

test("parseTiersBody validates, sorts and rejects duplicates", () => {
  const ok = parseTiersBody({ tiers: [
    { minQty: 50, retailPricePaisa: 8000 },
    { minQty: 10, retailPrice: 90, wholesalePricePaisa: null },
  ] });
  assert.ok("tiers" in ok);
  if ("tiers" in ok) {
    assert.deepEqual(ok.tiers.map((t) => t.min_qty), [10, 50]);
    assert.equal(ok.tiers[0].retail_price_paisa, 9000);
    assert.equal(ok.tiers[0].wholesale_price_paisa, null);
  }
  assert.ok("error" in parseTiersBody({ tiers: [{ minQty: 0, retailPricePaisa: 1 }] }));
  assert.ok("error" in parseTiersBody({ tiers: [{ minQty: 10, retailPricePaisa: 1 }, { minQty: 10, retailPricePaisa: 2 }] }));
  assert.ok("error" in parseTiersBody({ tiers: [{ minQty: 10 }] }));
  assert.ok("error" in parseTiersBody({ tiers: "nope" }));
  assert.deepEqual(parseTiersBody({ tiers: [] }), { tiers: [] });
});
