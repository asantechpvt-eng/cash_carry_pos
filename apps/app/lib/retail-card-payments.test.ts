import { test } from "node:test";
import assert from "node:assert/strict";
import {
  summarizeCardPayments,
  withRunningCardBalance,
  type CardPaymentEntry,
} from "./retail-card-payments.ts";

function entry(
  kind: CardPaymentEntry["kind"],
  amount_paisa: number,
  date = "2026-12-23",
): CardPaymentEntry {
  return {
    id: `${kind}-${amount_paisa}`,
    date,
    kind,
    description: kind,
    party_name: null,
    amount_paisa,
  };
}

test("card totals: received, paid and net stay apart from any bank figure", () => {
  const totals = summarizeCardPayments([
    entry("card_sale", 50000),
    entry("split_card_sale", 12000),
    entry("card_customer_receipt", 8000),
    entry("receiving_card", 3000),
    entry("card_supplier_payment", -20000),
    entry("card_expense_payment", -1500),
    entry("card_head_office_payment", -4000),
  ]);
  assert.equal(totals.received_paisa, 73000);
  assert.equal(totals.paid_paisa, 25500);
  assert.equal(totals.net_paisa, 47500);
  assert.equal(totals.entries, 7);
  const byKindSum = totals.by_kind.reduce((s, k) => s + k.amount_paisa, 0);
  assert.equal(byKindSum, totals.net_paisa);
});

test("running balance: last row ties to opening + net", () => {
  const rows = withRunningCardBalance(
    [
      entry("card_sale", 50000, "2026-12-22"),
      entry("card_supplier_payment", -20000, "2026-12-23"),
      entry("card_customer_receipt", 8000, "2026-12-23"),
    ],
    100000,
  );
  assert.deepEqual(
    rows.map((r) => r.balance_paisa),
    [150000, 130000, 138000],
  );
  const totals = summarizeCardPayments(rows);
  assert.equal(rows[rows.length - 1].balance_paisa, 100000 + totals.net_paisa);
});

test("empty range reads zero, never an error", () => {
  const totals = summarizeCardPayments([]);
  assert.equal(totals.received_paisa, 0);
  assert.equal(totals.paid_paisa, 0);
  assert.equal(totals.net_paisa, 0);
  assert.equal(totals.entries, 0);
  assert.deepEqual(withRunningCardBalance([], 2500), []);
});
