import { test } from "node:test";
import assert from "node:assert/strict";
import { createLatestGate } from "./latest-request.ts";

test("the first begun token is latest until a newer one begins", () => {
  const gate = createLatestGate();
  const t1 = gate.begin();
  assert.equal(gate.isLatest(t1), true);
  const t2 = gate.begin();
  assert.equal(gate.isLatest(t1), false);
  assert.equal(gate.isLatest(t2), true);
});

test("a slow earlier response resolving last is dropped", () => {
  const gate = createLatestGate();
  const slow = gate.begin(); // query "Ki" — resolves last
  const fast = gate.begin(); // query "Kitchen" — resolves first, applies
  assert.equal(gate.isLatest(fast), true);
  assert.equal(gate.isLatest(slow), false);
});

test("invalidate retires every in-flight token (field cleared)", () => {
  const gate = createLatestGate();
  const t = gate.begin();
  gate.invalidate();
  assert.equal(gate.isLatest(t), false);
  // A request begun AFTER the invalidation is a fresh, valid token.
  const t2 = gate.begin();
  assert.equal(gate.isLatest(t2), true);
});

test("independent gates do not interfere", () => {
  const a = createLatestGate();
  const b = createLatestGate();
  const ta = a.begin();
  b.begin();
  b.begin();
  assert.equal(a.isLatest(ta), true);
});
