// Cash+ / Cash- label pins (owner Dec 12, 2026: Cash+ green,
// Cash- red, on every cash movement in reports).
// Run: node --test lib/cash-flow-label.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  cashFlowLabel,
  cashFlowOfAmount,
  cashFlowOfJournalLine,
  isCashMethod,
} from "./cash-flow-label.ts";

test("cashFlowLabel: in is Cash+, out is Cash-", () => {
  assert.equal(cashFlowLabel("in"), "Cash+");
  assert.equal(cashFlowLabel("out"), "Cash-");
});

test("cashFlowOfAmount: positive in, negative out, zero none", () => {
  assert.equal(cashFlowOfAmount(50000), "in");
  assert.equal(cashFlowOfAmount(-50000), "out");
  assert.equal(cashFlowOfAmount(0), null);
});

test("isCashMethod: only the cash method is a cash leg", () => {
  assert.equal(isCashMethod("cash"), true);
  assert.equal(isCashMethod("bank_transfer"), false);
  assert.equal(isCashMethod("card"), false);
  assert.equal(isCashMethod("owner_pocket"), false);
  assert.equal(isCashMethod(null), false);
  assert.equal(isCashMethod(undefined), false);
});

test("cashFlowOfJournalLine: Cash head (1000) debit in, credit out; other heads none", () => {
  assert.equal(cashFlowOfJournalLine("1000", 50000, 0), "in");
  assert.equal(cashFlowOfJournalLine("1000", 0, 50000), "out");
  assert.equal(cashFlowOfJournalLine("1000", 0, 0), null);
  assert.equal(cashFlowOfJournalLine("1040", 50000, 0), null);
  assert.equal(cashFlowOfJournalLine("3000", 0, 50000), null);
});
