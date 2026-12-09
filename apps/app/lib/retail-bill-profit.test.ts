import assert from "node:assert/strict";
import { test } from "node:test";
import {
  billProfitPaymentLabel,
  billProfitStatusLabel,
  isBillProfitSort,
  marginPercent,
  shapeBillProfitRow,
  summarizeBillProfitTotals,
  type BillProfitInput,
} from "./retail-bill-profit.ts";

function input(over: Partial<BillProfitInput> = {}): BillProfitInput {
  return {
    sale_id: "11111111-2222-3333-4444-555555555555",
    created_at: "2026-12-09T10:00:00.000Z",
    status: "completed",
    payment_method: "cash",
    payment_status: "paid",
    customer_name: null,
    cashier_name: "Usman",
    branch_name: "Branch 1",
    items_count: 2,
    units: 3,
    gross_paisa: 330000,
    item_discount_paisa: 33000,
    discount_paisa: 33000,
    returns_paisa: 0,
    cogs_paisa: 200000,
    cogs_returned_paisa: 0,
    ...over,
  };
}

test("gross profit = net sale after every discount, minus batch COGS", () => {
  const row = shapeBillProfitRow(input(), "11111111");
  assert.equal(row.net_sale_paisa, 297000);
  assert.equal(row.net_cogs_paisa, 200000);
  assert.equal(row.gross_profit_paisa, 97000);
  assert.equal(row.margin_percent, 32.7);
  assert.equal(row.receipt_discount_paisa, 0);
  assert.equal(row.payment_label, "Cash");
  assert.equal(row.status_label, "Paid");
});

test("receipt discount is the header discount beyond the line saving", () => {
  const row = shapeBillProfitRow(
    input({ gross_paisa: 165000, item_discount_paisa: 0, discount_paisa: 1000, cogs_paisa: 100000 }),
    "11111111",
  );
  assert.equal(row.receipt_discount_paisa, 1000);
  assert.equal(row.net_sale_paisa, 164000);
  assert.equal(row.gross_profit_paisa, 64000);
});

test("a return reduces net sale and COGS together", () => {
  const row = shapeBillProfitRow(
    input({ returns_paisa: 29700, cogs_returned_paisa: 20000 }),
    "11111111",
  );
  assert.equal(row.net_sale_paisa, 267300);
  assert.equal(row.net_cogs_paisa, 180000);
  assert.equal(row.gross_profit_paisa, 87300);
  assert.equal(row.return_adjusted, true);
  assert.equal(row.status_label, "Paid · Return");
});

test("loss-making bill shows negative profit and margin", () => {
  const row = shapeBillProfitRow(
    input({ gross_paisa: 10000, item_discount_paisa: 0, discount_paisa: 0, cogs_paisa: 12000 }),
    "11111111",
  );
  assert.equal(row.gross_profit_paisa, -2000);
  assert.equal(row.margin_percent, -20);
});

test("margin is null when nothing was sold net", () => {
  assert.equal(marginPercent(0, 0), null);
  assert.equal(marginPercent(-500, -1000), null);
  assert.equal(marginPercent(2500, 10000), 25);
});

test("totals tie to rows and never count a void bill", () => {
  const a = shapeBillProfitRow(input(), "AAAAAAAA");
  const b = shapeBillProfitRow(
    input({ gross_paisa: 50000, item_discount_paisa: 0, discount_paisa: 5000, cogs_paisa: 30000 }),
    "BBBBBBBB",
  );
  const voided = shapeBillProfitRow(input({ status: "void" }), "CCCCCCCC");
  const totals = summarizeBillProfitTotals([a, b, voided]);
  assert.equal(totals.bills, 2);
  assert.equal(totals.net_sale_paisa, 297000 + 45000);
  assert.equal(totals.gross_profit_paisa, 97000 + 15000);
  assert.equal(totals.margin_percent, marginPercent(112000, 342000));
});

test("payment and status labels cover bank, split and credit due", () => {
  assert.equal(billProfitPaymentLabel("bank_transfer"), "Bank");
  assert.equal(billProfitPaymentLabel("split"), "Split");
  assert.equal(billProfitPaymentLabel("credit"), "Credit");
  assert.equal(
    billProfitStatusLabel({ status: "completed", payment_status: "unpaid", returns_paisa: 0 }),
    "Credit Due",
  );
  assert.equal(
    billProfitStatusLabel({ status: "void", payment_status: "paid", returns_paisa: 0 }),
    "Void",
  );
});

test("sort whitelist", () => {
  assert.equal(isBillProfitSort("profit_desc"), true);
  assert.equal(isBillProfitSort("margin_asc"), true);
  assert.equal(isBillProfitSort("DROP TABLE"), false);
  assert.equal(isBillProfitSort(null), false);
});
