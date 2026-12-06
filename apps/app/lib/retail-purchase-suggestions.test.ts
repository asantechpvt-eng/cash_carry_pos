// Purchase suggestions (167, Phase 1) — pure buy-list rules.
// Run: npm test (apps/app/package.json).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildPurchaseSuggestions,
  groupSuggestionsBySupplier,
  poPayloadFromGroup,
  type SuggestionFact,
} from "./retail-purchase-suggestions.ts";

function fact(over: Partial<SuggestionFact> & { product_id: string }): SuggestionFact {
  return {
    sku: over.product_id,
    name: over.product_id,
    base_unit: "piece",
    stock_qty: 0,
    stock_value_paisa: 0,
    last_sale_date: null,
    units_sold_30d: 0,
    lowStockAlert: null,
    shelfLifeDays: null,
    lastSupplierId: null,
    lastSupplierName: null,
    lastCostPaisa: null,
    ...over,
  };
}

test("velocity suggestion: fast seller with low stock is suggested first", () => {
  const list = buildPurchaseSuggestions(
    [
      fact({ product_id: "a", stock_qty: 2, units_sold_30d: 60, lastCostPaisa: 10000, lastSupplierId: "s1", lastSupplierName: "Ali Traders" }),
      fact({ product_id: "b", stock_qty: 100, units_sold_30d: 60, lastCostPaisa: 5000 }),
    ],
    7,
    true,
  );
  // a: 2/day × 7 days − 2 on hand = 12 to buy. b has plenty: not listed.
  assert.equal(list.length, 1);
  assert.equal(list[0].product_id, "a");
  assert.equal(list[0].suggested_reorder_qty, 12);
  assert.equal(list[0].estimatedCostPaisa, 120000);
  assert.match(list[0].reason, /days of stock left/);
});

test("reorder-point suggestion: no recent sales but stock at the alert level", () => {
  const list = buildPurchaseSuggestions(
    [fact({ product_id: "c", stock_qty: 3, units_sold_30d: 0, lowStockAlert: 5, lastCostPaisa: 2000 })],
    7,
    true,
  );
  assert.equal(list.length, 1);
  assert.equal(list[0].suggested_reorder_qty, 2);
  assert.match(list[0].reason, /reorder point/);
});

test("reorder off → empty list; stock above the point → not suggested", () => {
  assert.deepEqual(
    buildPurchaseSuggestions(
      [fact({ product_id: "a", stock_qty: 1, units_sold_30d: 30 })],
      7,
      false,
    ),
    [],
  );
  assert.deepEqual(
    buildPurchaseSuggestions(
      [fact({ product_id: "c", stock_qty: 8, units_sold_30d: 0, lowStockAlert: 5 })],
      7,
      true,
    ),
    [],
  );
});

test("grouping by supplier + PO payload carries the last cost", () => {
  const list = buildPurchaseSuggestions(
    [
      fact({ product_id: "a", stock_qty: 1, units_sold_30d: 30, lastCostPaisa: 10000, lastSupplierId: "s1", lastSupplierName: "Ali Traders" }),
      fact({ product_id: "b", stock_qty: 0, units_sold_30d: 30, lastCostPaisa: 5000, lastSupplierId: "s1", lastSupplierName: "Ali Traders" }),
      fact({ product_id: "c", stock_qty: 0, units_sold_30d: 30, lastCostPaisa: 7000, lastSupplierId: "s2", lastSupplierName: "Bilal Bros" }),
    ],
    7,
    true,
  );
  const groups = groupSuggestionsBySupplier(list);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].supplierName, "Ali Traders");
  assert.equal(groups[0].suggestions.length, 2);
  const payload = poPayloadFromGroup(groups[0]);
  assert.equal(payload.supplierId, "s1");
  assert.equal(payload.items.length, 2);
  // b is more urgent (0 days left) so it sorts first — check by id.
  const byId = new Map(payload.items.map((i) => [i.productId, i.costPaisa]));
  assert.equal(byId.get("a"), 10000);
  assert.equal(byId.get("b"), 5000);
});
