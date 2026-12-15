// Unit tests for the easy day-close figures
// (lib/retail-day-close-easy.ts): "Cash you should have" and the
// plain Short/Extra difference. Run:
// node --test lib/retail-day-close-easy.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cashDifference,
  cashYouShouldHavePaisa,
} from "./retail-day-close-easy.ts";

test("cash you should have: float + cash sale + received − expenses − safe drops", () => {
  assert.equal(
    cashYouShouldHavePaisa({
      floatPaisa: 500000, // Rs 5,000 float
      cashSalePaisa: 223000, // Rs 2,230 cash sale
      moneyReceivedPaisa: 40000, // Rs 400 khata payment received
      expensesPaisa: 15000, // Rs 150 expense
      safeDropsPaisa: 100000, // Rs 1,000 safe drop
    }),
    648000,
  );
});

test("cash you should have: empty day is just the float", () => {
  assert.equal(
    cashYouShouldHavePaisa({
      floatPaisa: 100000,
      cashSalePaisa: 0,
      moneyReceivedPaisa: 0,
      expensesPaisa: 0,
      safeDropsPaisa: 0,
    }),
    100000,
  );
});

test("cash you should have: can go negative when outflows pass the cash in", () => {
  assert.equal(
    cashYouShouldHavePaisa({
      floatPaisa: 0,
      cashSalePaisa: 10000,
      moneyReceivedPaisa: 0,
      expensesPaisa: 25000,
      safeDropsPaisa: 0,
    }),
    -15000,
  );
});

test("difference: exact count matches", () => {
  assert.deepEqual(cashDifference(648000, 648000), {
    kind: "match",
    diffPaisa: 0,
  });
});

test("difference: counted less than expected is SHORT by the gap", () => {
  assert.deepEqual(cashDifference(640000, 648000), {
    kind: "short",
    diffPaisa: 8000,
  });
});

test("difference: counted more than expected is EXTRA by the gap", () => {
  assert.deepEqual(cashDifference(650000, 648000), {
    kind: "extra",
    diffPaisa: 2000,
  });
});

import { cashSessionState, closeDisposition, counterSessionSaleRefusal } from "./retail-day-close-easy.ts";

test("(213) cash you should have subtracts supplier cash payments + bank deposits", () => {
  assert.equal(
    cashYouShouldHavePaisa({
      floatPaisa: 500000,
      cashSalePaisa: 223000,
      moneyReceivedPaisa: 40000,
      expensesPaisa: 15000,
      safeDropsPaisa: 100000,
      supplierPaymentsPaisa: 500000,
      bankDepositsPaisa: 48000,
    }),
    100000,
  );
});

test("(213) session state from the cash-count row", () => {
  assert.equal(cashSessionState(null), "not_open");
  assert.equal(cashSessionState({ counted_cash_paisa: null }), "open");
  assert.equal(cashSessionState({ counted_cash_paisa: 41000 }), "closed");
});

test("(213) close disposition splits counted into deposit + tomorrow float", () => {
  assert.deepEqual(closeDisposition(700000, 650000), {
    deposit_paisa: 650000,
    next_float_paisa: 50000,
  });
  assert.deepEqual(closeDisposition(700000, 0), {
    deposit_paisa: 0,
    next_float_paisa: 700000,
  });
  assert.ok("error" in closeDisposition(700000, 700001));
  assert.ok("error" in closeDisposition(700000, -1));
});

test("(audit Dec 15) counter sale refused unless session open, plain English", () => {
  assert.equal(counterSessionSaleRefusal("open", 1), null);
  assert.match(
    counterSessionSaleRefusal("not_open", 2) ?? "",
    /Counter 2 session is not open\. Open the session with the opening float first/,
  );
  assert.match(
    counterSessionSaleRefusal("closed", 1) ?? "",
    /Counter 1 session is closed for today\. Re-open the session first/,
  );
});
