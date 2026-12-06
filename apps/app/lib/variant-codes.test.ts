// Unit tests for the variant-code derivation (lib/variant-codes.ts).
// Run: node --test lib/variant-codes.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { variantCodes } from "./variant-codes.ts";

test("simple distinct initials stay single letters", () => {
  assert.deepEqual(variantCodes(["Small", "Medium", "Large"]), ["S", "M", "L"]);
  assert.deepEqual(variantCodes(["Regular", "Large"]), ["R", "L"]);
  assert.deepEqual(variantCodes(["Large"]), ["L"]);
  assert.deepEqual(variantCodes([]), []);
});

test("single-word collisions extend with the second letter", () => {
  assert.deepEqual(variantCodes(["Small", "Spicy"]), ["Sm", "Sp"]);
});

test("multi-word collisions use word initials", () => {
  assert.deepEqual(variantCodes(["Chicken Tikka", "Chicken Fajita"]), ["CT", "CF"]);
});

test("initial collisions fall through to letter prefixes", () => {
  assert.deepEqual(variantCodes(["Chicken Tikka", "Cheese Tikka"]), ["Chi", "Che"]);
});

test("order is preserved and codes stay aligned to input", () => {
  assert.deepEqual(variantCodes(["Large", "Small", "Medium"]), ["L", "S", "M"]);
});

test("names without leading letters still derive a code", () => {
  assert.deepEqual(variantCodes(["500ml"]), ["M"]);
});

test("case-only duplicates terminate (pathological, display-only)", () => {
  const codes = variantCodes(["Small", "SMALL"]);
  assert.equal(codes.length, 2);
  assert.ok(codes.every((c) => c.length > 0));
});
