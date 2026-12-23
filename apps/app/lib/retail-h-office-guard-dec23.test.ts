// Head Office balance guard (owner Dec 23, 2026): the
// Waqas account showed balance −Rs 1,500 (Paid Out
// Rs 51,500, Received Rs 0). A Head Office account may
// never go minus — every money-out path (expense paid
// from Head Office, Receiving of Head Office type, page
// Pay Cash) is refused past the account balance. This
// supersedes the older over-balance-allowed rule.
// Run: node --test --import ./test-loader.mjs lib/retail-h-office-guard-dec23.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hOfficeShortDecision } from "./retail-h-office-store.ts";

test("Waqas figures: balance already −Rs 1,500 refuses any Paid Out", () => {
  assert.equal(
    hOfficeShortDecision({ amountPaisa: 100, balancePaisa: -150_000 }),
    "This Head Office account does not have this much money. Balance: Rs 0.",
  );
});

test("fits and exact fit pass, one paisa over is refused", () => {
  assert.equal(
    hOfficeShortDecision({ amountPaisa: 5_000_000, balancePaisa: 5_000_000 }),
    null,
  );
  assert.equal(
    hOfficeShortDecision({ amountPaisa: 5_000_001, balancePaisa: 5_000_000 }),
    "This Head Office account does not have this much money. Balance: Rs 50,000.",
  );
});

test("edit: the old amount already inside paid-out is added back", () => {
  assert.equal(
    hOfficeShortDecision({
      amountPaisa: 5_100_000,
      balancePaisa: 0,
      alreadyCountedPaisa: 5_100_000,
    }),
    null,
  );
  assert.equal(
    hOfficeShortDecision({
      amountPaisa: 5_100_001,
      balancePaisa: 0,
      alreadyCountedPaisa: 5_100_000,
    }),
    "This Head Office account does not have this much money. Balance: Rs 51,000.",
  );
});

test("every Head Office money-out path carries the guard", () => {
  assert.match(
    readFileSync("lib/retail-expenses-store.ts", "utf8"),
    /hOfficeBalanceError/,
  );
  assert.match(
    readFileSync("app/api/retail/expenses/[id]/route.ts", "utf8"),
    /hOfficeBalanceError/,
  );
  const movements = readFileSync("lib/retail-cash-movements-store.ts", "utf8");
  assert.match(movements, /h_office_insufficient/);
  const route = readFileSync("app/api/retail/cash/movements/route.ts", "utf8");
  assert.match(route, /This Head Office account does not have this much money/);
});
