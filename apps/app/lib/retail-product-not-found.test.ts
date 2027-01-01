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

test("the message names the code and says the item was not added", () => {
  assert.equal(
    productNotFoundMessage("8901234567890"),
    'No product with code "8901234567890" exists in Products. The item was not added to the bill.',
  );
});
