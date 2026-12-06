// Unit tests for the in-cart menu aggregation (lib/in-cart.ts):
// the per-item quantity map behind every till menu's "×N"
// in-cart badge — quantities aggregate across an item's lines
// (variants included), deal lines and item-less lines never
// count, and distinct items that share a printed name badge
// separately because the key is the item id.
// Run: node --test lib/in-cart.test.ts   (from apps/app)
import { test } from "node:test";
import assert from "node:assert/strict";
import { cartQtyByItemId, type InCartLine } from "./in-cart.ts";

const line = (partial: Partial<InCartLine>): InCartLine => ({
  itemId: null,
  dealId: null,
  qty: 1,
  ...partial,
});

test("an empty cart maps to nothing", () => {
  assert.equal(cartQtyByItemId([]).size, 0);
});

test("a single line badges its own quantity", () => {
  const map = cartQtyByItemId([line({ itemId: "a", qty: 2 })]);
  assert.equal(map.get("a"), 2);
  assert.equal(map.size, 1);
});

test("variant lines of the same item aggregate: 1 + 2 reads ×3", () => {
  // The panel keeps the plain line and the variant line apart;
  // the menu badge is the item's total across both.
  const map = cartQtyByItemId([
    line({ itemId: "karahi", qty: 1 }),
    line({ itemId: "karahi", qty: 2 }),
  ]);
  assert.equal(map.get("karahi"), 3);
  assert.equal(map.size, 1);
});

test("distinct items sharing a name badge separately (keyed by id)", () => {
  // KKR's printed menu carries two "Chicken Drumsticks" entries
  // (codes 04 and 91) — different item ids, different badges.
  const map = cartQtyByItemId([
    line({ itemId: "drumsticks-04", qty: 1 }),
    line({ itemId: "drumsticks-91", qty: 4 }),
  ]);
  assert.equal(map.get("drumsticks-04"), 1);
  assert.equal(map.get("drumsticks-91"), 4);
  assert.equal(map.size, 2);
});

test("deal lines never count toward the item they contain", () => {
  const map = cartQtyByItemId([
    line({ itemId: "zinger", dealId: "deal-1", qty: 5 }),
    line({ itemId: "zinger", qty: 1 }),
  ]);
  assert.equal(map.get("zinger"), 1);
});

test("lines with no item are skipped", () => {
  const map = cartQtyByItemId([
    line({ itemId: null, qty: 3 }),
    line({ itemId: "fries", qty: 1 }),
  ]);
  assert.equal(map.has("fries"), true);
  assert.equal(map.size, 1);
});

test("quantities track edits and removals exactly", () => {
  // Same folds the till performs live: a stepper bump re-folds
  // the cart, a deleted line simply leaves the input.
  assert.equal(
    cartQtyByItemId([line({ itemId: "a", qty: 5 })]).get("a"),
    5,
  );
  assert.equal(
    cartQtyByItemId([line({ itemId: "b", qty: 1 })]).has("a"),
    false,
  );
});
