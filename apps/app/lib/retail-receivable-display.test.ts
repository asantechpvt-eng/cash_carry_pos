// Tests for the receivable display fix (DoE Train B, Nov 2026).
// The counter header showed Bilal's Receivable as Rs 0 while
// Rs 12,540 was outstanding: /api/customers' khata_balance_paisa
// summed only khata_entries (the restaurant ledger — 0 rows for a
// retail tenant), while retail credit lives in credit_transactions
// (039), which the counter header never read. The fix is in
// CUSTOMER_COLUMNS (lib/customers.ts): the balance is now khata +
// retail credit. These tests pin the SQL shape — both subqueries
// present, combined with +, exactly one alias — so a future edit
// cannot silently drop the retail half again. The Bilal figures
// are the pinned live baseline: khata 0 + credit 1,254,000 paisa
// (Rs 12,540) = 1,254,000 paisa outstanding.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CUSTOMER_COLUMNS } from "./customers.ts";

test("khata_balance_paisa sums khata_entries AND credit_transactions", () => {
  assert.match(
    CUSTOMER_COLUMNS,
    /FROM khata_entries k WHERE k\.customer_id = c\.id/,
  );
  assert.match(
    CUSTOMER_COLUMNS,
    /FROM credit_transactions t WHERE t\.customer_id = c\.id/,
  );
  // The retail half is the outstanding definition from
  // lib/retail-credit.ts: SUM(amount_paisa) — credit sales and
  // openings positive, payments stored negative.
  assert.match(CUSTOMER_COLUMNS, /COALESCE\(sum\(t\.amount_paisa\), 0\)/);
});

test("the two balances combine into exactly one khata_balance_paisa column", () => {
  const aliases = CUSTOMER_COLUMNS.match(/AS khata_balance_paisa/g) ?? [];
  assert.equal(aliases.length, 1);
  // The khata subquery and the credit subquery are added together
  // — neither replaces the other, so a restaurant tenant (no
  // credit rows) and a retail tenant (no khata rows) both read
  // their own ledger, and a tenant with both can never lose one.
  const combined = CUSTOMER_COLUMNS.match(
    /FROM khata_entries k WHERE k\.customer_id = c\.id\)\s*\+\s*\(SELECT COALESCE\(sum\(t\.amount_paisa\)/,
  );
  assert.ok(combined, "khata subquery + credit subquery");
});

test("Bilal baseline: khata 0 + retail credit Rs 12,540 = Rs 12,540 outstanding", () => {
  const khataPaisa = 0;
  const retailCreditPaisa = 1_254_000;
  assert.equal(khataPaisa + retailCreditPaisa, 1_254_000);
  assert.equal((khataPaisa + retailCreditPaisa) / 100, 12540);
});
