// Unit tests for the retail Reports C7 core
// (lib/retail-reports-c7.ts, Candela C7): bank-deposit summary ties,
// customer receipts running balance, supplier payments tie, daily
// cash position arithmetic, product profit/margin ties, and the
// exact bill-discount allocator.
// Run: node --test lib/retail-reports-c7.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  allocateBillDiscount,
  buildCashPosition,
  summarizeBankDeposits,
  summarizeCustomerReceipts,
  summarizeCustomerSales,
  summarizeProductProfit,
  formatAuditDetails,
  summarizeSupplierPayments,
  UNASSIGNED_DEPOSIT_LABEL,
} from "./retail-reports-c7.ts";

test("A-21 deposits: day totals, bank totals and grand total all agree", () => {
  const s = summarizeBankDeposits([
    { date: "2026-11-20", bank_id: "b1", bank_name: "HBL", amount_paisa: 100_000 },
    { date: "2026-11-20", bank_id: "b1", bank_name: "HBL", amount_paisa: 50_000 },
    { date: "2026-11-20", bank_id: null, bank_name: null, amount_paisa: 25_000 },
    { date: "2026-11-21", bank_id: "b2", bank_name: "UBL", amount_paisa: 75_000 },
  ]);
  assert.equal(s.grand_total_paisa, 250_000);
  assert.equal(s.grand_deposits, 4);
  assert.equal(s.by_day.length, 2);
  assert.equal(s.by_day[0].day_total_paisa, 175_000);
  assert.equal(s.by_day[0].day_deposits, 3);
  assert.equal(s.by_day[1].day_total_paisa, 75_000);
  const hbl = s.by_bank.find((b) => b.bank_name === "HBL")!;
  assert.equal(hbl.amount_paisa, 150_000);
  assert.equal(hbl.deposits, 2);
  const unassigned = s.by_bank.find((b) => b.bank_name === UNASSIGNED_DEPOSIT_LABEL)!;
  assert.equal(unassigned.amount_paisa, 25_000);
  // Σ day totals == Σ bank totals == grand total.
  assert.equal(s.by_day.reduce((x, d) => x + d.day_total_paisa, 0), s.grand_total_paisa);
  assert.equal(s.by_bank.reduce((x, b) => x + b.amount_paisa, 0), s.grand_total_paisa);
});

test("A-21 deposits: empty range is zero everywhere", () => {
  const s = summarizeBankDeposits([]);
  assert.deepEqual(s, { by_day: [], by_bank: [], card_total_paisa: 0, bank_total_paisa: 0, grand_total_paisa: 0, grand_deposits: 0 });
});

test("A-21 mixed sources: bank bill + split bank part + drawer deposit tie to one total", () => {
  // Owner Dec 8, 2026: bank-paid bills and the bank leg of split
  // bills were missing — only drawer deposits showed. The store
  // now unions all three; the summary must tie across sources.
  const s = summarizeBankDeposits([
    { date: "2026-12-08", bank_id: "meezan", bank_name: "MEEZAN", amount_paisa: 103_000 }, // bank bill
    { date: "2026-12-08", bank_id: "meezan", bank_name: "MEEZAN", amount_paisa: 39_700 }, // split bank part
    { date: "2026-12-08", bank_id: "meezan", bank_name: "MEEZAN", amount_paisa: 50_000 }, // drawer deposit
    { date: "2026-12-08", bank_id: null, bank_name: null, amount_paisa: 10_000 }, // no bank recorded
  ]);
  assert.equal(s.grand_total_paisa, 202_700);
  assert.equal(s.grand_deposits, 4);
  assert.equal(s.by_bank.find((b) => b.bank_name === "MEEZAN")!.amount_paisa, 192_700);
  assert.equal(s.by_day[0].day_total_paisa, s.grand_total_paisa);
});

test("A-09 receipts: running balance starts at the pre-range outstanding and ties", () => {
  const s = summarizeCustomerReceipts(
    [
      { date: "2026-11-20", customer_id: "c1", customer_name: "Bilal", kind: "credit_sale", amount_paisa: 100_000, note: null, sale_id: "s1", created_at: "2026-11-20T10:00:00Z", created_by_name: "Usman" },
      { date: "2026-11-20", customer_id: "c1", customer_name: "Bilal", kind: "payment", amount_paisa: -40_000, note: "cash", sale_id: null, created_at: "2026-11-20T11:00:00Z", created_by_name: "Usman" },
      { date: "2026-11-21", customer_id: "c2", customer_name: "Raza", kind: "credit_sale", amount_paisa: 30_000, note: null, sale_id: "s2", created_at: "2026-11-21T10:00:00Z", created_by_name: "Usman" },
      { date: "2026-11-21", customer_id: "c1", customer_name: "Bilal", kind: "adjustment", amount_paisa: -5_000, note: "correction", sale_id: null, created_at: "2026-11-21T12:00:00Z", created_by_name: "Usman" },
    ],
    50_000,
  );
  // 50,000 + 100,000 − 40,000 + 30,000 − 5,000 = 135,000.
  assert.equal(s.totals.closing_balance_paisa, 135_000);
  assert.equal(s.totals.billed_paisa, 130_000);
  assert.equal(s.totals.received_paisa, 40_000);
  assert.equal(s.totals.adjustments_paisa, -5_000);
  assert.equal(s.rows[0].balance_paisa, 150_000);
  assert.equal(s.rows[1].balance_paisa, 110_000);
  assert.equal(s.rows[1].received_paisa, 40_000);
  assert.equal(s.rows[3].balance_paisa, 135_000);
  assert.equal(s.by_day[0].closing_balance_paisa, 110_000);
  assert.equal(s.by_day[1].closing_balance_paisa, 135_000);
  const bilal = s.by_customer.find((c) => c.customer_name === "Bilal")!;
  assert.equal(bilal.billed_paisa, 100_000);
  assert.equal(bilal.received_paisa, 40_000);
  assert.equal(bilal.net_paisa, 55_000);
});

test("A-10 supplier payments: day totals, supplier totals and grand total agree", () => {
  const s = summarizeSupplierPayments([
    { date: "2026-11-20", supplier_id: "s1", supplier_name: "Ali Traders", amount_paisa: 200_000, note: null, created_at: "2026-11-20T10:00:00Z", created_by_name: "Usman" },
    { date: "2026-11-20", supplier_id: "s1", supplier_name: "Ali Traders", amount_paisa: 50_000, note: "part", created_at: "2026-11-20T11:00:00Z", created_by_name: "Usman" },
    { date: "2026-11-21", supplier_id: "s2", supplier_name: "C6 Traders", amount_paisa: 80_000, note: null, created_at: "2026-11-21T10:00:00Z", created_by_name: "Usman" },
  ]);
  assert.equal(s.grand_paid_paisa, 330_000);
  assert.equal(s.grand_payments, 3);
  assert.equal(s.by_day[0].paid_paisa, 250_000);
  assert.equal(s.by_day[1].paid_paisa, 80_000);
  assert.equal(s.by_supplier[0].supplier_name, "Ali Traders");
  assert.equal(s.by_supplier[0].paid_paisa, 250_000);
  assert.equal(s.by_day.reduce((x, d) => x + d.paid_paisa, 0), s.grand_paid_paisa);
  assert.equal(s.by_supplier.reduce((x, b) => x + b.paid_paisa, 0), s.grand_paid_paisa);
});

test("A-23 cash position: expected closing is float + inflows − outflows; variance is counted − expected", () => {
  const s = buildCashPosition([
    {
      date: "2026-11-20", float_paisa: 10_000, cash_sales_paisa: 50_000, split_cash_paisa: 5_000,
      customer_receipts_paisa: 20_000, cash_refunds_paisa: 3_000, supplier_payments_paisa: 15_000,
      expenses_paisa: 2_000, safe_drops_paisa: 10_000, bank_deposits_paisa: 25_000,
      counted_cash_paisa: 31_000, card_paisa: 40_000, bank_transfer_paisa: 0, credit_paisa: 12_000,
      cod_paisa: 0, voids_count: 1, voids_paisa: 7_000,
    },
    {
      date: "2026-11-21", float_paisa: 0, cash_sales_paisa: 30_000, split_cash_paisa: 0,
      customer_receipts_paisa: 0, cash_refunds_paisa: 0, supplier_payments_paisa: 0,
      expenses_paisa: 0, safe_drops_paisa: 0, bank_deposits_paisa: 0,
      counted_cash_paisa: null, card_paisa: 0, bank_transfer_paisa: 0, credit_paisa: 0,
      cod_paisa: 0, voids_count: 0, voids_paisa: 0,
    },
  ]);
  // Day 1: 10,000 + 50,000 + 5,000 + 20,000 − 3,000 − 15,000 − 2,000 − 10,000 − 25,000 = 30,000.
  assert.equal(s.days[0].expected_closing_paisa, 30_000);
  assert.equal(s.days[0].variance_paisa, 1_000);
  // Day 2: 0 + 30,000 = 30,000; never counted, so variance is null.
  assert.equal(s.days[1].expected_closing_paisa, 30_000);
  assert.equal(s.days[1].variance_paisa, null);
  // Totals sum the flows; the closing/counted/variance totals are the LAST day's.
  assert.equal(s.totals.cash_sales_paisa, 80_000);
  assert.equal(s.totals.bank_deposits_paisa, 25_000);
  assert.equal(s.totals.expected_closing_paisa, 30_000);
  assert.equal(s.totals.counted_cash_paisa, null);
  assert.equal(s.totals.variance_paisa, null);
  assert.equal(s.totals.voids_count, 1);
});

test("A-23 cash position: cash receiving in, cash paid to Head Office out — expected ties to Day Close", () => {
  const s = buildCashPosition([
    {
      date: "2026-12-12", float_paisa: 0, cash_sales_paisa: 0, split_cash_paisa: 0,
      customer_receipts_paisa: 44_400, receiving_cash_paisa: 66_600,
      cash_refunds_paisa: 0, supplier_payments_paisa: 0,
      expenses_paisa: 0, owner_cash_out_paisa: 0, safe_drops_paisa: 0, bank_deposits_paisa: 0,
      counted_cash_paisa: null, card_paisa: 0, bank_transfer_paisa: 0, credit_paisa: 0,
      cod_paisa: 0, voids_count: 0, voids_paisa: 0,
    },
  ]);
  // Dec 12 staging repro: customer cash Rs 444 + receiving cash
  // Rs 666 (Rs 111 Scrap + Rs 555 Head Office) = Rs 1,110 expected;
  // before the fix A-23 read only Rs 444 (the receiving was missing).
  assert.equal(s.days[0].expected_closing_paisa, 111_000);
  assert.equal(s.totals.receiving_cash_paisa, 66_600);
  const s2 = buildCashPosition([
    {
      date: "2026-12-12", float_paisa: 100_000, cash_sales_paisa: 0, split_cash_paisa: 0,
      customer_receipts_paisa: 0, receiving_cash_paisa: 0,
      cash_refunds_paisa: 0, supplier_payments_paisa: 0,
      expenses_paisa: 0, owner_cash_out_paisa: 100_000, safe_drops_paisa: 0, bank_deposits_paisa: 0,
      counted_cash_paisa: 0, card_paisa: 0, bank_transfer_paisa: 0, credit_paisa: 0,
      cod_paisa: 0, voids_count: 0, voids_paisa: 0,
    },
  ]);
  // Till pay Rs 1,000 TO Head Office leaves the drawer — the mirror
  // leg of receiving, or Expected overstates by the payment.
  assert.equal(s2.days[0].expected_closing_paisa, 0);
  assert.equal(s2.totals.owner_cash_out_paisa, 100_000);
});

test("G product profit: net revenue, profit and margin; totals tie to the rows", () => {
  const s = summarizeProductProfit([
    { product_id: "p1", name: "Sugar", sku: "S1", unit: "kg", qty_sold: 10, gross_paisa: 150_000, discount_paisa: 15_000, returns_paisa: 0, cogs_paisa: 100_000, cogs_returned_paisa: 0 },
    { product_id: "p2", name: "Rice", sku: "R1", unit: "kg", qty_sold: 5, gross_paisa: 75_000, discount_paisa: 0, returns_paisa: 15_000, cogs_paisa: 50_000, cogs_returned_paisa: 10_000 },
  ]);
  // Sugar: net 135,000 − 100,000 = 35,000 profit, 25.9% margin.
  // Rice: net 60,000 − 40,000 = 20,000 profit, 33.3% margin.
  assert.equal(s.lines[0].name, "Sugar");
  assert.equal(s.lines[0].net_revenue_paisa, 135_000);
  assert.equal(s.lines[0].gross_profit_paisa, 35_000);
  assert.equal(s.lines[0].margin_percent, 25.9);
  assert.equal(s.lines[1].net_revenue_paisa, 60_000);
  assert.equal(s.lines[1].gross_profit_paisa, 20_000);
  assert.equal(s.lines[1].margin_percent, 33.3);
  assert.equal(s.totals.net_revenue_paisa, 195_000);
  assert.equal(s.totals.gross_profit_paisa, 55_000);
  assert.equal(s.totals.qty_sold, 15);
});

test("G discount allocator: exact, NFD lines excluded, zero cases safe", () => {
  // 10% of 145 + 150 = 29.50 → discount 2,950 over discountable lines only (Sugar 145).
  const a = allocateBillDiscount(
    [
      { line_total_paisa: 14_500, discountable: true },
      { line_total_paisa: 15_000, discountable: false },
    ],
    1_450,
  );
  assert.deepEqual(a, [1_450, 0]);
  // Odd split: 100 over 3 equal lines → 34/33/33 (largest remainder, ties by line order).
  const b = allocateBillDiscount(
    [
      { line_total_paisa: 10_000, discountable: true },
      { line_total_paisa: 10_000, discountable: true },
      { line_total_paisa: 10_000, discountable: true },
    ],
    100,
  );
  assert.equal(b.reduce((x, v) => x + v, 0), 100);
  assert.deepEqual(b, [34, 33, 33]);
  // No discountable lines → nothing allocated, never negative.
  assert.deepEqual(
    allocateBillDiscount([{ line_total_paisa: 10_000, discountable: false }], 500),
    [0],
  );
  assert.deepEqual(
    allocateBillDiscount([{ line_total_paisa: 10_000, discountable: true }], 0),
    [0],
  );
});

test("B audit details: paisa renders as rupees, empty renders as a dash", () => {
  assert.equal(
    formatAuditDetails({ total_paisa: 14500, approved_by: "Usman", reason: "wrong item" }),
    "total: Rs 145.00; approved_by: Usman; reason: wrong item",
  );
  assert.equal(formatAuditDetails({}), "—");
  assert.equal(formatAuditDetails(null), "—");
});

test("H customer sales: visits, spent net of returns, avg bill, first/last visit; top spenders first", () => {
  const s = summarizeCustomerSales([
    { sale_id: "s1", customer_id: "c1", customer_name: "Ahmed", date: "2026-11-20", total_paisa: 100_000, returns_paisa: 0 },
    { sale_id: "s2", customer_id: "c1", customer_name: "Ahmed", date: "2026-11-22", total_paisa: 50_000, returns_paisa: 10_000 },
    { sale_id: "s3", customer_id: "c2", customer_name: "Bilal", date: "2026-11-21", total_paisa: 200_000, returns_paisa: 0 },
    { sale_id: "s4", customer_id: null, customer_name: null, date: "2026-11-20", total_paisa: 30_000, returns_paisa: 0 },
    { sale_id: "s5", customer_id: null, customer_name: null, date: "2026-11-23", total_paisa: 20_000, returns_paisa: 5_000 },
  ]);
  // Top spender first: Bilal 200k, Ahmed 140k net, Walking 45k net.
  assert.equal(s.customers.length, 3);
  assert.equal(s.customers[0].customer_name, "Bilal");
  assert.equal(s.customers[0].visits, 1);
  assert.equal(s.customers[0].total_spent_paisa, 200_000);
  assert.equal(s.customers[0].avg_bill_paisa, 200_000);
  assert.equal(s.customers[0].first_visit, "2026-11-21");
  assert.equal(s.customers[0].last_visit, "2026-11-21");
  const ahmed = s.customers[1];
  assert.equal(ahmed.customer_name, "Ahmed");
  assert.equal(ahmed.visits, 2);
  assert.equal(ahmed.total_spent_paisa, 140_000);
  assert.equal(ahmed.avg_bill_paisa, 70_000);
  assert.equal(ahmed.first_visit, "2026-11-20");
  assert.equal(ahmed.last_visit, "2026-11-22");
  const walk = s.customers[2];
  assert.equal(walk.customer_name, "Walking Customer");
  assert.equal(walk.is_walk_in, true);
  assert.equal(walk.customer_id, null);
  assert.equal(walk.visits, 2);
  assert.equal(walk.total_spent_paisa, 45_000);
  assert.equal(walk.avg_bill_paisa, 22_500);
  assert.equal(walk.first_visit, "2026-11-20");
  assert.equal(walk.last_visit, "2026-11-23");
  // Totals tie: Σ visits == bills, Σ spent == Σ totals − Σ returns.
  assert.equal(s.totals.customers, 3);
  assert.equal(s.totals.visits, 5);
  assert.equal(s.totals.total_spent_paisa, 385_000);
  assert.equal(s.totals.avg_bill_paisa, 77_000);
  assert.equal(
    s.customers.reduce((x, r) => x + r.visits, 0),
    s.totals.visits,
  );
  assert.equal(
    s.customers.reduce((x, r) => x + r.total_spent_paisa, 0),
    s.totals.total_spent_paisa,
  );
});

test("H customer sales: empty range is zero everywhere; a fully-returned bill still counts as a visit", () => {
  const empty = summarizeCustomerSales([]);
  assert.deepEqual(empty.customers, []);
  assert.equal(empty.totals.customers, 0);
  assert.equal(empty.totals.visits, 0);
  assert.equal(empty.totals.total_spent_paisa, 0);
  assert.equal(empty.totals.avg_bill_paisa, 0);
  const returned = summarizeCustomerSales([
    { sale_id: "s1", customer_id: "c1", customer_name: "Ahmed", date: "2026-11-20", total_paisa: 10_000, returns_paisa: 10_000 },
  ]);
  assert.equal(returned.customers[0].visits, 1);
  assert.equal(returned.customers[0].total_spent_paisa, 0);
  assert.equal(returned.customers[0].avg_bill_paisa, 0);
  assert.equal(returned.totals.visits, 1);
});

// (218, owner Dec 9) Card and Bank are separate figures in A-21 —
// a card bill into the Card Bank never merges into the bank total.
test("A-21 card vs bank: separate lines and separate totals", () => {
  const s = summarizeBankDeposits([
    { date: "2026-12-09", bank_id: "cardbank", bank_name: "Card Bank", amount_paisa: 50_000, source: "card_bill" },
    { date: "2026-12-09", bank_id: "meezan", bank_name: "MEEZAN", amount_paisa: 30_000, source: "bank_bill" },
    { date: "2026-12-09", bank_id: "cardbank", bank_name: "Card Bank", amount_paisa: -20_000, source: "supplier_card_payment" },
  ]);
  assert.equal(s.card_total_paisa, 30_000);
  assert.equal(s.bank_total_paisa, 30_000);
  assert.equal(s.grand_total_paisa, 60_000);
  const card = s.by_bank.find((b) => b.channel === "card")!;
  const bank = s.by_bank.find((b) => b.channel === "bank")!;
  assert.equal(card.bank_name, "Card Bank");
  assert.equal(card.amount_paisa, 30_000);
  assert.equal(bank.bank_name, "MEEZAN");
  assert.equal(bank.amount_paisa, 30_000);
});
