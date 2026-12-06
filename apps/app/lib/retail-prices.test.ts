// Unit tests for the bulk price control parser
// (lib/retail-prices.ts, Retail POS C3): the product payload's
// rupees/paisa spellings, at-least-one-price, duplicate rejection.
// Run: node --test lib/retail-prices.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseBulkPriceBody,
  parseBulkPriceUpdate,
} from "./retail-prices.ts";

const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";

test("rupees spellings convert to integer paisa", () => {
  const parsed = parseBulkPriceUpdate(
    { productId: P1, retailPrice: 80, wholesalePrice: "72.50", costPrice: 60 },
    0,
  );
  assert.deepEqual(parsed, {
    product_id: P1,
    retail_price_paisa: 8000,
    wholesale_price_paisa: 7250,
    cost_paisa: 6000,
  });
});

test("paisa spellings pass through; unprovided prices stay null", () => {
  const parsed = parseBulkPriceUpdate(
    { productId: P1, retailPricePaisa: 9500 },
    0,
  );
  assert.deepEqual(parsed, {
    product_id: P1,
    retail_price_paisa: 9500,
    wholesale_price_paisa: null,
    cost_paisa: null,
  });
});

test("cost uses the product payload pair: costPrice / costPaisa", () => {
  const parsed = parseBulkPriceUpdate({ productId: P1, costPaisa: 4500 }, 0);
  assert.deepEqual(parsed, {
    product_id: P1,
    retail_price_paisa: null,
    wholesale_price_paisa: null,
    cost_paisa: 4500,
  });
});

test("both spellings of one price are an error", () => {
  const parsed = parseBulkPriceUpdate(
    { productId: P1, retailPrice: 80, retailPricePaisa: 8000 },
    0,
  );
  assert.ok("error" in parsed);
});

test("no price at all is an error; a bad product id is an error", () => {
  assert.ok("error" in parseBulkPriceUpdate({ productId: P1 }, 0));
  assert.ok(
    "error" in parseBulkPriceUpdate({ productId: "nope", retailPrice: 1 }, 0),
  );
  assert.ok(
    "error" in parseBulkPriceUpdate({ retailPrice: 1 }, 0),
  );
});

test("an invalid amount is an error, zero is a valid price", () => {
  assert.ok(
    "error" in parseBulkPriceUpdate({ productId: P1, retailPrice: -5 }, 0),
  );
  assert.ok(
    "error" in parseBulkPriceUpdate({ productId: P1, retailPrice: 1.005 }, 0),
  );
  const free = parseBulkPriceUpdate({ productId: P1, retailPrice: 0 }, 0);
  assert.deepEqual(free, {
    product_id: P1,
    retail_price_paisa: 0,
    wholesale_price_paisa: null,
    cost_paisa: null,
  });
});

test("body: empty / non-array updates fail the whole request", () => {
  assert.ok("error" in parseBulkPriceBody({}));
  assert.ok("error" in parseBulkPriceBody({ updates: [] }));
  assert.ok("error" in parseBulkPriceBody({ updates: "x" }));
});

test("body: a duplicate product fails the whole request", () => {
  const parsed = parseBulkPriceBody({
    updates: [
      { productId: P1, retailPrice: 10 },
      { productId: P1, retailPrice: 12 },
    ],
  });
  assert.ok("error" in parsed);
});

test("body: per-item errors ride along so successes can still apply", () => {
  const parsed = parseBulkPriceBody({
    updates: [
      { productId: P1, retailPrice: 10 },
      { productId: P2 },
      { productId: P2, wholesalePricePaisa: 700 },
    ],
  });
  assert.ok(!("error" in parsed));
  if ("error" in parsed) return;
  assert.equal(parsed.updates.length, 3);
  assert.ok(!("error" in parsed.updates[0]));
  assert.ok("error" in parsed.updates[1]);
  assert.ok(!("error" in parsed.updates[2]));
});
