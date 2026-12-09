// node --test lib/retail-accounts.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  headBalancePaisa,
  openingLineSides,
  parseHeadBody,
  parseVoucherBody,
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

test("head parse + opening sides", () => {
  const h = parseHeadBody({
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
