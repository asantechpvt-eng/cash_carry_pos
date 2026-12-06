import test from "node:test";
import assert from "node:assert/strict";
import {
  readDeepLinkOrderId,
  stripDeepLinkOrderId,
} from "./deep-link.ts";

test("readDeepLinkOrderId returns the order id, null when absent/empty", () => {
  assert.equal(
    readDeepLinkOrderId("?order=2eeb1906-4a7c-453d-9996-4aab62ed6a1a"),
    "2eeb1906-4a7c-453d-9996-4aab62ed6a1a",
  );
  assert.equal(readDeepLinkOrderId(""), null);
  assert.equal(readDeepLinkOrderId("?tab=paid"), null);
  assert.equal(readDeepLinkOrderId("?order="), null);
});

test("stripDeepLinkOrderId removes only the order param", () => {
  assert.equal(
    stripDeepLinkOrderId("/orders", "?order=abc"),
    "/orders",
  );
  assert.equal(
    stripDeepLinkOrderId("/orders", "?order=abc&tab=paid"),
    "/orders?tab=paid",
  );
  assert.equal(
    stripDeepLinkOrderId("/orders", "?tab=paid"),
    "/orders?tab=paid",
  );
  assert.equal(stripDeepLinkOrderId("/orders", ""), "/orders");
});
