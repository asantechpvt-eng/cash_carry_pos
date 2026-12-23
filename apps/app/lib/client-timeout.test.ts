import assert from "node:assert/strict";
import test from "node:test";
import {
  API_GET_TIMEOUT_MS,
  API_TIMEOUT_MESSAGE,
  API_WRITE_TIMEOUT_MS,
  isNetworkFailure,
} from "./client.ts";

// Owner Dec 23, 2026: Counter 2 mouse load icon chal raha, gaib
// nahi ho raha. Hung request kabhi settle nahi hoti thi, busy
// state hamesha rehta tha. Ab har api() call timeout par throw
// karti hai taake loading reset ho.
test("api timeouts are bounded and plain English", () => {
  assert.ok(API_GET_TIMEOUT_MS > 0 && API_GET_TIMEOUT_MS <= 30_000);
  assert.ok(API_WRITE_TIMEOUT_MS > 0 && API_WRITE_TIMEOUT_MS <= 45_000);
  assert.equal(
    API_TIMEOUT_MESSAGE,
    "The server did not answer. Please try again.",
  );
});

test("timeout counts as network failure for calm error text", () => {
  const err = new Error(API_TIMEOUT_MESSAGE);
  err.name = "TimeoutError";
  assert.equal(isNetworkFailure(err), true);
});
