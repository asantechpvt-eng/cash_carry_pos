// Unit tests for the retail gift-coupon rules (190, Candela
// completion T7 — Candela J24): the pure evaluation the counter
// preview and the sale store share. Money is integer paisa; the
// coupon acts on the remaining discountable net after line
// discounts, the bill discount, schemes and the customer %.
// Run: node --test lib/retail-coupons.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeCouponDiscountPaisa,
  isCouponActiveAt,
  isCouponExhausted,
  normalizeCouponCode,
  parseCouponBody,
  type RetailCoupon,
} from "./retail-coupons.ts";

const NOW = new Date("2026-12-01T10:00:00.000Z");

const coupon = (over: Partial<RetailCoupon> = {}): RetailCoupon => ({
  id: "00000000-0000-4000-8000-000000000001",
  code: "EID100",
  type: "percent",
  percent: 10,
  amount_paisa: null,
  min_bill_paisa: 0,
  starts_at: null,
  ends_at: null,
  usage_cap: null,
  used_count: 0,
  is_active: true,
  ...over,
});

test("percent coupon: 10% of the remaining discountable net, floored", () => {
  // Rs 1,000 net, Rs 100 already discounted (bill + schemes +
  // customer %) → 10% of Rs 900 = Rs 90.
  const out = computeCouponDiscountPaisa({
    coupon: coupon(),
    discountableNetPaisa: 100_000,
    alreadyDiscountedPaisa: 10_000,
    now: NOW,
  });
  assert.deepEqual(out, { discountPaisa: 9_000 });
});

test("percent coupon floors to whole paisa (the schemes rule)", () => {
  const out = computeCouponDiscountPaisa({
    coupon: coupon({ percent: 10 }),
    discountableNetPaisa: 10_005,
    alreadyDiscountedPaisa: 0,
    now: NOW,
  });
  assert.deepEqual(out, { discountPaisa: 1_000 }); // 1000.5 → 1000
});

test("flat coupon: fixed amount, capped at the remaining net", () => {
  const flat = coupon({ type: "flat", percent: null, amount_paisa: 50_000 });
  assert.deepEqual(
    computeCouponDiscountPaisa({ coupon: flat, discountableNetPaisa: 200_000, alreadyDiscountedPaisa: 0, now: NOW }),
    { discountPaisa: 50_000 },
  );
  // Bill smaller than the coupon: never exceeds what remains.
  assert.deepEqual(
    computeCouponDiscountPaisa({ coupon: flat, discountableNetPaisa: 30_000, alreadyDiscountedPaisa: 5_000, now: NOW }),
    { discountPaisa: 25_000 },
  );
});

test("percent 100 can zero the remaining net but never go negative", () => {
  const out = computeCouponDiscountPaisa({
    coupon: coupon({ percent: 100 }),
    discountableNetPaisa: 40_000,
    alreadyDiscountedPaisa: 15_000,
    now: NOW,
  });
  assert.deepEqual(out, { discountPaisa: 25_000 });
});

test("minimum bill reads the remaining net after other discounts", () => {
  const c = coupon({ min_bill_paisa: 100_000 });
  // Gross net Rs 1,200 but Rs 300 already discounted → Rs 900
  // remains, below the Rs 1,000 minimum.
  const out = computeCouponDiscountPaisa({
    coupon: c,
    discountableNetPaisa: 120_000,
    alreadyDiscountedPaisa: 30_000,
    now: NOW,
  });
  assert.ok("error" in out && /at least Rs 1,000/.test(out.error));
  // Exactly at the minimum applies.
  const ok = computeCouponDiscountPaisa({
    coupon: c,
    discountableNetPaisa: 100_000,
    alreadyDiscountedPaisa: 0,
    now: NOW,
  });
  assert.deepEqual(ok, { discountPaisa: 10_000 });
});

test("inactive, not-yet-started and expired coupons refuse plainly", () => {
  for (const over of [
    { is_active: false },
    { starts_at: "2026-12-02T00:00:00.000Z" },
    { ends_at: "2026-12-01T10:00:00.000Z" }, // ends_at is exclusive
  ]) {
    const out = computeCouponDiscountPaisa({
      coupon: coupon(over),
      discountableNetPaisa: 100_000,
      alreadyDiscountedPaisa: 0,
      now: NOW,
    });
    assert.ok("error" in out && /not active/.test(out.error), JSON.stringify(over));
  }
  // Inside the window applies.
  assert.equal(
    isCouponActiveAt(coupon({ starts_at: "2026-11-30T00:00:00.000Z", ends_at: "2026-12-02T00:00:00.000Z" }), NOW),
    true,
  );
});

test("usage cap: exhausted refuses, one use left applies", () => {
  assert.equal(isCouponExhausted(coupon({ usage_cap: 5, used_count: 5 })), true);
  assert.equal(isCouponExhausted(coupon({ usage_cap: 5, used_count: 4 })), false);
  assert.equal(isCouponExhausted(coupon({ usage_cap: null, used_count: 999 })), false);
  const out = computeCouponDiscountPaisa({
    coupon: coupon({ usage_cap: 5, used_count: 5 }),
    discountableNetPaisa: 100_000,
    alreadyDiscountedPaisa: 0,
    now: NOW,
  });
  assert.ok("error" in out && /fully used/.test(out.error));
});

test("a zero remaining net discounts nothing (flat) and never errors on min 0", () => {
  const out = computeCouponDiscountPaisa({
    coupon: coupon({ type: "flat", percent: null, amount_paisa: 5_000 }),
    discountableNetPaisa: 10_000,
    alreadyDiscountedPaisa: 10_000,
    now: NOW,
  });
  assert.deepEqual(out, { discountPaisa: 0 });
});

test("normalizeCouponCode trims and rejects empty/overlong/non-string", () => {
  assert.equal(normalizeCouponCode("  EID100 "), "EID100");
  assert.equal(normalizeCouponCode(""), null);
  assert.equal(normalizeCouponCode("   "), null);
  assert.equal(normalizeCouponCode("x".repeat(41)), null);
  assert.equal(normalizeCouponCode(123), null);
  assert.equal(normalizeCouponCode(null), null);
});

test("parseCouponBody: percent coupon happy path + defaults", () => {
  const out = parseCouponBody({ code: "EID10", type: "percent", percent: 10 });
  assert.ok("coupon" in out);
  assert.deepEqual(out.coupon, {
    code: "EID10",
    type: "percent",
    percent: 10,
    amount_paisa: null,
    min_bill_paisa: 0,
    usage_cap: null,
    starts_at: null,
    ends_at: null,
    is_active: true,
  });
});

test("parseCouponBody: flat coupon + window + cap", () => {
  const out = parseCouponBody({
    code: "FLAT500",
    type: "flat",
    amountPaisa: 50_000,
    minBillPaisa: 200_000,
    usageCap: 100,
    startsAt: "2026-12-01",
    endsAt: "2026-12-31",
  });
  assert.ok("coupon" in out);
  assert.equal(out.coupon.amount_paisa, 50_000);
  assert.equal(out.coupon.percent, null);
  assert.equal(out.coupon.min_bill_paisa, 200_000);
  assert.equal(out.coupon.usage_cap, 100);
  assert.equal(out.coupon.starts_at, "2026-12-01T00:00:00.000Z");
});

test("parseCouponBody refuses bad shapes plainly", () => {
  for (const body of [
    { type: "percent", percent: 10 }, // no code
    { code: "X", type: "bogus", percent: 10 },
    { code: "X", type: "percent", percent: 0 },
    { code: "X", type: "percent", percent: 101 },
    { code: "X", type: "flat", amountPaisa: 0 },
    { code: "X", type: "flat", amountPaisa: -5 },
    { code: "X", type: "flat", amountPaisa: 100.5 },
    { code: "X", type: "percent", percent: 10, usageCap: 0 },
    { code: "X", type: "percent", percent: 10, minBillPaisa: -1 },
    { code: "X", type: "percent", percent: 10, startsAt: "2026-12-31", endsAt: "2026-12-01" },
  ]) {
    const out = parseCouponBody(body);
    assert.ok("error" in out, JSON.stringify(body));
  }
});

test("parseCouponBody partial: a lone is_active toggle parses clean", () => {
  const out = parseCouponBody({ isActive: false }, true);
  assert.ok("coupon" in out);
  assert.deepEqual(out.coupon, { is_active: false });
});
