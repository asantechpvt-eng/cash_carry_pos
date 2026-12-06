// Tests for lib/retail-loyalty.ts (063, Wave 2 b6).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  loyaltyBalance,
  maxRedeemablePoints,
  planRedemption,
  pointsEarnedFor,
  redeemValuePaisa,
} from "./retail-loyalty.ts";

test("earn: one point unit per full Rs 100 paid", () => {
  assert.equal(pointsEarnedFor(25_000, 1), 2); // Rs 250 → 2 full hundreds
  assert.equal(pointsEarnedFor(9_999, 1), 0);
  assert.equal(pointsEarnedFor(10_000, 3), 3);
  assert.equal(pointsEarnedFor(0, 1), 0);
  assert.equal(pointsEarnedFor(50_000, 0), 0);
});

test("redeem value is whole points × paisa per point", () => {
  assert.equal(redeemValuePaisa(10, 100), 1000);
  assert.equal(redeemValuePaisa(0, 100), 0);
  assert.equal(redeemValuePaisa(10, 0), 0);
});

test("max redeemable is bounded by balance and amount due", () => {
  assert.equal(maxRedeemablePoints(50, 3000, 100), 30);
  assert.equal(maxRedeemablePoints(10, 99000, 100), 10);
  assert.equal(maxRedeemablePoints(0, 3000, 100), 0);
});

test("planRedemption enforces balance and bill cap", () => {
  assert.deepEqual(planRedemption({ requestedPoints: 5, balancePoints: 20, amountDuePaisa: 9000, paisaPerPoint: 100 }), { points: 5, paisa: 500 });
  assert.ok("error" in planRedemption({ requestedPoints: 25, balancePoints: 20, amountDuePaisa: 9000, paisaPerPoint: 100 }));
  assert.ok("error" in planRedemption({ requestedPoints: 10, balancePoints: 20, amountDuePaisa: 500, paisaPerPoint: 100 }));
  assert.ok("error" in planRedemption({ requestedPoints: 1.5, balancePoints: 20, amountDuePaisa: 9000, paisaPerPoint: 100 }));
});

test("balance is the signed sum of points", () => {
  assert.equal(loyaltyBalance([{ points: 10 }, { points: -4 }, { points: 3 }]), 9);
  assert.equal(loyaltyBalance([]), 0);
});
