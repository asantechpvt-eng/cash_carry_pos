// node --test lib/retail-accounts.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  headBalancePaisa,
  nextFreeExpenseHeadCode,
  openingLineSides,
  parseHeadBody,
  parseVoucherBody,
  accountsRangeBounds,
  entryDisplay,
  toCsv,
} from "./retail-accounts.ts";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const TODAY = "2026-12-09";

test("voucher: balanced Dr=Cr parses, rupees convert to paisa", () => {
  const v = parseVoucherBody(
    {
      date: "2026-12-09",
      memo: "Rent paid",
      lines: [
        { accountId: A, debit: 5000 },
        { accountId: B, credit: "5,000" },
      ],
    },
    TODAY,
  );
  assert.ok(!("error" in v));
  if (!("error" in v)) {
    assert.equal(v.totalPaisa, 500000);
    assert.equal(v.lines[0].debitPaisa, 500000);
  }
});

test("voucher: unbalanced refused with plain message", () => {
  const v = parseVoucherBody(
    {
      lines: [
        { accountId: A, debit: 5000 },
        { accountId: B, credit: 4000 },
      ],
    },
    TODAY,
  );
  assert.ok("error" in v && /does not balance/.test(v.error));
});

test("voucher: one line, both-sides line, future date refused", () => {
  assert.ok(
    "error" in parseVoucherBody({ lines: [{ accountId: A, debit: 1 }] }, TODAY),
  );
  assert.ok(
    "error" in
      parseVoucherBody(
        {
          lines: [
            { accountId: A, debit: 1, credit: 1 },
            { accountId: B, credit: 1 },
          ],
        },
        TODAY,
      ),
  );
  assert.ok(
    "error" in
      parseVoucherBody(
        {
          date: "2026-12-10",
          lines: [
            { accountId: A, debit: 1 },
            { accountId: B, credit: 1 },
          ],
        },
        TODAY,
      ),
  );
});

test("head balance sign: asset/expense debit-normal, contra flips", () => {
  assert.equal(headBalancePaisa("asset", 1000, 300), 700);
  assert.equal(headBalancePaisa("expense", 1000, 300), 700);
  assert.equal(headBalancePaisa("liability", 300, 1000), 700);
  assert.equal(headBalancePaisa("income", 300, 1000), 700);
  assert.equal(headBalancePaisa("income", 1000, 300, true), 700);
});

test("head parse + opening sides", () => {  const h = parseHeadBody({
    code: "6100",
    name: "Transport",
    type: "expense",
    opening: 250,
  });
  assert.ok(!("error" in h));
  if (!("error" in h)) assert.equal(h.openingPaisa, 25000);
  assert.ok("error" in parseHeadBody({ code: "", name: "X", type: "asset" }));
  assert.ok(
    "error" in parseHeadBody({ code: "1", name: "X", type: "bogus" }),
  );
  assert.deepEqual(openingLineSides("asset", 500), {
    headDebit: 500,
    headCredit: 0,
  });
  assert.deepEqual(openingLineSides("liability", 500), {
    headDebit: 0,
    headCredit: 500,
  });
});

test("csv escapes commas and quotes", () => {
  const csv = toCsv(["Name", "Amount"], [['A, "B"', 100]]);
  assert.equal(csv, 'Name,Amount\n"A, ""B""",100');
});

// (owner Dec 9, 2026 ~19:37 PKT) date chips + clear entry source/method
test("accounts range bounds: today default chips exact", () => {
  assert.deepEqual(accountsRangeBounds("today", TODAY), { from: TODAY, to: TODAY });
  assert.deepEqual(accountsRangeBounds("yesterday", TODAY), { from: "2026-12-08", to: "2026-12-08" });
  assert.deepEqual(accountsRangeBounds("last-7-days", TODAY), { from: "2026-12-03", to: TODAY });
  assert.deepEqual(accountsRangeBounds("this-month", TODAY), { from: "2026-12-01", to: TODAY });
  assert.deepEqual(accountsRangeBounds("this-year", TODAY), { from: "2026-01-01", to: TODAY });
  assert.deepEqual(accountsRangeBounds("last-year", TODAY), { from: "2025-01-01", to: "2025-12-31" });
  assert.deepEqual(accountsRangeBounds("all-time", TODAY), { from: null, to: null });
  assert.deepEqual(
    accountsRangeBounds("custom", TODAY, { from: "2026-11-01", to: "2026-11-30" }),
    { from: "2026-11-01", to: "2026-11-30" },
  );
});

test("entry display: ledger source + method word, never bare Manual Voucher", () => {
  assert.deepEqual(
    entryDisplay("manual", "Supplier payment — al kareem cash carry (Bank Transfer — MEEZAN)", [{ account_code: "2010" }, { account_code: "1040" }]),
    { sourceLabel: "Supplier", methodLabel: "Bank Transfer — MEEZAN" },
  );
  // Older entry, memo has no suffix: method from the money head.
  assert.deepEqual(
    entryDisplay("manual", "Supplier payment — al kareem cash carry", [{ account_code: "2010" }, { account_code: "1010" }]),
    { sourceLabel: "Supplier", methodLabel: "Card" },
  );
  assert.deepEqual(
    entryDisplay("manual", "Customer payment received — Bilal (Cash)", [{ account_code: "1000" }, { account_code: "1100" }]),
    { sourceLabel: "Customer", methodLabel: "Cash" },
  );
  assert.equal(entryDisplay("manual", "Cash Extra", []).sourceLabel, "Shift Close");
  assert.equal(entryDisplay("manual", "Rent paid", []).sourceLabel, "Manual Voucher");
});

test("voucher: branchId + bankId parse, bad bankId refused (228)", () => {
  const v = parseVoucherBody(
    {
      branchId: A,
      bankId: B,
      lines: [
        { accountId: A, debit: 7777 },
        { accountId: B, credit: 7777 },
      ],
    },
    TODAY,
  );
  assert.ok(!("error" in v));
  if (!("error" in v)) {
    assert.equal(v.branchId, A);
    assert.equal(v.bankId, B);
    assert.equal(v.totalPaisa, 777700);
  }
  assert.ok(
    "error" in
      parseVoucherBody(
        {
          bankId: "not-a-uuid",
          lines: [
            { accountId: A, debit: 1 },
            { accountId: B, credit: 1 },
          ],
        },
        TODAY,
      ),
  );
});

// (owner Dec 12, 2026) Till Expense popup head-create failed 409:
// the popup only sees expense heads, so it asked for 6100 — taken
// on live by a liability head. Allocation must scan ALL codes.
test("next free expense head code skips taken codes of any type", () => {
  assert.equal(nextFreeExpenseHeadCode("6100", ["6100", "6101"]), "6102");
  assert.equal(nextFreeExpenseHeadCode("6100", []), "6100");
  assert.equal(
    nextFreeExpenseHeadCode("6100", ["5000", "6100", "612867"]),
    "6101",
  );
  assert.equal(nextFreeExpenseHeadCode("6100", ["6100", "6101", "6102"]), "6103");
  assert.equal(nextFreeExpenseHeadCode("5000", []), null);
  assert.equal(nextFreeExpenseHeadCode("7000", []), null);
  assert.equal(nextFreeExpenseHeadCode("abc", []), null);
});

// Account Heads removed (owner Dec 13, 2026; audit Dec 18): the
// API must not create/rename heads behind the removed UI. GET
// stays — the Account Transactions voucher modal reads heads +
// branches from it. Expense categories live on the Expense tab.
test("heads API: create/rename blocked 410, GET kept for voucher modal", async () => {
  const { readFileSync } = await import("node:fs");
  const route = readFileSync(
    new URL("../app/api/retail/accounts/heads/route.ts", import.meta.url),
    "utf8",
  );
  const byId = readFileSync(
    new URL("../app/api/retail/accounts/heads/[id]/route.ts", import.meta.url),
    "utf8",
  );
  assert.ok(route.includes("export async function GET"));
  assert.ok(route.includes("fetchAccountHeads"));
  assert.ok(!route.includes("createAccountHead"));
  assert.match(route, /status: 410/);
  assert.ok(!byId.includes("updateAccountHead"));
  assert.match(byId, /status: 410/);
});
