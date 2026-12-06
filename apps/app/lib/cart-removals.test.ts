// Unit tests for the CANCEL-slip line diff (lib/cart-removals.ts).
// Run: node --test lib/cart-removals.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cartLinesChanged,
  removedStoredLines,
  type StoredLineShape,
  type SubmittedLineShape,
} from "./cart-removals.ts";

function stored(
  id: string,
  itemId: string | null,
  qty: number,
  extra: Partial<StoredLineShape> = {},
): StoredLineShape {
  return {
    id,
    itemId,
    dealId: null,
    freeName: null,
    variantId: null,
    qty,
    addons: [],
    ...extra,
  };
}

function submitted(
  itemId: string | null,
  qty: number,
  extra: Partial<SubmittedLineShape> = {},
): SubmittedLineShape {
  return {
    itemId,
    dealId: null,
    freeName: null,
    variantId: null,
    qty,
    addons: [],
    ...extra,
  };
}

test("a vanished line is a removal; a kept line is not", () => {
  const before = [stored("a", "karahi", 1), stored("b", "raita", 2)];
  const after = [submitted("karahi", 1)];
  assert.deepEqual(
    removedStoredLines(before, after).map((l) => l.id),
    ["b"],
  );
});

test("a quantity change is NOT a removal (the UPDATED slip carries it)", () => {
  const before = [stored("a", "karahi", 3)];
  const after = [submitted("karahi", 1)];
  assert.deepEqual(removedStoredLines(before, after), []);
  assert.equal(cartLinesChanged(before, after), true);
});

test("identical carts: no removals, no change", () => {
  const before = [stored("a", "karahi", 2), stored("b", "naan", 4)];
  const after = [submitted("naan", 4), submitted("karahi", 2)];
  assert.deepEqual(removedStoredLines(before, after), []);
  assert.equal(cartLinesChanged(before, after), false);
});

test("multiset: two identical stored lines need two counterparts", () => {
  const before = [stored("a", "karahi", 1), stored("b", "karahi", 1)];
  const after = [submitted("karahi", 1)];
  assert.deepEqual(
    removedStoredLines(before, after).map((l) => l.id),
    ["b"],
  );
});

test("variant and addon identity: same item, different variant = removal + addition", () => {
  const before = [
    stored("a", "karahi", 1, { variantId: "half" }),
    stored("b", "karahi", 1, {
      addons: [{ id: "extra-masala", name: "Extra Masala", qty: 1 }],
    }),
  ];
  const after = [
    submitted("karahi", 1, { variantId: "full" }),
    submitted("karahi", 1),
  ];
  assert.deepEqual(
    removedStoredLines(before, after).map((l) => l.id),
    ["a", "b"],
  );
  assert.equal(cartLinesChanged(before, after), true);
});

test("deal components never take part in a line's identity", () => {
  const before = [
    stored("a", "deal-1", 1, {
      itemId: null,
      dealId: "deal-1",
      addons: [
        { id: "drink", name: "Drink", qty: 1, dealComponent: true },
        { id: "extra", name: "Extra", qty: 1 },
      ],
    }),
  ];
  const after = [
    submitted(null, 1, {
      dealId: "deal-1",
      addons: [{ id: "extra", name: "Extra", qty: 1 }],
    }),
  ];
  assert.deepEqual(removedStoredLines(before, after), []);
  assert.equal(cartLinesChanged(before, after), false);
});

test("free lines are identified by name", () => {
  const before = [
    stored("a", null, 1, { freeName: "Extra Salad" }),
    stored("b", null, 2, { freeName: "Green Tea" }),
  ];
  const after = [submitted(null, 1, { freeName: "Extra Salad" })];
  assert.deepEqual(
    removedStoredLines(before, after).map((l) => l.id),
    ["b"],
  );
});
