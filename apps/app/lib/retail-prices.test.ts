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
    default_discount: { state: "absent" },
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
    default_discount: { state: "absent" },
  });
});

test("cost uses the product payload pair: costPrice / costPaisa", () => {
  const parsed = parseBulkPriceUpdate({ productId: P1, costPaisa: 4500 }, 0);
  assert.deepEqual(parsed, {
    product_id: P1,
    retail_price_paisa: null,
    wholesale_price_paisa: null,
    cost_paisa: 4500,
    default_discount: { state: "absent" },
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
    default_discount: { state: "absent" },
  });
});

test("a default discount alone is a valid update (flat and percent)", () => {
  const flat = parseBulkPriceUpdate(
    { productId: P1, defaultDiscount: { type: "flat_off", amountPaisa: 500 } },
    0,
  );
  assert.deepEqual(flat, {
    product_id: P1,
    retail_price_paisa: null,
    wholesale_price_paisa: null,
    cost_paisa: null,
    default_discount: { state: "value", value: { type: "flat_off", amountPaisa: 500 } },
  });
  const pct = parseBulkPriceUpdate(
    {
      productId: P1,
      retailPrice: 100,
      default_discount: { type: "percent_off", percent: 12.5 },
    },
    0,
  );
  assert.deepEqual(pct, {
    product_id: P1,
    retail_price_paisa: 10000,
    wholesale_price_paisa: null,
    cost_paisa: null,
    default_discount: { state: "value", value: { type: "percent_off", percent: 12.5 } },
  });
  // The snake_case amount spelling is accepted too.
  const snake = parseBulkPriceUpdate(
    { productId: P1, defaultDiscount: { type: "flat_off", amount_paisa: 250 } },
    0,
  );
  assert.ok(!("error" in snake));
  if (!("error" in snake)) {
    assert.deepEqual(snake.default_discount, {
      state: "value",
      value: { type: "flat_off", amountPaisa: 250 },
    });
  }
});

test("an absent default discount keeps the standing one (absent in the parse)", () => {
  const parsed = parseBulkPriceUpdate({ productId: P1, retailPrice: 10 }, 0);
  assert.ok(!("error" in parsed));
  if (!("error" in parsed)) assert.deepEqual(parsed.default_discount, { state: "absent" });
});

test("an explicit null default discount removes the standing one (the field's 0)", () => {
  // Clear alone is a complete update.
  const alone = parseBulkPriceUpdate({ productId: P1, defaultDiscount: null }, 0);
  assert.deepEqual(alone, {
    product_id: P1,
    retail_price_paisa: null,
    wholesale_price_paisa: null,
    cost_paisa: null,
    default_discount: { state: "clear" },
  });
  // And it rides alongside a price.
  const withPrice = parseBulkPriceUpdate(
    { productId: P1, retailPrice: 10, default_discount: null },
    0,
  );
  assert.ok(!("error" in withPrice));
  if (!("error" in withPrice)) {
    assert.deepEqual(withPrice.default_discount, { state: "clear" });
    assert.equal(withPrice.retail_price_paisa, 1000);
  }
});

test("a zero inside the object / an invalid default discount is a per-item error", () => {
  const bad: unknown[] = [
    { productId: P1, retailPrice: 10, defaultDiscount: { type: "flat_off", amountPaisa: 0 } },
    { productId: P1, retailPrice: 10, defaultDiscount: { type: "flat_off", amountPaisa: -5 } },
    { productId: P1, retailPrice: 10, defaultDiscount: { type: "flat_off", amountPaisa: 5.5 } },
    { productId: P1, retailPrice: 10, defaultDiscount: { type: "percent_off", percent: 0 } },
    { productId: P1, retailPrice: 10, defaultDiscount: { type: "percent_off", percent: 150 } },
    { productId: P1, retailPrice: 10, defaultDiscount: { type: "percent_off", percent: 10.0001 } },
    { productId: P1, retailPrice: 10, defaultDiscount: { type: "buy_x_get_y" } },
    { productId: P1, retailPrice: 10, defaultDiscount: "10%" },
  ];
  for (const body of bad) {
    assert.ok(
      "error" in parseBulkPriceUpdate(body, 0),
      `expected an error for ${JSON.stringify(body)}`,
    );
  }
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
