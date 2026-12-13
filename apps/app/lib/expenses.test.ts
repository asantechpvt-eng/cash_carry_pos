// Unit tests for the shared expense journal rules
// (lib/expenses.ts): the credit account a repost (edit) uses.
// Run: node --test lib/expenses.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { expenseCreditCode } from "./expenses.ts";

// (Dec 12, 2026: expense page premium — Edit with reversal.)
// A card expense edited on the Expenses page used to repost
// against Cash (1000); the Card Bank never got its money back.
// The repost must credit the method's own account: Cash 1000 /
// Card Clearing 1010 / Bank 1040 / Owner's Equity 3000
// (Head Office) — the same four codes the create path posts.
test("repost credit codes match the create path, per method", () => {
  assert.equal(expenseCreditCode("cash"), "1000");
  assert.equal(expenseCreditCode("card"), "1010");
  assert.equal(expenseCreditCode("bank"), "1040");
  assert.equal(expenseCreditCode("h_office"), "3000");
});

test("an unknown method reposts against Cash, never crashes", () => {
  assert.equal(expenseCreditCode("owner_pocket"), "1000");
  assert.equal(expenseCreditCode(""), "1000");
});
