// Retail split payment rules (Dec 3, 2026 — owner: split must
// read clearly on the bill + ledger, set in the side rail, no
// popup) — node --test.
import test from "node:test";
import assert from "node:assert/strict";
import {
  railSplitTypedTotalPaisa,
  saleMethodDisplayLabel,
  splitBreakdownText,
  splitCreditPaisa,
  splitGivenPaisa,
  splitLegsFromStored,
  validateRailSplit,
} from "./retail-split.ts";
import { formatPaisa } from "./money.ts";

const ENABLED = [
  "cash",
  "card",
  "bank_transfer",
  "cash_on_delivery",
  "udhaar",
] as const;

test("splitLegsFromStored: parses the stored camelCase JSONB legs", () => {
  const legs = splitLegsFromStored([
    { method: "cash", amountPaisa: 100000, paymentBankId: null },
    { method: "card", amountPaisa: 50000, paymentBankId: "bank-1" },
  ]);
  assert.deepEqual(legs, [
    { method: "cash", amountPaisa: 100000, paymentBankId: null },
    { method: "card", amountPaisa: 50000, paymentBankId: "bank-1" },
  ]);
});

test("splitLegsFromStored: snake_case keys parse too, garbage reads as no legs", () => {
  assert.deepEqual(
    splitLegsFromStored([{ method: "cash", amount_paisa: 100, payment_bank_id: "b" }]),
    [{ method: "cash", amountPaisa: 100, paymentBankId: "b" }],
  );
  assert.deepEqual(splitLegsFromStored(null), []);
  assert.deepEqual(splitLegsFromStored(undefined), []);
  assert.deepEqual(splitLegsFromStored("split"), []);
  assert.deepEqual(splitLegsFromStored([{ method: "cash" }]), []);
  assert.deepEqual(splitLegsFromStored([{ amountPaisa: 100 }]), []);
  assert.deepEqual(splitLegsFromStored([{ method: "cash", amountPaisa: 0 }]), []);
  assert.deepEqual(splitLegsFromStored([{ method: "cash", amountPaisa: -5 }]), []);
});

test("splitBreakdownText: one clear line per tender, joined", () => {
  const text = splitBreakdownText(
    [
      { method: "cash", amountPaisa: 100000, paymentBankId: null },
      { method: "card", amountPaisa: 50000, paymentBankId: null },
      { method: "credit", amountPaisa: 30000, paymentBankId: null },
    ],
    formatPaisa,
  );
  assert.equal(text, "Cash Rs 1,000 · Card Rs 500 · Credit Rs 300");
});

test("saleMethodDisplayLabel: plain labels for every stored method", () => {
  assert.equal(saleMethodDisplayLabel("cash"), "Cash");
  assert.equal(saleMethodDisplayLabel("card"), "Card");
  assert.equal(saleMethodDisplayLabel("bank_transfer"), "Bank Transfer");
  assert.equal(saleMethodDisplayLabel("cash_on_delivery"), "COD");
  assert.equal(saleMethodDisplayLabel("credit"), "Credit");
  assert.equal(saleMethodDisplayLabel("split"), "Split");
});

test("splitCreditPaisa / splitGivenPaisa: credit leg is khata, the rest is in hand", () => {
  const legs = [
    { method: "cash" as const, amountPaisa: 70000, paymentBankId: null },
    { method: "credit" as const, amountPaisa: 30000, paymentBankId: null },
  ];
  assert.equal(splitCreditPaisa(legs), 30000);
  assert.equal(splitGivenPaisa(legs), 70000);
  assert.equal(splitCreditPaisa([]), 0);
  assert.equal(splitGivenPaisa([]), 0);
});

test("railSplitTypedTotalPaisa: sums positive typed amounts only", () => {
  assert.equal(
    railSplitTypedTotalPaisa({ cash: 1000, card: 500, udhaar: null }),
    1500,
  );
  assert.equal(railSplitTypedTotalPaisa({}), 0);
  assert.equal(railSplitTypedTotalPaisa({ cash: 0, card: -5 }), 0);
});

test("validateRailSplit: Cash + Card summing to the total passes with legs in tender order", () => {
  const v = validateRailSplit({
    hasLines: true,
    totalPaisa: 150000,
    amounts: { card: 50000, cash: 100000 },
    banks: { card: "bank-1" },
    enabledMethods: ENABLED,
    hasCustomer: false,
    creditAllowed: false,
    busy: false,
  });
  assert.equal(v.ok, true);
  if (v.ok) {
    assert.deepEqual(v.legs, [
      { method: "cash", amountPaisa: 100000, paymentBankId: null },
      { method: "card", amountPaisa: 50000, paymentBankId: "bank-1" },
    ]);
    assert.equal(v.givenPaisa, 150000);
    assert.equal(v.creditPaisa, 0);
    assert.equal(v.legsTotalPaisa, 150000);
  }
});

test("validateRailSplit: a Credit leg needs a customer + the Allowed tick; given excludes it", () => {
  const base = {
    hasLines: true,
    totalPaisa: 100000,
    amounts: { cash: 70000, udhaar: 30000 },
    enabledMethods: ENABLED,
    busy: false,
  };
  const noCustomer = validateRailSplit({
    ...base,
    hasCustomer: false,
    creditAllowed: true,
  });
  assert.equal(noCustomer.ok, false);
  if (!noCustomer.ok) assert.match(noCustomer.error, /Select a customer/);

  const notAllowed = validateRailSplit({
    ...base,
    hasCustomer: true,
    creditAllowed: false,
  });
  assert.equal(notAllowed.ok, false);
  if (!notAllowed.ok) assert.match(notAllowed.error, /tick Allowed/);

  const ok = validateRailSplit({
    ...base,
    hasCustomer: true,
    creditAllowed: true,
  });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.deepEqual(ok.legs, [
      { method: "cash", amountPaisa: 70000, paymentBankId: null },
      { method: "credit", amountPaisa: 30000, paymentBankId: null },
    ]);
    assert.equal(ok.givenPaisa, 70000);
    assert.equal(ok.creditPaisa, 30000);
  }
});

test("validateRailSplit: three tenders pass; one tender, empty, under and over all refuse", () => {
  const base = {
    hasLines: true,
    totalPaisa: 180000,
    enabledMethods: ENABLED,
    hasCustomer: true,
    creditAllowed: true,
    busy: false,
  };
  const three = validateRailSplit({
    ...base,
    amounts: { cash: 100000, card: 50000, bank_transfer: 30000 },
  });
  assert.equal(three.ok, true);
  if (three.ok) assert.equal(three.legs.length, 3);

  const one = validateRailSplit({ ...base, amounts: { cash: 180000 } });
  assert.equal(one.ok, false);
  if (!one.ok) assert.match(one.error, /at least two methods/);

  const empty = validateRailSplit({ ...base, amounts: {} });
  assert.equal(empty.ok, false);
  if (!empty.ok) assert.match(empty.error, /Type the amount/);

  const under = validateRailSplit({
    ...base,
    amounts: { cash: 100000, card: 50000 },
  });
  assert.equal(under.ok, false);
  if (!under.ok) assert.match(under.error, /less than the bill total/);
  assert.equal(under.legsTotalPaisa, 150000);

  const over = validateRailSplit({
    ...base,
    amounts: { cash: 100000, card: 90000 },
  });
  assert.equal(over.ok, false);
  if (!over.ok) assert.match(over.error, /more than the bill total/);
});

test("validateRailSplit: busy / no lines / bad total / disabled tender refuse plainly", () => {
  const base = {
    hasLines: true,
    totalPaisa: 100000,
    amounts: { cash: 60000, card: 40000 },
    enabledMethods: ENABLED,
    hasCustomer: false,
    creditAllowed: false,
    busy: false,
  };
  assert.equal(validateRailSplit({ ...base, busy: true }).ok, false);
  assert.equal(validateRailSplit({ ...base, hasLines: false }).ok, false);
  assert.equal(validateRailSplit({ ...base, totalPaisa: 0 }).ok, false);
  // Card typed but not switched on for this shop.
  const disabled = validateRailSplit({
    ...base,
    enabledMethods: ["cash", "udhaar"] as const,
  });
  assert.equal(disabled.ok, false);
  if (!disabled.ok) assert.match(disabled.error, /not switched on/);
});
