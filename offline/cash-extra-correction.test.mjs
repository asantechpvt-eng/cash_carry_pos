import test from "node:test";
import assert from "node:assert/strict";
import {
  DEC30_CASH_EXTRA as K,
  cashExtraProfitDiffs,
  cashExtraCountDiffs,
  classifyCashExtraState,
} from "./cash-extra-correction.mjs";

const goodProfit = {
  amount_paisa: K.amountPaisa,
  profit_date: K.profitDate,
  journal_entry_id: K.journalEntryId,
  source_cash_count_id: K.cashCountId,
  source: K.source,
};
const wrongCount = {
  counted_cash_paisa: K.amountPaisa,
  expected_cash_paisa: 0,
  variance_paisa: K.amountPaisa,
  next_float_paisa: K.amountPaisa,
};
const restatedCount = {
  counted_cash_paisa: 0,
  expected_cash_paisa: 0,
  variance_paisa: 0,
  next_float_paisa: 0,
};

test("the exact wrong record produces no diffs", () => {
  assert.deepEqual(cashExtraProfitDiffs(goodProfit), []);
  assert.deepEqual(cashExtraCountDiffs(wrongCount), []);
});

test("a differing profit field is named in the diffs", () => {
  const diffs = cashExtraProfitDiffs({ ...goodProfit, amount_paisa: 15000 });
  assert.equal(diffs.length, 1);
  assert.match(diffs[0], /amount_paisa/);
  assert.match(diffs[0], /15000/);
  assert.deepEqual(cashExtraProfitDiffs(null), ["manual profit row: missing"]);
});

test("a restated count no longer matches the wrong-close figures", () => {
  const diffs = cashExtraCountDiffs(restatedCount);
  assert.equal(diffs.length, 2);
  assert.match(diffs.join(" "), /counted_cash_paisa/);
  assert.match(diffs.join(" "), /variance_paisa/);
  assert.deepEqual(cashExtraCountDiffs(null), ["cash count row: missing"]);
});

test("state classification: pending / applied / absent / partial", () => {
  assert.equal(
    classifyCashExtraState({ profitPresent: true, reversalPresent: false, count: wrongCount }),
    "pending",
  );
  assert.equal(
    classifyCashExtraState({ profitPresent: false, reversalPresent: true, count: restatedCount }),
    "applied",
  );
  assert.equal(
    classifyCashExtraState({ profitPresent: false, reversalPresent: false, count: null }),
    "absent",
  );
  assert.equal(
    classifyCashExtraState({ profitPresent: false, reversalPresent: false, count: restatedCount }),
    "absent",
  );
  // Profit deleted by hand but no reversal and the count still
  // wrong: outside interference — hands off, report partial.
  assert.equal(
    classifyCashExtraState({ profitPresent: false, reversalPresent: false, count: wrongCount }),
    "partial",
  );
  // Reversal exists but the profit row is still there: partial.
  assert.equal(
    classifyCashExtraState({ profitPresent: true, reversalPresent: true, count: wrongCount }),
    "partial",
  );
});
