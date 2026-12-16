import { test } from "node:test";
import assert from "node:assert/strict";
import { belowCostViolation } from "./retail-below-cost.ts";

const line = (over = {}) => ({
  name: "ITEM", qty: 1, baseQty: 1, grossPaisa: 100000,
  lineDiscountPaisa: 0, schemeDiscountPaisa: 0, costPaisa: 60000, ...over,
});

test("exact cost boundary allowed, 1 paisa below blocked", () => {
  assert.equal(belowCostViolation([line({ lineDiscountPaisa: 40000 })], 0, 0), null);
  assert.match(belowCostViolation([line({ lineDiscountPaisa: 40001 })], 0, 0)!, /below cost/);
});
test("bill discount + adjustment share", () => {
  assert.equal(belowCostViolation([line()], 30000, -10000), null);
  assert.match(belowCostViolation([line()], 30000, -10001)!, /more than the profit/);
});
test("nested child factor cost", () => {
  // child 500g: price 700, cost per kg 1200 => cost 600 exact ok
  assert.equal(belowCostViolation([line({ grossPaisa: 70000, baseQty: 0.5, costPaisa: 120000 })], 10000, 0), null);
  assert.ok(belowCostViolation([line({ grossPaisa: 70000, baseQty: 0.5, costPaisa: 120000 })], 10001, 0));
});
test("free scheme line excluded, return line excluded", () => {
  assert.equal(belowCostViolation([line(), line({ grossPaisa: 0, freeSchemeLine: true })], 0, 0), null);
  assert.equal(belowCostViolation([line({ qty: -1, grossPaisa: -100000 })], 0, 0), null);
});
