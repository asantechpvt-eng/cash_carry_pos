// Unit tests for customer types + per-customer discount % +
// Security On masking (lib/retail-customer-types.ts).
// Run: node --test lib/retail-customer-types.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeCustomerDiscountPaisa,
  customerListLabel,
  effectiveCustomerDiscountPercent,
  parseCustomerTypeBody,
  parseDiscountPercentInput,
  parseStoredPercent,
  phoneLastDigits,
  resolveCustomerDiscountPercent,
} from "./retail-customer-types.ts";

test("resolve: override beats type, explicit 0 switches the type off, none = 0", () => {
  assert.equal(
    resolveCustomerDiscountPercent({ discountPercentOverride: 5, typeDiscountPercent: 10 }),
    5,
  );
  assert.equal(
    resolveCustomerDiscountPercent({ discountPercentOverride: 0, typeDiscountPercent: 10 }),
    0,
  );
  assert.equal(
    resolveCustomerDiscountPercent({ discountPercentOverride: null, typeDiscountPercent: 10 }),
    10,
  );
  assert.equal(
    resolveCustomerDiscountPercent({ discountPercentOverride: null, typeDiscountPercent: null }),
    0,
  );
  // pg numeric arrives as a string.
  assert.equal(
    resolveCustomerDiscountPercent({ discountPercentOverride: "7.50", typeDiscountPercent: "10" }),
    7.5,
  );
  assert.equal(
    resolveCustomerDiscountPercent({ discountPercentOverride: undefined, typeDiscountPercent: "garbage" }),
    0,
  );
});

test("effective: % Age Allowed unticked zeroes the percent, ticked keeps it (clamped)", () => {
  // The rail tick gates the SAME resolved percent on both sides
  // (counter preview + sale store), so unticked = no customer %
  // on this bill and the paisa computation sees 0.
  assert.equal(effectiveCustomerDiscountPercent({ percent: 10, allowed: true }), 10);
  assert.equal(effectiveCustomerDiscountPercent({ percent: 10, allowed: false }), 0);
  assert.equal(effectiveCustomerDiscountPercent({ percent: 0, allowed: true }), 0);
  assert.equal(effectiveCustomerDiscountPercent({ percent: 150, allowed: true }), 100);
  assert.equal(effectiveCustomerDiscountPercent({ percent: -5, allowed: true }), 0);
  // Unticked end-to-end maths: a 10% customer on Rs 1,000 pays full.
  const pct = effectiveCustomerDiscountPercent({ percent: 10, allowed: false });
  assert.equal(
    computeCustomerDiscountPaisa({
      discountableNetPaisa: 100000,
      billDiscountPaisa: 0,
      schemeDiscountPaisa: 0,
      percent: pct,
    }),
    0,
  );
});

test("compute: 10% of a clean Rs 1,000 discountable bill is Rs 100 exact", () => {
  assert.equal(
    computeCustomerDiscountPaisa({
      discountableNetPaisa: 100_000,
      billDiscountPaisa: 0,
      schemeDiscountPaisa: 0,
      percent: 10,
    }),
    10_000,
  );
});

test("compute: base is the discountable NET (Not-For-Discount lines never enter)", () => {
  // Bill: Rs 1,600 discountable + Rs 100 not-for-discount. The
  // caller passes only the discountable net — 10% of 1600 = 160.
  assert.equal(
    computeCustomerDiscountPaisa({
      discountableNetPaisa: 160_000,
      billDiscountPaisa: 0,
      schemeDiscountPaisa: 0,
      percent: 10,
    }),
    16_000,
  );
});

test("compute: capped by what remains after bill + scheme discounts", () => {
  // Net 1000, bill discount 900, scheme 50 → only 50 left payable;
  // 10% (100) is capped to 50.
  assert.equal(
    computeCustomerDiscountPaisa({
      discountableNetPaisa: 100_000,
      billDiscountPaisa: 90_000,
      schemeDiscountPaisa: 5_000,
      percent: 10,
    }),
    5_000,
  );
  // Bill + scheme already ate everything → 0, never negative.
  assert.equal(
    computeCustomerDiscountPaisa({
      discountableNetPaisa: 100_000,
      billDiscountPaisa: 100_000,
      schemeDiscountPaisa: 0,
      percent: 10,
    }),
    0,
  );
});

test("compute: 0% / empty base / rounding to the nearest paisa", () => {
  assert.equal(
    computeCustomerDiscountPaisa({
      discountableNetPaisa: 100_000,
      billDiscountPaisa: 0,
      schemeDiscountPaisa: 0,
      percent: 0,
    }),
    0,
  );
  assert.equal(
    computeCustomerDiscountPaisa({
      discountableNetPaisa: 0,
      billDiscountPaisa: 0,
      schemeDiscountPaisa: 0,
      percent: 10,
    }),
    0,
  );
  // 33.33% of Rs 99.99 (9999 paisa) = 3332.6667 → 3333.
  assert.equal(
    computeCustomerDiscountPaisa({
      discountableNetPaisa: 9_999,
      billDiscountPaisa: 0,
      schemeDiscountPaisa: 0,
      percent: 33.33,
    }),
    3_333,
  );
});

test("parseStoredPercent: strings, clamps, garbage", () => {
  assert.equal(parseStoredPercent("10.00"), 10);
  assert.equal(parseStoredPercent(150), 100);
  assert.equal(parseStoredPercent(-5), 0);
  assert.equal(parseStoredPercent(null), null);
  assert.equal(parseStoredPercent("abc"), null);
});

test("parseDiscountPercentInput: empty = unset, 2dp kept, junk invalid", () => {
  assert.equal(parseDiscountPercentInput(""), null);
  assert.equal(parseDiscountPercentInput("  "), null);
  assert.equal(parseDiscountPercentInput("10"), 10);
  assert.equal(parseDiscountPercentInput("7.555"), 7.56);
  assert.equal(parseDiscountPercentInput("0"), 0);
  assert.equal(parseDiscountPercentInput("101"), "invalid");
  assert.equal(parseDiscountPercentInput("-1"), "invalid");
  assert.equal(parseDiscountPercentInput("ten"), "invalid");
});

test("parseCustomerTypeBody: name/percent/default validation", () => {
  assert.deepEqual(parseCustomerTypeBody({ name: " 10 percent ", discountPercent: 10 }), {
    name: "10 percent",
    discountPercent: 10,
  });
  assert.deepEqual(parseCustomerTypeBody({ discount_percent: "5.5", is_default: true }), {
    discountPercent: 5.5,
    isDefault: true,
  });
  assert.equal(parseCustomerTypeBody({ name: " " }).error !== undefined, true);
  assert.equal(parseCustomerTypeBody({ discountPercent: 150 }).error !== undefined, true);
  assert.equal(parseCustomerTypeBody({ discountPercent: "x" }).error !== undefined, true);
  assert.equal(parseCustomerTypeBody({ isDefault: "yes" }).error !== undefined, true);
});

test("security masking: name hidden, card + phone tail shown", () => {
  const c = { name: "Ahmed Khan", phone: "0300 1234567", card_no: "CARD-77" };
  assert.deepEqual(customerListLabel(c, false), {
    title: "Ahmed Khan",
    subtitle: "0300 1234567",
  });
  assert.deepEqual(customerListLabel(c, true), {
    title: "Card CARD-77",
    subtitle: "••4567",
  });
  assert.deepEqual(customerListLabel({ name: "X", phone: "03001112233" }, true), {
    title: "Customer",
    subtitle: "••2233",
  });
  assert.equal(phoneLastDigits("+92 300 1234567"), "4567");
  assert.equal(phoneLastDigits("123"), "123");
  assert.equal(phoneLastDigits(null), "");
});
