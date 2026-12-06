// Unit tests for the Desi totals-card discount editor helpers
// (lib/desi-discount.ts): the manual-discount value bounds are the
// ones the till's discountSelection and the server (prepareOrder)
// already enforce — percent above 0 and at most 100; a fixed
// amount a valid rupee amount above 0 (a larger-than-bill amount
// stays valid: the billing engine caps it at the subtotal).
// Run: node --test lib/desi-discount.test.ts   (from apps/app)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  discountPercentText,
  manualDiscountValueError,
  restoredManualDiscount,
  storedOrderLevelDiscountPaisa,
} from "./desi-discount.ts";

test("percent: valid values pass", () => {
  for (const v of ["0.5", "5", "10", "12.5", "99.9", "100"]) {
    assert.equal(manualDiscountValueError("percent", v), null, v);
  }
});

test("percent: zero, negative, over-100 and junk are refused", () => {
  assert.match(manualDiscountValueError("percent", "0")!, /above 0/);
  assert.match(manualDiscountValueError("percent", "-5")!, /above 0/);
  assert.match(manualDiscountValueError("percent", "100.5")!, /above 100/);
  assert.match(manualDiscountValueError("percent", "101")!, /above 100/);
  assert.match(manualDiscountValueError("percent", "abc")!, /valid percent/);
  assert.match(manualDiscountValueError("percent", "")!, /Enter/);
  assert.match(manualDiscountValueError("percent", "  ")!, /Enter/);
});

test("fixed: valid rupee amounts pass, including above any bill", () => {
  for (const v of ["0.50", "1", "200", "200.50", "999999"]) {
    assert.equal(manualDiscountValueError("fixed", v), null, v);
  }
});

test("fixed: zero, negative, junk and 3-dp amounts are refused", () => {
  assert.match(manualDiscountValueError("fixed", "0")!, /above Rs 0/);
  assert.match(manualDiscountValueError("fixed", "0.00")!, /above Rs 0/);
  assert.match(manualDiscountValueError("fixed", "-5")!, /valid amount/);
  assert.match(manualDiscountValueError("fixed", "abc")!, /valid amount/);
  assert.match(manualDiscountValueError("fixed", "10.505")!, /valid amount/);
  assert.match(manualDiscountValueError("fixed", "")!, /Enter/);
});

test("discountPercentText trims like the panel", () => {
  assert.equal(discountPercentText(8), "8");
  assert.equal(discountPercentText(12.5), "12.5");
  assert.equal(discountPercentText(12.25), "12.25");
  assert.equal(discountPercentText(0), "0");
});

test("storedOrderLevelDiscountPaisa takes the lines' share off", () => {
  assert.equal(storedOrderLevelDiscountPaisa(25000, 0), 25000);
  assert.equal(storedOrderLevelDiscountPaisa(30000, 5000), 25000);
  assert.equal(storedOrderLevelDiscountPaisa(0, 0), 0);
  // Never negative, even if the stored figures disagree.
  assert.equal(storedOrderLevelDiscountPaisa(100, 500), 0);
});

test("restoredManualDiscount: a stored manual discount returns as its exact amount", () => {
  // The defect fixture: 10% of Rs 2,500 stored as Rs 250 — the typed
  // percent is not kept on the order, so the restore is the amount.
  assert.deepEqual(
    restoredManualDiscount({
      discountRuleId: null,
      discountSource: "manual",
      discountTotalPaisa: 25000,
      lineDiscountTotalPaisa: 0,
    }),
    { type: "fixed", value: "250" },
  );
  // Line discounts come off first — only the order-level part returns.
  assert.deepEqual(
    restoredManualDiscount({
      discountRuleId: null,
      discountSource: "manual",
      discountTotalPaisa: 30000,
      lineDiscountTotalPaisa: 5000,
    }),
    { type: "fixed", value: "250" },
  );
  // Paisa-exact value strings (rupeesToPaisa must read them back whole).
  assert.deepEqual(
    restoredManualDiscount({
      discountRuleId: null,
      discountSource: "manual",
      discountTotalPaisa: 25050,
      lineDiscountTotalPaisa: 0,
    }),
    { type: "fixed", value: "250.50" },
  );
  assert.deepEqual(
    restoredManualDiscount({
      discountRuleId: null,
      discountSource: "manual",
      discountTotalPaisa: 25055,
      lineDiscountTotalPaisa: 0,
    }),
    { type: "fixed", value: "250.55" },
  );
  assert.deepEqual(
    restoredManualDiscount({
      discountRuleId: null,
      discountSource: "manual",
      discountTotalPaisa: 5,
      lineDiscountTotalPaisa: 0,
    }),
    { type: "fixed", value: "0.05" },
  );
});

test("restoredManualDiscount: anything but a stored manual discount restores nothing", () => {
  const base = { discountTotalPaisa: 25000, lineDiscountTotalPaisa: 0 };
  // A rule discount re-derives from the rule itself.
  assert.equal(
    restoredManualDiscount({ ...base, discountRuleId: "r1", discountSource: "rule" }),
    null,
  );
  assert.equal(
    restoredManualDiscount({ ...base, discountRuleId: "r1", discountSource: "manual" }),
    null,
  );
  // Coupon / loyalty / campaign discounts carry their own trails.
  for (const discountSource of ["coupon", "loyalty", "campaign", null]) {
    assert.equal(
      restoredManualDiscount({ ...base, discountRuleId: null, discountSource }),
      null,
    );
  }
  // A manual source with no amount left restores nothing.
  assert.equal(
    restoredManualDiscount({
      discountRuleId: null,
      discountSource: "manual",
      discountTotalPaisa: 0,
      lineDiscountTotalPaisa: 0,
    }),
    null,
  );
});
