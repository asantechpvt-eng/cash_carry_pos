// Bank balance guard (owner Dec 23, 2026 — chaaron limits
// ek saath approved: drawer, Head Office, bank, credit
// limit). A bank payment may not exceed that bank's
// balance; the balance is the same in − out figure the
// bank screens show.
// Run: node --test --import ./test-loader.mjs lib/retail-bank-guard-dec23.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bankShortDecision, pickChannelBalance } from "./retail-bank-guard-store.ts";

test("payment over the bank balance is refused with the balance written", () => {
  assert.equal(
    bankShortDecision({
      amountPaisa: 5_000_001,
      balancePaisa: 5_000_000,
      bankName: "The bank account MEEZAN",
    }),
    "The bank account MEEZAN does not have this much money. Balance: Rs 50,000.",
  );
});

test("fits and exact fit pass; zero balance refuses any payment", () => {
  assert.equal(
    bankShortDecision({
      amountPaisa: 5_000_000,
      balancePaisa: 5_000_000,
      bankName: "The bank account MEEZAN",
    }),
    null,
  );
  assert.equal(
    bankShortDecision({
      amountPaisa: 100,
      balancePaisa: 0,
      bankName: "This bank",
    }),
    "This bank does not have this much money. Balance: Rs 0.",
  );
});

test("edit: old amount added back", () => {
  assert.equal(
    bankShortDecision({
      amountPaisa: 900_000,
      balancePaisa: 100_000,
      bankName: "This bank",
      alreadyCountedPaisa: 800_000,
    }),
    null,
  );
});

test("card guard reads the CARD channel row of the Card Bank, never its bank row (owner Dec 24: card expense par Balance Rs 0)", () => {
  // fetchBankBalances sorts "bank" before "card": the Card Bank
  // carries a Rs 0 bank-channel row ahead of its real card row.
  const balances = [
    { bank_id: "card-bank", bank_name: "Card Bank", channel: "bank" as const, balance_paisa: 0 },
    { bank_id: "card-bank", bank_name: "Card Bank", channel: "card" as const, balance_paisa: 1_386_700 },
    { bank_id: "meezan", bank_name: "MEEZAN", channel: "bank" as const, balance_paisa: 5_000_000 },
  ];
  const picked = pickChannelBalance(balances, "card-bank", "card");
  assert.equal(picked.balancePaisa, 1_386_700);
  assert.equal(
    bankShortDecision({
      amountPaisa: 100_000,
      balancePaisa: picked.balancePaisa,
      bankName: "The Card Bank",
    }),
    null,
  );
  // No bank named: the whole card channel counts, not only the
  // unassigned row.
  const channelTotal = pickChannelBalance(balances, null, "card");
  assert.equal(channelTotal.balancePaisa, 1_386_700);
  const bankTotal = pickChannelBalance(balances, null, "bank");
  assert.equal(bankTotal.balancePaisa, 5_000_000);
});

test("every bank money-out path carries the guard", () => {
  assert.match(
    readFileSync(
      "app/api/retail/ledgers/suppliers/[supplierId]/payments/route.ts",
      "utf8",
    ),
    /bankBalanceError/,
  );
  assert.match(
    readFileSync("lib/retail-expenses-store.ts", "utf8"),
    /bankBalanceError/,
  );
  assert.match(
    readFileSync("app/api/retail/expenses/[id]/route.ts", "utf8"),
    /bankBalanceError/,
  );
  assert.match(
    readFileSync("lib/retail-cash-movements-store.ts", "utf8"),
    /bank_insufficient/,
  );
});

test("day-close entries always carry a method (old rows read as Cash)", () => {
  for (const route of [
    "app/api/retail/day-close/route.ts",
    "app/api/retail/day-close/owner/route.ts",
  ]) {
    assert.match(
      readFileSync(route, "utf8"),
      /COALESCE\(m\.payment_method, 'cash'\)/,
    );
  }
});
