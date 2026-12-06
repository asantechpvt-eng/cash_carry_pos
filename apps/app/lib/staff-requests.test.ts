// @ts-nocheck — executed by Node's type-stripping test runner (same
// style as lib/payroll.test.ts); the ".ts" import extensions below
// are required by that runner and this file is never imported by the
// Next app. Run with: node --test lib/staff-requests.test.ts
//
// Pins the staff-request rules (lib/staff-requests.ts) — the pure
// half of My Requests (085, Oct 25 2026): the validation the leave
// / advance request routes and the My Requests form both read, so
// the server and the form can never disagree.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isSelfDecision,
  parseRupeesToPaisa,
  validateAdvanceAmount,
  validateDecisionReason,
  validateLeaveRange,
} from "./staff-requests.ts";

test("parseRupeesToPaisa: plain rupees in, paisa out", () => {
  assert.equal(parseRupeesToPaisa("5000"), 500000);
  assert.equal(parseRupeesToPaisa("5,000"), 500000);
  assert.equal(parseRupeesToPaisa("  250.50 "), 25050);
  assert.equal(parseRupeesToPaisa("0"), null);
  assert.equal(parseRupeesToPaisa("-100"), null);
  assert.equal(parseRupeesToPaisa("abc"), null);
  assert.equal(parseRupeesToPaisa(""), null);
  assert.equal(parseRupeesToPaisa("10.005"), null);
});

test("validateLeaveRange: dates in order, or the plain refusal", () => {
  assert.equal(validateLeaveRange("2026-10-26", "2026-10-27"), null);
  assert.equal(validateLeaveRange("2026-10-26", "2026-10-26"), null);
  assert.ok(validateLeaveRange("2026-10-27", "2026-10-26") !== null);
  assert.ok(validateLeaveRange("26-10-2026", "2026-10-27") !== null);
  assert.ok(validateLeaveRange("2026-10-26", "tomorrow") !== null);
});

test("validateAdvanceAmount: positive whole paisa only", () => {
  assert.equal(validateAdvanceAmount(500000), null);
  assert.ok(validateAdvanceAmount(0) !== null);
  assert.ok(validateAdvanceAmount(-100) !== null);
  assert.ok(validateAdvanceAmount(10.5) !== null);
  assert.ok(validateAdvanceAmount("5000") !== null);
  assert.ok(validateAdvanceAmount(1_000_000_001) !== null);
});

test("validateDecisionReason: a rejection without its reason is refused", () => {
  assert.equal(validateDecisionReason("approved", null), null);
  assert.equal(validateDecisionReason("approved", "Fine"), null);
  assert.equal(validateDecisionReason("rejected", "Too short notice"), null);
  assert.ok(validateDecisionReason("rejected", null) !== null);
  assert.ok(validateDecisionReason("rejected", "   ") !== null);
  assert.ok(validateDecisionReason("maybe", null) !== null);
});

test("isSelfDecision: the requester never decides their own request", () => {
  assert.equal(isSelfDecision("u1", "u1"), true);
  assert.equal(isSelfDecision("u1", "u2"), false);
});
