// Unit tests for the bank master duplicate guard
// (lib/retail-banks.ts). Owner Dec 9: "yaha 2 jga meezan ku likha
// araha h" — "MEEZAN" and "MEEZAN BANK" showed as two banks; they
// are the same bank and the duplicate must never be created again.
// Run: node --test lib/retail-banks.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { bankNameKey, findBankNameClash } from "./retail-banks.ts";

test("bankNameKey: trailing Bank word, case and spacing ignored", () => {
  assert.equal(bankNameKey("MEEZAN"), "meezan");
  assert.equal(bankNameKey("MEEZAN BANK"), "meezan");
  assert.equal(bankNameKey("  Meezan   Bank "), "meezan");
  assert.equal(bankNameKey("meezan-bank"), "meezan");
  assert.equal(bankNameKey("Card Bank"), "card");
  assert.equal(bankNameKey("Bank"), "bank");
  assert.equal(bankNameKey("Bank Alfalah"), "bank alfalah");
});

test("findBankNameClash: MEEZAN BANK clashes with MEEZAN", () => {
  const banks = [
    { id: "1", name: "MEEZAN" },
    { id: "2", name: "Card Bank" },
  ];
  assert.equal(findBankNameClash(banks, "MEEZAN BANK")?.id, "1");
  assert.equal(findBankNameClash(banks, "meezan")?.id, "1");
  assert.equal(findBankNameClash(banks, "Card")?.id, "2");
  assert.equal(findBankNameClash(banks, "HBL"), null);
  assert.equal(findBankNameClash(banks, "HBL Bank"), null);
  // Renaming a bank to its own name (or its Bank-suffix twin) is fine.
  assert.equal(findBankNameClash(banks, "MEEZAN BANK", "1"), null);
});
