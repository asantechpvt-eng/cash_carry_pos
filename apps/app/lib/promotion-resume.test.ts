// Unit tests for the Audit #20 resume-edit rule's pure half
// (lib/promotion-resume.ts): which prepareOrder failures mean the
// stored promotion no longer applies (drop with a plain notice),
// and the exact notice wording. Run: node --test
// lib/promotion-resume.test.ts (from apps/app).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isPromotionDropFailure,
  promotionDropNotice,
} from "./promotion-resume.ts";

test("coupon gate failures are drop failures", () => {
  for (const code of [
    "COUPON_NOT_FOUND",
    "COUPON_INACTIVE",
    "COUPON_NOT_YET_VALID",
    "COUPON_EXPIRED",
    "COUPON_MIN_BILL_NOT_MET",
    "COUPON_USAGE_EXHAUSTED",
    "COUPON_CUSTOMER_LIMIT_REACHED",
    "COUPON_CUSTOMER_REQUIRED",
    "COUPON_INVALID",
  ]) {
    assert.equal(isPromotionDropFailure(code), true, code);
  }
});

test("loyalty gate failures are drop failures", () => {
  for (const code of [
    "LOYALTY_INVALID_POINTS",
    "LOYALTY_CUSTOMER_REQUIRED",
    "LOYALTY_DISABLED",
    "LOYALTY_MIN_REDEEM",
    "LOYALTY_INSUFFICIENT_POINTS",
    "LOYALTY_BILL_TOO_SMALL",
  ]) {
    assert.equal(isPromotionDropFailure(code), true, code);
  }
});

test("feature switch and engine min-bill are drop failures", () => {
  assert.equal(isPromotionDropFailure("FEATURE_DISABLED"), true);
  assert.equal(isPromotionDropFailure("MIN_BILL_NOT_MET"), true);
});

test("real edit failures are NOT drop failures", () => {
  for (const code of [
    "MULTIPLE_DISCOUNTS",
    "TOTAL_MISMATCH",
    "NO_APPLICABLE_LINES",
    "APPROVAL_REQUIRED",
    "DISCOUNT_REASON_REQUIRED",
    "KITCHEN_IN_PROGRESS",
    "PROMOTION_AT_CREATE_ONLY",
    undefined,
    null,
    400,
    "",
  ]) {
    assert.equal(isPromotionDropFailure(code), false, String(code));
  }
});

test("coupon min-bill notice names the coupon and the reason", () => {
  const notice = promotionDropNotice("coupon", "COUPON_MIN_BILL_NOT_MET", "EPAUDIT10");
  assert.equal(
    notice,
    "Coupon EPAUDIT10 needs a bigger bill, so it was removed and the bill was re-priced.",
  );
});

test("coupon generic notice names the coupon without a code in the message", () => {
  const notice = promotionDropNotice("coupon", "COUPON_EXPIRED", "EPAUDIT10");
  assert.equal(
    notice,
    "Coupon EPAUDIT10 no longer applies, so it was removed and the bill was re-priced.",
  );
  assert.doesNotMatch(notice, /COUPON_/);
});

test("coupon notice without a known code stays plain", () => {
  assert.equal(
    promotionDropNotice("coupon", "COUPON_NOT_FOUND", null),
    "The coupon on this order no longer applies, so it was removed and the bill was re-priced.",
  );
});

test("loyalty bill-too-small notice returns the points", () => {
  assert.equal(
    promotionDropNotice("loyalty", "LOYALTY_BILL_TOO_SMALL"),
    "The bill is now too small for the loyalty points, so the points were returned to the customer and the bill was re-priced.",
  );
});

test("loyalty customer-change notice names the previous customer", () => {
  assert.equal(
    promotionDropNotice("loyalty", "LOYALTY_CUSTOMER_CHANGED"),
    "The customer on this order changed, so the loyalty points were returned to the previous customer and the bill was re-priced.",
  );
});

test("loyalty generic notice returns the points", () => {
  const notice = promotionDropNotice("loyalty", "LOYALTY_DISABLED");
  assert.equal(
    notice,
    "The loyalty points no longer apply, so they were returned to the customer and the bill was re-priced.",
  );
  assert.doesNotMatch(notice, /LOYALTY_/);
});
