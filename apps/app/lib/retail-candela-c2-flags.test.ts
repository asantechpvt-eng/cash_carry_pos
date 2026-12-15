// Candela C2 — flag + tax rules (lib/retail-candela-c2-flags.ts).
import test from "node:test";
import assert from "node:assert/strict";
import {
  belowCostViolations,
  PRICE_BELOW_COST_ERROR,
  typedPriceBelowCost,
  clampBillDiscountPaisa,
  discountableGrossPaisa,
  effectiveLineDiscountPercent,
  floatingPriceMissing,
  resolveProductSalesTax,
  weightedAverageCostPaisa,
} from "./retail-candela-c2-flags.ts";

test("sales tax: inherit keeps the tenant rate (null = tenant applies)", () => {
  assert.deepEqual(resolveProductSalesTax({ sales_tax_mode: "inherit" }), {
    mode: "inherit",
    ratePercent: null,
    fixedPaisaPerLine: null,
  });
  assert.deepEqual(resolveProductSalesTax({}), {
    mode: "inherit",
    ratePercent: null,
    fixedPaisaPerLine: null,
  });
  assert.deepEqual(resolveProductSalesTax(null), {
    mode: "inherit",
    ratePercent: null,
    fixedPaisaPerLine: null,
  });
});

test("sales tax: percent uses the product rate; exempt is 0; value is a fixed per-line amount", () => {
  assert.deepEqual(
    resolveProductSalesTax({ sales_tax_mode: "percent", sales_tax_percent: 5 }),
    { mode: "percent", ratePercent: 5, fixedPaisaPerLine: null },
  );
  assert.deepEqual(resolveProductSalesTax({ sales_tax_mode: "exempt" }), {
    mode: "exempt",
    ratePercent: 0,
    fixedPaisaPerLine: null,
  });
  assert.deepEqual(
    resolveProductSalesTax({ sales_tax_mode: "value", sales_tax_value_paisa: 250 }),
    { mode: "value", ratePercent: null, fixedPaisaPerLine: 250 },
  );
});

test("sales tax: percent with no rate falls back to the tenant rate, never to tax-free", () => {
  assert.deepEqual(
    resolveProductSalesTax({ sales_tax_mode: "percent", sales_tax_percent: null }),
    { mode: "percent", ratePercent: null, fixedPaisaPerLine: null },
  );
  assert.deepEqual(
    resolveProductSalesTax({ sales_tax_mode: "value", sales_tax_value_paisa: null }),
    { mode: "value", ratePercent: null, fixedPaisaPerLine: 0 },
  );
});

test("average cost: qty-weighted over batches with stock; null with no stock", () => {
  assert.equal(
    weightedAverageCostPaisa([
      { qty_on_hand: "10", cost_paisa: 10000 },
      { qty_on_hand: "30", cost_paisa: 12000 },
    ]),
    11500,
  );
  assert.equal(
    weightedAverageCostPaisa([{ qty_on_hand: "0", cost_paisa: 10000 }]),
    null,
  );
  assert.equal(weightedAverageCostPaisa([]), null);
  assert.equal(weightedAverageCostPaisa(null), null);
  // A zero-qty batch never drags the average.
  assert.equal(
    weightedAverageCostPaisa([
      { qty_on_hand: 0, cost_paisa: 1 },
      { qty_on_hand: 2, cost_paisa: 5000 },
    ]),
    5000,
  );
});

test("not for discount: line discount forced to 0; bill discount base excludes the line", () => {
  assert.equal(effectiveLineDiscountPercent(true, 20), 0);
  assert.equal(effectiveLineDiscountPercent(false, 20), 20);
  assert.equal(
    discountableGrossPaisa([
      { grossPaisa: 10000, notForDiscount: false },
      { grossPaisa: 5000, notForDiscount: true },
    ]),
    10000,
  );
  assert.equal(
    discountableGrossPaisa([{ grossPaisa: 7000, notForDiscount: false }]),
    7000,
  );
  assert.equal(clampBillDiscountPaisa(8000, 5000), 5000);
  assert.equal(clampBillDiscountPaisa(3000, 5000), 3000);
  assert.equal(clampBillDiscountPaisa(-5, 5000), 0);
});

test("below cost: per-base-unit comparison honours the pack factor; free lines are not violations", () => {
  const violations = belowCostViolations([
    // Rs 90 a piece against Rs 100 cost — below cost.
    { name: "Tea", unitPricePaisa: 9000, factorToBase: 1, costPaisa: 10000, allowBelowCostSale: false },
    // Rs 1100 a carton of 12 against Rs 100 cost — Rs 91.67 a piece, below cost too.
    { name: "Soap carton", unitPricePaisa: 110000, factorToBase: 12, costPaisa: 10000, allowBelowCostSale: false },
    // Rs 1200 a carton of 12 — Rs 100 a piece, exactly at cost: allowed.
    { name: "Oil carton", unitPricePaisa: 120000, factorToBase: 12, costPaisa: 10000, allowBelowCostSale: false },
    // Below cost but the flag allows it.
    { name: "Sugar", unitPricePaisa: 1000, factorToBase: 1, costPaisa: 10000, allowBelowCostSale: true },
    // Free scheme line (price 0) is not a below-cost sale.
    { name: "Free biscuits", unitPricePaisa: 0, factorToBase: 1, costPaisa: 10000, allowBelowCostSale: false },
  ]);
  assert.deepEqual(violations, ["Tea", "Soap carton"]);
});

test("floating price: only lines with no entered price block the sale", () => {
  assert.deepEqual(
    floatingPriceMissing([
      { name: "Loose rice", floatingPrice: true, priceOverridePaisa: null },
      { name: "Loose dal", floatingPrice: true, priceOverridePaisa: 12000 },
      { name: "Sugar", floatingPrice: false, priceOverridePaisa: null },
    ]),
    ["Loose rice"],
  );
  assert.deepEqual(floatingPriceMissing([]), []);
});

test("typed price below cost blocked, cost-equal allowed (owner Dec 15)", () => {
  // Cost Rs 100 base unit.
  assert.equal(typedPriceBelowCost({ pricePaisa: 10000, factorToBase: 1, costPaisa: 10000 }), false);
  assert.equal(typedPriceBelowCost({ pricePaisa: 9999, factorToBase: 1, costPaisa: 10000 }), true);
  assert.equal(typedPriceBelowCost({ pricePaisa: 10001, factorToBase: 1, costPaisa: 10000 }), false);
  // Nested child 500G of 1KG: cost for the child is Rs 50.
  assert.equal(typedPriceBelowCost({ pricePaisa: 5000, factorToBase: 0.5, costPaisa: 10000 }), false);
  assert.equal(typedPriceBelowCost({ pricePaisa: 4999, factorToBase: 0.5, costPaisa: 10000 }), true);
  // Carton of 12: cost Rs 1,200.
  assert.equal(typedPriceBelowCost({ pricePaisa: 120000, factorToBase: 12, costPaisa: 10000 }), false);
  assert.equal(typedPriceBelowCost({ pricePaisa: 119999, factorToBase: 12, costPaisa: 10000 }), true);
  // No cost known / zero price never blocks here.
  assert.equal(typedPriceBelowCost({ pricePaisa: 1, factorToBase: 1, costPaisa: 0 }), false);
  assert.equal(PRICE_BELOW_COST_ERROR, "Price cannot be less than the item cost.");
});
