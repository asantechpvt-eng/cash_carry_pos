import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isExactCodeLookup,
  productNotFoundMessage,
} from "./retail-product-not-found.ts";

test("a scanned barcode is an exact code lookup", () => {
  assert.equal(isExactCodeLookup("8901234567890"), true);
  assert.equal(isExactCodeLookup(" 7016 "), true);
  assert.equal(isExactCodeLookup("1234"), true);
});

test("names and short fragments never earn the popup", () => {
  assert.equal(isExactCodeLookup("rice"), false);
  assert.equal(isExactCodeLookup("123"), false);
  assert.equal(isExactCodeLookup("12a4"), false);
  assert.equal(isExactCodeLookup(""), false);
  assert.equal(isExactCodeLookup("   "), false);
});

test("a letter-prefixed scan code earns the popup on its digits tail (Jan 2 2027)", () => {
  // The popup is only reached after the digits-fallback lookup
  // has ALSO missed — a real FN product resolves first.
  assert.equal(isExactCodeLookup("FN368463427505"), true);
  assert.equal(isExactCodeLookup("fn368463427505"), true);
  // Digits tail under 4 is a fragment, not a code.
  assert.equal(isExactCodeLookup("FN123"), false);
  // Letters after the digits are not a scan prefix.
  assert.equal(isExactCodeLookup("368463427505FN"), false);
});

test("the message names the code and says the item was not added", () => {
  assert.equal(
    productNotFoundMessage("8901234567890"),
    'No product with code "8901234567890" exists in Products. The item was not added to the bill.',
  );
});
