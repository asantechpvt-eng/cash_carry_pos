// Unit tests for the mixed sale+return netting maths
// (lib/retail-mixed-sale.ts, Candela completion T6): how a
// return's value settles against a new bill — credit reversed
// first, then netted against the payable, then cash back — and
// the request-body parser for the returns field.
// Run: node --test lib/retail-mixed-sale.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeMixedSplit,
  parseBillReturns,
  parseMixedReturns,
} from "./retail-mixed-sale.ts";

const SALE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ITEM = "11111111-1111-4111-8111-111111111111";

test("a smaller return nets fully: the customer pays the difference", () => {
  // New bill Rs 320, return Rs 145, walk-in (no khata).
  const split = computeMixedSplit({
    saleTotalPaisa: 32000,
    returnTotalPaisa: 14500,
    creditReversedPaisa: 0,
  });
  assert.equal(split.nettedPaisa, 14500);
  assert.equal(split.cashRefundPaisa, 0);
  assert.equal(split.netPayablePaisa, 17500);
  assert.equal(split.returnOffsetPaisa, 14500);
});

test("a bigger return nets to zero and hands the rest back in cash", () => {
  // New bill Rs 145, return Rs 320.
  const split = computeMixedSplit({
    saleTotalPaisa: 14500,
    returnTotalPaisa: 32000,
    creditReversedPaisa: 0,
  });
  assert.equal(split.nettedPaisa, 14500);
  assert.equal(split.cashRefundPaisa, 17500);
  assert.equal(split.netPayablePaisa, 0);
  assert.equal(split.returnOffsetPaisa, 32000);
});

test("credit reversal comes off the return value before netting", () => {
  // Return Rs 145, customer owes Rs 100 on khata, new bill Rs 320.
  const split = computeMixedSplit({
    saleTotalPaisa: 32000,
    returnTotalPaisa: 14500,
    creditReversedPaisa: 10000,
  });
  assert.equal(split.creditReversedPaisa, 10000);
  assert.equal(split.nettedPaisa, 4500);
  assert.equal(split.cashRefundPaisa, 0);
  assert.equal(split.netPayablePaisa, 27500);
  assert.equal(split.returnOffsetPaisa, 4500);
});

test("credit reversal can swallow the whole return", () => {
  // The customer owes more than the return is worth: nothing
  // nets, nothing is handed back, the bill settles in full.
  const split = computeMixedSplit({
    saleTotalPaisa: 32000,
    returnTotalPaisa: 14500,
    creditReversedPaisa: 14500,
  });
  assert.equal(split.nettedPaisa, 0);
  assert.equal(split.cashRefundPaisa, 0);
  assert.equal(split.netPayablePaisa, 32000);
  assert.equal(split.returnOffsetPaisa, 0);
});

test("an equal return nets the bill to exactly zero payable", () => {
  const split = computeMixedSplit({
    saleTotalPaisa: 14500,
    returnTotalPaisa: 14500,
    creditReversedPaisa: 0,
  });
  assert.equal(split.netPayablePaisa, 0);
  assert.equal(split.cashRefundPaisa, 0);
});

test("no return at all is exactly today's bill", () => {
  const split = computeMixedSplit({
    saleTotalPaisa: 32000,
    returnTotalPaisa: 0,
    creditReversedPaisa: 0,
  });
  assert.equal(split.nettedPaisa, 0);
  assert.equal(split.cashRefundPaisa, 0);
  assert.equal(split.netPayablePaisa, 32000);
  assert.equal(split.returnOffsetPaisa, 0);
});

test("a zero-value sale (100% discount) hands the whole return back in cash", () => {
  const split = computeMixedSplit({
    saleTotalPaisa: 0,
    returnTotalPaisa: 14500,
    creditReversedPaisa: 0,
  });
  assert.equal(split.nettedPaisa, 0);
  assert.equal(split.cashRefundPaisa, 14500);
  assert.equal(split.netPayablePaisa, 0);
});

test("corrupt inputs are clamped, never a negative payable", () => {
  const split = computeMixedSplit({
    saleTotalPaisa: -500,
    returnTotalPaisa: 10000,
    creditReversedPaisa: 999999,
  });
  assert.equal(split.saleTotalPaisa, 0);
  assert.equal(split.creditReversedPaisa, 10000);
  assert.equal(split.netPayablePaisa, 0);
  assert.equal(split.cashRefundPaisa, 0);
});

test("the split always reconciles: credit + netted + cash = return value", () => {
  for (const [sale, ret, credit] of [
    [32000, 14500, 0],
    [14500, 32000, 0],
    [32000, 14500, 10000],
    [0, 5000, 2000],
    [10000, 30000, 25000],
    [777, 333, 111],
  ] as const) {
    const split = computeMixedSplit({
      saleTotalPaisa: sale,
      returnTotalPaisa: ret,
      creditReversedPaisa: credit,
    });
    assert.equal(
      split.creditReversedPaisa + split.nettedPaisa + split.cashRefundPaisa,
      split.returnTotalPaisa,
    );
    assert.equal(split.netPayablePaisa, split.saleTotalPaisa - split.nettedPaisa);
    assert.ok(split.netPayablePaisa >= 0);
  }
});

test("parseMixedReturns: absent means a plain sale", () => {
  assert.equal(parseMixedReturns(undefined), null);
  assert.equal(parseMixedReturns(null), null);
});

test("parseMixedReturns: a well-formed group passes through", () => {
  const parsed = parseMixedReturns({
    saleId: SALE,
    reason: "  Damaged pack  ",
    lines: [{ saleItemId: ITEM, qty: 0.5 }],
  });
  assert.deepEqual(parsed, {
    saleId: SALE,
    reason: "Damaged pack",
    lines: [{ saleItemId: ITEM, qty: 0.5 }],
  });
});

test("parseMixedReturns: bad shapes are plain errors", () => {
  const bad: [unknown, RegExp][] = [
    [{ saleId: "nope", reason: "x", lines: [{ saleItemId: ITEM, qty: 1 }] }, /saleId/],
    [{ saleId: SALE, reason: "  ", lines: [{ saleItemId: ITEM, qty: 1 }] }, /reason is required/],
    [{ saleId: SALE, reason: "x", lines: [] }, /at least one line/],
    [{ saleId: SALE, reason: "x", lines: [{ saleItemId: ITEM, qty: 0 }] }, /quantity must be above 0/],
    [{ saleId: SALE, reason: "x", lines: [{ saleItemId: ITEM, qty: 1.0001 }] }, /quantity must be above 0/],
    [{ saleId: SALE, reason: "x", lines: [{ saleItemId: "bad", qty: 1 }] }, /saleItemId/],
    ["not-an-object", /must be an object/],
  ];
  for (const [input, pattern] of bad) {
    const parsed = parseMixedReturns(input);
    assert.ok(parsed && "error" in parsed, `expected error for ${JSON.stringify(input)}`);
    assert.match((parsed as { error: string }).error, pattern);
  }
});

// (Dec 3, owner order) Bill returns: the negative-quantity lines
// typed into the counter grid.
test("parseBillReturns: absent means no bill returns", () => {
  assert.equal(parseBillReturns(undefined), null);
  assert.equal(parseBillReturns(null), null);
});

test("parseBillReturns: a well-formed group passes through, reason defaults", () => {
  const parsed = parseBillReturns({
    lines: [
      { productId: ITEM, qty: 1, ratePaisa: 15000 },
      { productId: ITEM, unitId: SALE, qty: 0.5, ratePaisa: 38000, discountPercent: 10 },
    ],
  });
  assert.deepEqual(parsed, {
    reason: "Counter return — negative quantity line",
    lines: [
      { productId: ITEM, unitId: null, qty: 1, ratePaisa: 15000, discountPercent: 0 },
      { productId: ITEM, unitId: SALE, qty: 0.5, ratePaisa: 38000, discountPercent: 10 },
    ],
  });
  const withReason = parseBillReturns({
    reason: "  Wrong size  ",
    lines: [{ productId: ITEM, qty: 2, ratePaisa: 100 }],
  });
  assert.ok(withReason && !("error" in withReason));
  if (withReason && !("error" in withReason)) {
    assert.equal(withReason.reason, "Wrong size");
  }
});

test("parseBillReturns: bad shapes are plain errors", () => {
  const bad: [unknown, RegExp][] = [
    [{ lines: [] }, /at least one line/],
    [{ lines: [{ productId: "nope", qty: 1, ratePaisa: 100 }] }, /productId/],
    [{ lines: [{ productId: ITEM, unitId: "nope", qty: 1, ratePaisa: 100 }] }, /unitId/],
    [{ lines: [{ productId: ITEM, qty: 0, ratePaisa: 100 }] }, /quantity must be above 0/],
    [{ lines: [{ productId: ITEM, qty: -1, ratePaisa: 100 }] }, /quantity must be above 0/],
    [{ lines: [{ productId: ITEM, qty: 1.0001, ratePaisa: 100 }] }, /quantity must be above 0/],
    [{ lines: [{ productId: ITEM, qty: 1, ratePaisa: -5 }] }, /ratePaisa/],
    [{ lines: [{ productId: ITEM, qty: 1, ratePaisa: 10.5 }] }, /ratePaisa/],
    [{ lines: [{ productId: ITEM, qty: 1 }] }, /ratePaisa/],
    [{ lines: [{ productId: ITEM, qty: 1, ratePaisa: 100, discountPercent: 101 }] }, /discountPercent/],
    [{ reason: "x".repeat(501), lines: [{ productId: ITEM, qty: 1, ratePaisa: 100 }] }, /500 characters/],
    ["not-an-object", /must be an object/],
  ];
  for (const [input, pattern] of bad) {
    const parsed = parseBillReturns(input);
    assert.ok(parsed && "error" in parsed, `expected error for ${JSON.stringify(input)}`);
    assert.match((parsed as { error: string }).error, pattern);
  }
});

// (Dec 3) The settlement of a return-only bill: no sale total to
// net against — khata first, the rest is cash back, payable 0.
test("computeMixedSplit: a return-only bill refunds cash, payable 0", () => {
  const split = computeMixedSplit({
    saleTotalPaisa: 0,
    returnTotalPaisa: 15000,
    creditReversedPaisa: 0,
  });
  assert.equal(split.nettedPaisa, 0);
  assert.equal(split.cashRefundPaisa, 15000);
  assert.equal(split.netPayablePaisa, 0);
  assert.equal(split.returnOffsetPaisa, 15000);
  // With khata: Rs 90 reverses, Rs 60 cash back.
  const khata = computeMixedSplit({
    saleTotalPaisa: 0,
    returnTotalPaisa: 15000,
    creditReversedPaisa: 9000,
  });
  assert.equal(khata.cashRefundPaisa, 6000);
  assert.equal(khata.netPayablePaisa, 0);
});
