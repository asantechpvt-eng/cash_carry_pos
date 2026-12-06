import test from "node:test";
import assert from "node:assert/strict";
import { resolvePayerId } from "./receipt-cashier.ts";

test("first payment row wins — the person who started taking payment", () => {
  assert.equal(
    resolvePayerId([
      { created_by: "cashier-1" },
      { created_by: "cashier-2" },
    ]),
    "cashier-1",
  );
});

test("no payments (unpaid order) → no cashier", () => {
  assert.equal(resolvePayerId([]), null);
  assert.equal(resolvePayerId(null), null);
  assert.equal(resolvePayerId(undefined), null);
});

test("first payment without a usable created_by → no cashier", () => {
  assert.equal(resolvePayerId([{}]), null);
  assert.equal(resolvePayerId([{ created_by: "" }]), null);
  assert.equal(resolvePayerId([{ created_by: 42 }]), null);
  assert.equal(resolvePayerId([{ created_by: null }]), null);
});
