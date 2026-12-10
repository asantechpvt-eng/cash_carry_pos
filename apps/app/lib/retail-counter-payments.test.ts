// Unit tests for the counter tenders
// (lib/retail-counter-payments.ts): cash, bank transfer, cash on
// delivery and udhaar are always on, card / JazzCash / EasyPaisa
// follow their (default-OFF) toggles; udhaar is the credit method
// under its counter name; only cash takes an amount given.
// Run: node --test lib/retail-counter-payments.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canCompleteWithTender,
  canPutOnCredit,
  canUseTender,
  counterTenderTakesGiven,
  bankIdForTender,
  cardBankId,
  defaultBankId,
  tenderCompletesDirectlyOnEnd,
  tenderCompletesDirectlyOnEndInView,
  counterTenderToSaleMethod,
  disabledCounterTenders,
  enabledCounterTenders,
  isCounterTenderEnabled,
  putOnCreditDisabledReason,
  refusedCreditPickBlocksPay,
  resolveCheckoutPreselect,
  resolveResumeTender,
} from "./retail-counter-payments.ts";

const OFF = {
  retail_card_payments_enabled: false,
  retail_jazzcash_enabled: false,
  retail_easypaisa_enabled: false,
};
const ALL_ON = {
  retail_card_payments_enabled: true,
  retail_jazzcash_enabled: true,
  retail_easypaisa_enabled: true,
};

test("tenders: cash and udhaar are always enabled, the rest follow their toggles", () => {
  assert.equal(isCounterTenderEnabled("cash", OFF), true);
  assert.equal(isCounterTenderEnabled("udhaar", OFF), true);
  // Xona's Bank Transfer and Cash on Delivery (145) need no
  // integration, so they are always on like cash — never gated.
  assert.equal(isCounterTenderEnabled("bank_transfer", OFF), true);
  assert.equal(isCounterTenderEnabled("cash_on_delivery", OFF), true);
  assert.equal(isCounterTenderEnabled("card", OFF), false);
  assert.equal(isCounterTenderEnabled("jazzcash", OFF), false);
  assert.equal(isCounterTenderEnabled("easypaisa", OFF), false);
  assert.deepEqual(enabledCounterTenders(OFF), ["cash", "bank_transfer", "cash_on_delivery", "udhaar"]);
  assert.deepEqual(disabledCounterTenders(OFF), ["card", "jazzcash", "easypaisa"]);
  assert.deepEqual(enabledCounterTenders(ALL_ON), [
    "cash",
    "bank_transfer",
    "cash_on_delivery",
    "card",
    "jazzcash",
    "easypaisa",
    "udhaar",
  ]);
});

test("tenders: udhaar is stored as credit, every other tender as itself", () => {
  assert.equal(counterTenderToSaleMethod("udhaar"), "credit");
  assert.equal(counterTenderToSaleMethod("cash"), "cash");
  assert.equal(counterTenderToSaleMethod("card"), "card");
  assert.equal(counterTenderToSaleMethod("jazzcash"), "jazzcash");
  assert.equal(counterTenderToSaleMethod("easypaisa"), "easypaisa");
  assert.equal(counterTenderToSaleMethod("bank_transfer"), "bank_transfer");
  assert.equal(counterTenderToSaleMethod("cash_on_delivery"), "cash_on_delivery");
});

test("tenders: only cash takes an amount given", () => {
  assert.equal(counterTenderTakesGiven("cash"), true);
  assert.equal(counterTenderTakesGiven("card"), false);
  assert.equal(counterTenderTakesGiven("jazzcash"), false);
  assert.equal(counterTenderTakesGiven("easypaisa"), false);
  assert.equal(counterTenderTakesGiven("bank_transfer"), false);
  assert.equal(counterTenderTakesGiven("cash_on_delivery"), false);
  assert.equal(counterTenderTakesGiven("udhaar"), false);
});

test("tenders: completion rules — cash needs the given to cover the total, udhaar needs a customer", () => {
  const base = { hasLines: true, totalPaisa: 10000, busy: false };
  assert.equal(
    canCompleteWithTender({ ...base, tender: "cash", givenPaisa: 9999, hasCustomer: false }),
    false,
  );
  assert.equal(
    canCompleteWithTender({ ...base, tender: "cash", givenPaisa: 10000, hasCustomer: false }),
    true,
  );
  assert.equal(
    canCompleteWithTender({ ...base, tender: "cash", givenPaisa: null, hasCustomer: false }),
    false,
  );
  assert.equal(
    canCompleteWithTender({ ...base, tender: "card", givenPaisa: null, hasCustomer: false }),
    true,
  );
  assert.equal(
    canCompleteWithTender({ ...base, tender: "jazzcash", givenPaisa: null, hasCustomer: false }),
    true,
  );
  // Bank Transfer and Cash on Delivery charge exactly the total.
  assert.equal(
    canCompleteWithTender({ ...base, tender: "bank_transfer", givenPaisa: null, hasCustomer: false }),
    true,
  );
  assert.equal(
    canCompleteWithTender({ ...base, tender: "cash_on_delivery", givenPaisa: null, hasCustomer: false }),
    true,
  );
  assert.equal(
    canCompleteWithTender({ ...base, tender: "udhaar", givenPaisa: null, hasCustomer: false }),
    false,
  );
  assert.equal(
    canCompleteWithTender({ ...base, tender: "udhaar", givenPaisa: null, hasCustomer: true }),
    true,
  );
  assert.equal(
    canCompleteWithTender({ ...base, hasLines: false, tender: "card", givenPaisa: null, hasCustomer: false }),
    false,
  );
  assert.equal(
    canCompleteWithTender({ ...base, busy: true, tender: "card", givenPaisa: null, hasCustomer: false }),
    false,
  );
});

// Classic rail tender chips (Nov 18 2026, batch (a)): udhaar needs
// a customer, every other tender is always pickable.
test("tenders: udhaar chip needs a customer attached, the rest never do", () => {
  assert.equal(canUseTender("udhaar", { hasCustomer: false }), false);
  assert.equal(canUseTender("udhaar", { hasCustomer: true }), true);
  for (const t of ["cash", "card", "jazzcash", "easypaisa", "bank_transfer", "cash_on_delivery"] as const) {
    assert.equal(canUseTender(t, { hasCustomer: false }), true);
    assert.equal(canUseTender(t, { hasCustomer: true }), true);
  }
});

// Classic rail tender chips (batch (a)): a held bill resumes with
// its own tender, unless it was switched off (cash fallback) or
// Udhaar (cash — the caller pairs it with Payment Status UNPAID).
test("tenders: held-bill resume restores the held tender, with the cash fallbacks", () => {
  const offered = ["cash", "bank_transfer", "cash_on_delivery", "udhaar"] as const;
  assert.equal(resolveResumeTender("bank_transfer", offered), "bank_transfer");
  assert.equal(resolveResumeTender("cash", offered), "cash");
  // Card was switched off since the bill was held: cash, not card.
  assert.equal(resolveResumeTender("card", offered), "cash");
  // Udhaar resumes as cash + UNPAID (the caller sets the status).
  assert.equal(resolveResumeTender("udhaar", offered), "cash");
  // An old held bill with no tender resumes as cash.
  assert.equal(resolveResumeTender(undefined, offered), "cash");
});

// Checkout modal pre-select (batch (a)): the modal opens on the
// rail's selected tender; an Udhaar pick opens with Payment Status
// UNPAID (the credit path) instead of the dead PAID + udhaar
// combination the old Sale Type dropdown left behind.
test("tenders: modal pre-select follows the rail chip, Udhaar opens as UNPAID", () => {
  assert.deepEqual(
    resolveCheckoutPreselect({ railTender: "cash", hasCustomer: false }),
    { method: "cash", paymentStatus: "paid" },
  );
  assert.deepEqual(
    resolveCheckoutPreselect({ railTender: "card", hasCustomer: true }),
    { method: "card", paymentStatus: "paid" },
  );
  assert.deepEqual(
    resolveCheckoutPreselect({ railTender: "bank_transfer", hasCustomer: true }),
    { method: "bank_transfer", paymentStatus: "paid" },
  );
  assert.deepEqual(
    resolveCheckoutPreselect({ railTender: "udhaar", hasCustomer: true }),
    { method: "udhaar", paymentStatus: "unpaid" },
  );
  // No customer, no Udhaar pre-select: the chip is disabled there.
  assert.deepEqual(
    resolveCheckoutPreselect({ railTender: "udhaar", hasCustomer: false }),
    { method: "udhaar", paymentStatus: "paid" },
  );
});

// Pay-on-credit rule (batch (b), KKR `04ed3851` R58; reshaped
// Nov 30 — no separate button, Pay itself carries credit when
// the Credit mode is selected): allowed only with a bill in
// progress, a customer attached and a credit line (limit > 0).
// The rule deliberately does NOT gate on outstanding vs limit: an
// over-limit bill stays allowed so Pay can reach the server's
// 409 and the supervisor-PIN box — the PIN-gated over-limit flow,
// never bypassed. A zero limit is different: the server refuses
// outright and no PIN can override it, so Pay-credit stays off.
test("put on credit: enabled for a credit-ready customer, disabled with a plain reason otherwise", () => {
  const ready = {
    hasLines: true,
    hasCustomer: true,
    creditLimitPaisa: 5_000_000,
    tender: "cash" as const,
    busy: false,
    creditAllowed: true,
  };
  assert.equal(canPutOnCredit(ready), true);
  assert.equal(putOnCreditDisabledReason(ready), null);
  // Any pay-now tender offers the button, not just cash/card:
  // retail has six of them, and the button is the alternative to
  // whichever one is selected.
  assert.equal(
    canPutOnCredit({ ...ready, tender: "card" }),
    true,
  );
  assert.equal(
    canPutOnCredit({ ...ready, tender: "bank_transfer" }),
    true,
  );
  // No lines: nothing to put on credit.
  assert.equal(
    putOnCreditDisabledReason({ ...ready, hasLines: false }),
    "Add at least one item to the bill first.",
  );
  assert.equal(canPutOnCredit({ ...ready, hasLines: false }), false);
  // (Dec 3, Candela per-bill ticks) The bill's Allowed tick OFF
  // blocks the credit path before any customer/limit check —
  // even a credit-ready customer cannot be put on credit while
  // the bill's own tick is off.
  assert.equal(
    putOnCreditDisabledReason({ ...ready, creditAllowed: false }),
    "Credit is not allowed on this bill — tick Allowed first.",
  );
  assert.equal(canPutOnCredit({ ...ready, creditAllowed: false }), false);
  // No customer: credit needs one (retail-sale.ts:505).
  assert.equal(
    putOnCreditDisabledReason({ ...ready, hasCustomer: false }),
    "Attach a customer to put this bill on credit.",
  );
  // No credit line (limit 0): the server refuses outright and a
  // PIN cannot override it — the button never offers the tap.
  assert.equal(
    putOnCreditDisabledReason({ ...ready, creditLimitPaisa: 0 }),
    "This customer has no credit limit set. Set a credit limit in the Customer Ledger before selling on credit.",
  );
  assert.equal(
    canPutOnCredit({ ...ready, creditLimitPaisa: 0 }),
    false,
  );
  // (Nov 30) On Udhaar: Pay IS the credit action now — allowed.
  assert.equal(
    putOnCreditDisabledReason({ ...ready, tender: "udhaar" }),
    null,
  );
  assert.equal(
    canPutOnCredit({ ...ready, tender: "udhaar" }),
    true,
  );
  // A sale already completing must not double-fire.
  assert.equal(
    putOnCreditDisabledReason({ ...ready, busy: true }),
    "Please wait — the sale is already being completed.",
  );
});

test("refused Credit pick blocks the next non-credit pay (audit fix Dec 6)", () => {
  // The audit repro: Allowed OFF → Credit pick refused → End must
  // NOT complete the bill as cash.
  assert.equal(
    refusedCreditPickBlocksPay({
      creditPickRefused: true,
      creditAllowed: false,
      paymentStatus: "paid",
    }),
    true,
  );
  assert.equal(
    refusedCreditPickBlocksPay({
      creditPickRefused: true,
      creditAllowed: false,
      paymentStatus: "partial",
    }),
    true,
  );
  // No refused pick → pay proceeds as always.
  assert.equal(
    refusedCreditPickBlocksPay({
      creditPickRefused: false,
      creditAllowed: false,
      paymentStatus: "paid",
    }),
    false,
  );
  // Allowed ticked ON after the refusal → credit path is open.
  assert.equal(
    refusedCreditPickBlocksPay({
      creditPickRefused: true,
      creditAllowed: true,
      paymentStatus: "paid",
    }),
    false,
  );
  // A completion that IS a credit sale (UNPAID) is refused by the
  // tick's own gate, never by this one.
  assert.equal(
    refusedCreditPickBlocksPay({
      creditPickRefused: true,
      creditAllowed: false,
      paymentStatus: "unpaid",
    }),
    false,
  );
});

// (Dec 9, 2026 — owner: "Bank select pr popup araha wo ni ana
// chahye end sy end ho jay jasy bakio py hota") Bank Transfer
// completes on End with no popup, posting silently to the shop's
// default bank.
test("defaultBankId: first active bank wins, none active = unassigned", () => {
  assert.equal(defaultBankId([]), null);
  assert.equal(
    defaultBankId([{ id: "b1", is_active: false }]),
    null,
  );
  assert.equal(
    defaultBankId([
      { id: "old", is_active: false },
      { id: "meezan", is_active: true },
      { id: "hbl", is_active: true },
    ]),
    "meezan",
  );
});

test("tenderCompletesDirectlyOnEnd: exact-charge tenders only", () => {
  for (const t of [
    "bank_transfer",
    "card",
    "jazzcash",
    "easypaisa",
    "cash_on_delivery",
  ] as const) {
    assert.equal(tenderCompletesDirectlyOnEnd(t), true, t);
  }
  // Cash keeps its short-tender modal path; Credit its own path.
  assert.equal(tenderCompletesDirectlyOnEnd("cash"), false);
  assert.equal(tenderCompletesDirectlyOnEnd("udhaar"), false);
});

// (218, owner Dec 9) Card posts to the separate Card Bank; bank
// transfer to the shop bank — the Card Bank is never the transfer
// default even though "Card Bank" sorts before "MEEZAN".
test("card bank: card tender -> Card Bank, transfer -> shop bank", () => {
  const banks = [
    { id: "cardbank", is_active: true, is_card_bank: true },
    { id: "meezan", is_active: true },
  ];
  assert.equal(cardBankId(banks), "cardbank");
  assert.equal(defaultBankId(banks), "meezan");
  assert.equal(bankIdForTender("card", banks), "cardbank");
  assert.equal(bankIdForTender("bank_transfer", banks), "meezan");
  assert.equal(bankIdForTender("cash", banks), null);
});

// (Dec 10, 2026 full-sweep fix) Owner rule: Bank/Card End par
// popup nahi — both complete direct in Classic AND Cards; the
// other exact-charge tenders stay Classic-direct / Cards-modal.
test("tenderCompletesDirectlyOnEndInView: Bank+Card direct in both views", () => {
  for (const classic of [true, false]) {
    assert.equal(tenderCompletesDirectlyOnEndInView("bank_transfer", classic), true);
    assert.equal(tenderCompletesDirectlyOnEndInView("card", classic), true);
    assert.equal(tenderCompletesDirectlyOnEndInView("cash", classic), false);
    assert.equal(tenderCompletesDirectlyOnEndInView("udhaar", classic), false);
  }
  for (const t of ["jazzcash", "easypaisa", "cash_on_delivery"] as const) {
    assert.equal(tenderCompletesDirectlyOnEndInView(t, true), true, t);
    assert.equal(tenderCompletesDirectlyOnEndInView(t, false), false, t);
  }
});
