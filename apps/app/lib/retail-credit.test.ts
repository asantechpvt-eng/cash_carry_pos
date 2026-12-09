// Unit tests for the retail credit core (lib/retail-credit.ts, 039):
// outstanding sums, FIFO aging, limit decisions and body parsing.
// Run: node --test lib/retail-credit.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeAging,
  creditUsagePercent,
  defaultBillCreditAllowed,
  evaluateCreditLimit,
  isOverLimit,
  isCustomerType,
  isWholesaleCustomerType,
  outstandingFromEntries,
  parseCreditAmountPaisa,
  parseCreditLimitPaisa,
  parsePaymentDate,
  planCreditAllowedToggle,
} from "./retail-credit.ts";

const NOW = new Date("2026-10-18T12:00:00Z");
const daysAgo = (n: number) =>
  new Date(NOW.getTime() - n * 86_400_000).toISOString();
const entry = (kind: string, amount_paisa: number, at: string) => ({
  kind,
  amount_paisa,
  created_at: at,
});

test("outstanding is the signed sum of ledger entries", () => {
  assert.equal(outstandingFromEntries([]), 0);
  assert.equal(
    outstandingFromEntries([
      entry("opening", 50000, daysAgo(90)),
      entry("credit_sale", 25000, daysAgo(10)),
      entry("payment", -30000, daysAgo(5)),
      entry("adjustment", -5000, daysAgo(1)),
    ]),
    40000,
  );
});

test("usage percent and over-limit", () => {
  assert.equal(creditUsagePercent(50000, 100000), 50);
  assert.equal(creditUsagePercent(33333, 100000), 33.3);
  assert.equal(creditUsagePercent(50000, 0), 0);
  assert.equal(isOverLimit(100001, 100000), true);
  assert.equal(isOverLimit(100000, 100000), false);
  assert.equal(isOverLimit(50000, 0), false);
});

test("limit decision: within the limit is allowed, exactly at it too", () => {
  assert.deepEqual(
    evaluateCreditLimit({ creditLimitPaisa: 100000, outstandingPaisa: 40000, newCreditPaisa: 30000 }),
    { decision: "allow" },
  );
  assert.deepEqual(
    evaluateCreditLimit({ creditLimitPaisa: 100000, outstandingPaisa: 40000, newCreditPaisa: 60000 }),
    { decision: "allow" },
  );
});

test("limit decision: over the limit needs approval", () => {
  const d = evaluateCreditLimit({
    creditLimitPaisa: 100000,
    outstandingPaisa: 40000,
    newCreditPaisa: 60001,
  });
  assert.equal(d.decision, "over_limit");
});

test("limit decision: a zero limit is no credit line — approval cannot apply", () => {
  assert.deepEqual(
    evaluateCreditLimit({ creditLimitPaisa: 0, outstandingPaisa: 0, newCreditPaisa: 1 }),
    { decision: "no_credit_line" },
  );
});

test("wholesale customer types", () => {
  assert.equal(isWholesaleCustomerType("wholesale"), true);
  assert.equal(isWholesaleCustomerType("distributor"), true);
  assert.equal(isWholesaleCustomerType("retail"), false);
  // Owner Dec 9: type "none" = aam customer, koi khaas price nahi.
  assert.equal(isCustomerType("none"), true);
  assert.equal(isWholesaleCustomerType("none"), false);
  assert.equal(isWholesaleCustomerType(null), false);
});

test("aging: a single recent credit sale sits in the 0–30 bucket", () => {
  const r = computeAging([entry("credit_sale", 10000, daysAgo(10))], NOW);
  assert.equal(r.outstandingPaisa, 10000);
  assert.deepEqual(r.buckets, { days0to30: 10000, days31to60: 0, over60: 0 });
});

test("aging: bucket boundaries at 30 / 31 / 60 / 61 days", () => {
  const r = computeAging(
    [
      entry("credit_sale", 100, daysAgo(30)),
      entry("credit_sale", 200, daysAgo(31)),
      entry("credit_sale", 400, daysAgo(60)),
      entry("credit_sale", 800, daysAgo(61)),
    ],
    NOW,
  );
  assert.deepEqual(r.buckets, { days0to30: 100, days31to60: 600, over60: 800 });
  assert.equal(
    r.buckets.days0to30 + r.buckets.days31to60 + r.buckets.over60,
    r.outstandingPaisa,
  );
});

test("aging: FIFO — a payment settles the OLDEST debt first", () => {
  const r = computeAging(
    [
      entry("opening", 10000, daysAgo(90)),
      entry("credit_sale", 5000, daysAgo(10)),
      entry("payment", -7000, daysAgo(2)),
    ],
    NOW,
  );
  // 7,000 of the 90-day opening is settled; 3,000 of it remains in
  // the 60+ bucket and the recent 5,000 stays in 0–30.
  assert.equal(r.outstandingPaisa, 8000);
  assert.deepEqual(r.buckets, { days0to30: 5000, days31to60: 0, over60: 3000 });
});

test("aging: a payment larger than the oldest lot spills into the next", () => {
  const r = computeAging(
    [
      entry("credit_sale", 4000, daysAgo(45)),
      entry("credit_sale", 6000, daysAgo(5)),
      entry("payment", -5500, daysAgo(1)),
    ],
    NOW,
  );
  assert.deepEqual(r.buckets, { days0to30: 4500, days31to60: 0, over60: 0 });
  assert.equal(r.outstandingPaisa, 4500);
});

test("aging: full payment clears every bucket; entries out of order still age by date", () => {
  const r = computeAging(
    [
      entry("payment", -10000, daysAgo(1)),
      entry("credit_sale", 10000, daysAgo(80)),
    ],
    NOW,
  );
  assert.equal(r.outstandingPaisa, 0);
  assert.deepEqual(r.buckets, { days0to30: 0, days31to60: 0, over60: 0 });
});

test("aging: a negative adjustment settles oldest first, like a payment", () => {
  const r = computeAging(
    [
      entry("opening", 9000, daysAgo(70)),
      entry("adjustment", -9000, daysAgo(3)),
    ],
    NOW,
  );
  assert.equal(r.outstandingPaisa, 0);
  assert.deepEqual(r.buckets, { days0to30: 0, days31to60: 0, over60: 0 });
});

test("amount parsing: paisa wins, rupees convert exactly, junk is refused", () => {
  assert.equal(parseCreditAmountPaisa({ amountPaisa: 12345 }), 12345);
  assert.equal(parseCreditAmountPaisa({ amountPaisa: 100, amount: 999 }), 100);
  assert.equal(parseCreditAmountPaisa({ amount: 2500 }), 250000);
  assert.equal(parseCreditAmountPaisa({ amount: "2500.50" }), 250050);
  assert.equal(parseCreditAmountPaisa({ amount: 0 }), null);
  assert.equal(parseCreditAmountPaisa({ amount: -5 }), null);
  assert.equal(parseCreditAmountPaisa({ amount: "10.005" }), null);
  assert.equal(parseCreditAmountPaisa({ amountPaisa: 10.5 }), null);
  assert.equal(parseCreditAmountPaisa({}), null);
});

test("limit parsing: paisa or rupees, zero closes the line, absent is undefined", () => {
  assert.equal(parseCreditLimitPaisa({ creditLimitPaisa: 500000 }), 500000);
  assert.equal(parseCreditLimitPaisa({ creditLimitPaisa: 0 }), 0);
  assert.equal(parseCreditLimitPaisa({ creditLimit: 5000 }), 500000);
  assert.equal(parseCreditLimitPaisa({ creditLimit: "0.00" }), 0);
  assert.equal(parseCreditLimitPaisa({ creditLimitPaisa: -1 }), null);
  assert.equal(parseCreditLimitPaisa({}), undefined);
});

test("Allowed tick: untick closes the line (limit 0), re-tick restores the remembered limit", () => {
  // Credit allowed = limit above 0 (039). The rail tick drives
  // the limit through the existing credit PATCH.
  assert.deepEqual(
    planCreditAllowedToggle({
      currentLimitPaisa: 5000000,
      rememberedLimitPaisa: null,
      next: false,
    }),
    { action: "patch", creditLimitPaisa: 0 },
  );
  assert.deepEqual(
    planCreditAllowedToggle({
      currentLimitPaisa: 0,
      rememberedLimitPaisa: 5000000,
      next: true,
    }),
    { action: "patch", creditLimitPaisa: 5000000 },
  );
});

test("Allowed tick: ticking with no remembered limit never invents one — notice instead", () => {
  const plan = planCreditAllowedToggle({
    currentLimitPaisa: 0,
    rememberedLimitPaisa: null,
    next: true,
  });
  assert.equal(plan.action, "notice");
  assert.match(plan.action === "notice" ? plan.message : "", /credit limit/);
  // A remembered 0 is no limit either.
  assert.equal(
    planCreditAllowedToggle({
      currentLimitPaisa: 0,
      rememberedLimitPaisa: 0,
      next: true,
    }).action,
    "notice",
  );
});

test("Allowed tick (Dec 3, Candela per-bill): fresh-bill default follows the credit line", () => {
  // The tick is a per-bill flag now (owner Dec 3 ~00:18:
  // "hamra b candela jesa e hona chahye") — it never writes the
  // customer record. A fresh bill defaults ON only when the
  // attached customer has a credit line; Walking Customer /
  // no line / absent figures default OFF (still tickable).
  assert.equal(defaultBillCreditAllowed(5_000_000), true);
  assert.equal(defaultBillCreditAllowed(1), true);
  assert.equal(defaultBillCreditAllowed(0), false);
  assert.equal(defaultBillCreditAllowed(null), false);
  assert.equal(defaultBillCreditAllowed(undefined), false);
});

test("Allowed tick: already in the asked state is a no-op", () => {
  assert.deepEqual(
    planCreditAllowedToggle({
      currentLimitPaisa: 5000000,
      rememberedLimitPaisa: null,
      next: true,
    }),
    { action: "noop" },
  );
  assert.deepEqual(
    planCreditAllowedToggle({
      currentLimitPaisa: 0,
      rememberedLimitPaisa: null,
      next: false,
    }),
    { action: "noop" },
  );
});

// (Dec 7, Record Payment date) Payment date parsing: absent =
// today (null), a past date passes with noon-PKT createdAt, a
// future date is refused, and non-dates are refused. NOW is
// 2026-10-18T12:00:00Z = 17:00 PKT on 2026-10-18.
test("parsePaymentDate: absent, past, today, future, invalid", () => {
  assert.deepEqual(parsePaymentDate({}, NOW), {
    date: null,
    createdAt: null,
  });
  assert.deepEqual(parsePaymentDate({ date: "2026-10-15" }, NOW), {
    date: "2026-10-15",
    createdAt: "2026-10-15T12:00:00+05:00",
  });
  assert.deepEqual(parsePaymentDate({ date: "2026-10-18" }, NOW), {
    date: "2026-10-18",
    createdAt: "2026-10-18T12:00:00+05:00",
  });
  assert.deepEqual(parsePaymentDate({ date: "2026-10-19" }, NOW), {
    error: "Payment date cannot be in the future.",
  });
  assert.deepEqual(parsePaymentDate({ date: "2026-02-30" }, NOW), {
    error: "date must be a real calendar date",
  });
  assert.deepEqual(parsePaymentDate({ date: "tomorrow" }, NOW), {
    error: "date must be a YYYY-MM-DD date",
  });
  assert.deepEqual(parsePaymentDate({ date: 20261015 }, NOW), {
    error: "date must be a YYYY-MM-DD date",
  });
});
