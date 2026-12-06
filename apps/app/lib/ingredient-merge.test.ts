// @ts-nocheck
/**
 * Ingredient merge (Train 42, gap G9) — the pure combine rules the
 * server merge folds twin lines with. The invariants under test:
 *   - quantities ADD, rounded to the storage precision (3dp), so
 *     no float dust ever lands in a stored quantity;
 *   - a demand line's received/approved figures combine by their
 *     own NULL semantics (079 follows the 078 rule:
 *     qty_approved NULL means "the ask stands");
 *   - a PO line's combined unit cost is the quantity-weighted
 *     average, so the order's total value survives the fold.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  combineApprovedQty,
  combinePoUnitCost,
  combineQty,
  combineReceivedQty,
  combineUrgency,
  qty3,
} from "./ingredient-merge.ts";

test("qty3 rounds to the storage precision, half-up", () => {
  assert.equal(qty3(166.5), 166.5);
  assert.equal(qty3(0.0004), 0);
  assert.equal(qty3(0.0005), 0.001);
  assert.equal(qty3(2), 2);
});

test("combineQty adds quantities exactly at 3dp", () => {
  assert.equal(combineQty(150, 250), 400);
  assert.equal(combineQty(166.5, 0.5), 167);
  assert.equal(combineQty(0.1, 0.2), 0.3); // no 0.30000000000000004
  assert.equal(combineQty(800, 800), 1600);
});

test("combineReceivedQty: NULL means nothing received yet", () => {
  assert.equal(combineReceivedQty(null, null), null);
  assert.equal(combineReceivedQty(null, 5), 5);
  assert.equal(combineReceivedQty(3, null), 3);
  assert.equal(combineReceivedQty(3, 5), 8);
  assert.equal(combineReceivedQty(0, 0), 0);
});

test("combineApprovedQty: NULL approval means the ask stands", () => {
  // Neither line was ever adjusted — the folded line stays
  // unadjusted (NULL), its ask is the summed ask.
  assert.equal(
    combineApprovedQty({ qty_requested: 6, qty_approved: null }, { qty_requested: 10, qty_approved: null }),
    null,
  );
  // Keeper unadjusted (effective 6), loser adjusted to 8: the
  // folded final is 6 + 8 = 14, now an explicit approval.
  assert.equal(
    combineApprovedQty({ qty_requested: 6, qty_approved: null }, { qty_requested: 10, qty_approved: 8 }),
    14,
  );
  // Keeper adjusted to 4, loser unadjusted (effective 10): 4 + 10.
  assert.equal(
    combineApprovedQty({ qty_requested: 6, qty_approved: 4 }, { qty_requested: 10, qty_approved: null }),
    14,
  );
  // Both adjusted: the two finals add.
  assert.equal(
    combineApprovedQty({ qty_requested: 6, qty_approved: 4 }, { qty_requested: 10, qty_approved: 8 }),
    12,
  );
  // A line REMOVED by adjustment (approved 0) contributes 0.
  assert.equal(
    combineApprovedQty({ qty_requested: 6, qty_approved: null }, { qty_requested: 10, qty_approved: 0 }),
    6,
  );
});

test("combineUrgency keeps the more urgent of the two", () => {
  assert.equal(combineUrgency("normal", "normal"), "normal");
  assert.equal(combineUrgency("normal", "running_low"), "running_low");
  assert.equal(combineUrgency("finished", "running_low"), "finished");
  assert.equal(combineUrgency("running_low", "finished"), "finished");
});

test("combinePoUnitCost is the quantity-weighted average, half-up", () => {
  // Same cost: the average is that cost.
  assert.equal(combinePoUnitCost(2000, 50n, 1000, 50n), 50n);
  // 2 kg at Rs 0.50/g + 1 kg at Rs 0.80/g → (100000 + 80000)/3000 = 60.
  assert.equal(combinePoUnitCost(2000, 50n, 1000, 80n), 60n);
  // Exactly halfway rounds UP: (33 + 34) / 2 = 33.5 → 34.
  assert.equal(combinePoUnitCost(1000, 33n, 1000, 34n), 34n);
  // Just below halfway rounds down: 1000@33 + 3000@34 = 135000/4000 = 33.75 → 34;
  // 3000@33 + 1000@34 = 133000/4000 = 33.25 → 33.
  assert.equal(combinePoUnitCost(1000, 33n, 3000, 34n), 34n);
  assert.equal(combinePoUnitCost(3000, 33n, 1000, 34n), 33n);
  // Degenerate: no quantity at all — the keeper's cost stands.
  assert.equal(combinePoUnitCost(0, 42n, 0, 99n), 42n);
  // Total value preserved: qty*avg == the two lines' value (exact here).
  const avg = combinePoUnitCost(2000, 50n, 1000, 80n);
  assert.equal(3000n * avg, 2000n * 50n + 1000n * 80n);
});
