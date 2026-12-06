// Unit tests for the Saved Orders list payment flow logic
// (lib/saved-order-pay.ts): which step a saved order's Pay enters
// at, judged on the order's own customer record — the detail
// payload's resolved customer object or the bare column.
// Run: node --test lib/saved-order-pay.test.ts   (from apps/app)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  savedOrderCustomerId,
  savedOrderPayStep,
} from "./saved-order-pay.ts";

test("an order with a resolved customer goes straight to tender", () => {
  assert.equal(
    savedOrderPayStep({ customer: { id: "c1" }, customer_id: "c1" }),
    "tender",
  );
});

test("an order with only the customer column set goes straight to tender", () => {
  assert.equal(savedOrderPayStep({ customer_id: "c1" }), "tender");
  assert.equal(savedOrderPayStep({ customer: null, customer_id: "c1" }), "tender");
});

test("an order with no customer stops at the customer step first", () => {
  assert.equal(savedOrderPayStep({ customer: null, customer_id: null }), "customer");
  assert.equal(savedOrderPayStep({ customer: null }), "customer");
  assert.equal(savedOrderPayStep({}), "customer");
});

test("savedOrderCustomerId prefers the resolved customer, falls back to the column", () => {
  assert.equal(
    savedOrderCustomerId({ customer: { id: "c9" }, customer_id: "c1" }),
    "c9",
  );
  assert.equal(savedOrderCustomerId({ customer_id: "c1" }), "c1");
  assert.equal(savedOrderCustomerId({ customer: null, customer_id: null }), null);
  assert.equal(savedOrderCustomerId({}), null);
});
