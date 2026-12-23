// Head Office layout (owner Dec 23, 2026): scroll bar theek,
// ledger Customer/Supplier wala Debit/Credit style, aur font
// size adjust karne ka view option. Source pins so the layout
// cannot silently drift back to the Received/Paid Out columns.
// Run: node --test --import ./test-loader.mjs lib/retail-h-office-layout-dec23.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync("app/retail/h-office/HOfficeApp.tsx", "utf8");

test("ledger table reads Date | Description | Debit | Credit | Balance", () => {
  assert.match(src, />Date</);
  assert.match(src, />Description</);
  assert.match(src, />Debit</);
  assert.match(src, />Credit</);
  assert.match(src, />Balance</);
  assert.doesNotMatch(src, />Received<\/th>/);
  assert.doesNotMatch(src, />Paid Out<\/th>/);
});

test("amounts use the shared ledger Debit/Credit figures", () => {
  assert.match(src, /LedgerDebitCreditAmount side="debit"/);
  assert.match(src, /LedgerDebitCreditAmount side="credit"/);
  assert.match(src, /At Head Office/);
});

test("font size view option: Small Normal Large, kept on this PC", () => {
  assert.match(src, /aria-label="Ledger font size"/);
  assert.match(src, /"Small"/);
  assert.match(src, /"Normal"/);
  assert.match(src, /"Large"/);
  assert.match(src, /ho-ledger-font-size/);
  assert.match(src, /localStorage\.setItem\(FONT_STORAGE_KEY, id\)/);
});

test("scroll: ledger and account list scroll inside their own panels", () => {
  assert.match(src, /max-h-\[62vh\] overflow-y-auto/);
  assert.match(src, /max-h-\[62vh\] space-y-2 overflow-y-auto/);
  assert.match(src, /sticky top-0 z-10/);
});

test("CSV export carries the same Debit/Credit columns", () => {
  assert.match(src, /Date,Description,Method,Debit \(Rs\),Credit \(Rs\),Balance \(Rs\)/);
});
