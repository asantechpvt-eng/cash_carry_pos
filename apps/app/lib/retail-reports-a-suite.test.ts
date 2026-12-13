// Unit tests for the retail Reports A-suite core
// (lib/retail-reports-a-suite.ts, Candela C6): customer ageing ties
// to the ledger, card-by-bank views agree with each other, bank
// summary ties to its rows, income-statement arithmetic, inventory
// worth ties, combined receivable/payable.
// Run: node --test lib/retail-reports-a-suite.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ageCustomerReceivable,
  buildIncomeStatement,
  combineReceivablePayable,
  groupCardSalesByBank,
  summarizeBankDays,
  summarizeInventoryWorth,
  summarizeReceivableByGroup,
  UNASSIGNED_BANK_LABEL,
} from "./retail-reports-a-suite.ts";

const NOW = new Date("2026-11-22T12:00:00+05:00");

function daysAgo(n: number): string {
  return new Date(NOW.getTime() - n * 86_400_000).toISOString();
}

test("A-25 ageing: FIFO lots, buckets sum exactly to outstanding", () => {
  const entries = [
    { kind: "credit_sale", amount_paisa: 100_000, created_at: daysAgo(100) },
    { kind: "credit_sale", amount_paisa: 50_000, created_at: daysAgo(40) },
    { kind: "credit_sale", amount_paisa: 30_000, created_at: daysAgo(5) },
    { kind: "payment", amount_paisa: -120_000, created_at: daysAgo(1) },
  ];
  const aged = ageCustomerReceivable(entries, NOW);
  // FIFO: the 120k payment settles the 100k 100-day lot first, then
  // 20k of the 40-day lot. Remaining: 30k @ 40 days + 30k @ 5 days.
  assert.equal(aged.totalPaisa, 60_000);
  assert.equal(aged.buckets[0].amountPaisa, 30_000); // current 0-30
  assert.equal(aged.buckets[1].amountPaisa, 30_000); // 31-60
  assert.equal(aged.buckets[2].amountPaisa, 0); // 61-90
  assert.equal(aged.buckets[3].amountPaisa, 0); // over 90
  assert.equal(
    aged.buckets.reduce((s, b) => s + b.amountPaisa, 0),
    aged.totalPaisa,
  );
});

test("A-25 ageing: a 90-day-old debt survives a recent payment", () => {
  const entries = [
    { kind: "credit_sale", amount_paisa: 80_000, created_at: daysAgo(95) },
    { kind: "credit_sale", amount_paisa: 20_000, created_at: daysAgo(10) },
    { kind: "payment", amount_paisa: -20_000, created_at: daysAgo(2) },
  ];
  const aged = ageCustomerReceivable(entries, NOW);
  // Payment settles the oldest lot first: 80k -> 60k remains over 90.
  assert.equal(aged.totalPaisa, 80_000);
  assert.equal(aged.buckets[3].amountPaisa, 60_000);
  assert.equal(aged.buckets[0].amountPaisa, 20_000);
});

test("A-25 ageing: overpaid customer ages to zero, opening counts as debt", () => {
  const overpaid = ageCustomerReceivable(
    [
      { kind: "credit_sale", amount_paisa: 10_000, created_at: daysAgo(5) },
      { kind: "payment", amount_paisa: -15_000, created_at: daysAgo(1) },
    ],
    NOW,
  );
  assert.equal(overpaid.totalPaisa, 0);
  assert.deepEqual(
    overpaid.buckets.map((b) => b.amountPaisa),
    [0, 0, 0, 0],
  );
  const opening = ageCustomerReceivable(
    [{ kind: "opening", amount_paisa: 25_000, created_at: daysAgo(70) }],
    NOW,
  );
  assert.equal(opening.totalPaisa, 25_000);
  assert.equal(opening.buckets[2].amountPaisa, 25_000); // 61-90
});

test("A-22/A-26: day view and bank view agree on the grand total", () => {
  const grouped = groupCardSalesByBank([
    { date: "2026-11-20", bank_id: "b1", bank_name: "HBL", amount_paisa: 100_000, bills: 2 },
    { date: "2026-11-20", bank_id: null, bank_name: null, amount_paisa: 50_000, bills: 1 },
    { date: "2026-11-21", bank_id: "b1", bank_name: "HBL", amount_paisa: 30_000, bills: 1 },
    { date: "2026-11-21", bank_id: "b2", bank_name: "UBL", amount_paisa: 70_000, bills: 3 },
  ]);
  assert.equal(grouped.grand_total_paisa, 250_000);
  assert.equal(grouped.grand_bills, 7);
  assert.equal(grouped.by_day.length, 2);
  assert.equal(grouped.by_day[0].day_total_paisa, 150_000);
  assert.equal(grouped.by_day[1].day_total_paisa, 100_000);
  assert.equal(
    grouped.by_day.reduce((s, d) => s + d.day_total_paisa, 0),
    grouped.grand_total_paisa,
  );
  assert.equal(
    grouped.by_bank.reduce((s, b) => s + b.amount_paisa, 0),
    grouped.grand_total_paisa,
  );
  const unassigned = grouped.by_bank.find((b) => b.bank_name === UNASSIGNED_BANK_LABEL);
  assert.equal(unassigned?.amount_paisa, 50_000);
  assert.equal(unassigned?.bills, 1);
  const hbl = grouped.by_bank.find((b) => b.bank_name === "HBL");
  assert.equal(hbl?.amount_paisa, 130_000);
  assert.equal(hbl?.bills, 3);
});

test("A-27: bank summary splits card / transfer / deposit per day and bank", () => {
  const summary = summarizeBankDays([
    { date: "2026-11-20", bank_id: "b1", bank_name: "HBL", kind: "card", amount_paisa: 100_000 },
    { date: "2026-11-20", bank_id: "b1", bank_name: "HBL", kind: "deposit", amount_paisa: 40_000 },
    { date: "2026-11-20", bank_id: null, bank_name: null, kind: "bank_transfer", amount_paisa: 25_000 },
    { date: "2026-11-21", bank_id: "b2", bank_name: "UBL", kind: "card", amount_paisa: 60_000 },
  ]);
  assert.equal(summary.totals.total_paisa, 225_000);
  assert.equal(summary.totals.card_paisa, 160_000);
  assert.equal(summary.totals.bank_transfer_paisa, 25_000);
  assert.equal(summary.totals.deposit_paisa, 40_000);
  assert.equal(summary.by_day.length, 2);
  assert.equal(summary.by_day[0].day_total_paisa, 165_000);
  const hbl = summary.by_day[0].banks.find((b) => b.bank_name === "HBL");
  assert.equal(hbl?.card_paisa, 100_000);
  assert.equal(hbl?.deposit_paisa, 40_000);
  assert.equal(hbl?.total_paisa, 140_000);
  const unassigned = summary.by_day[0].banks.find((b) => b.bank_name === UNASSIGNED_BANK_LABEL);
  assert.equal(unassigned?.bank_transfer_paisa, 25_000);
});

test("A-27: receiving by bank transfer / card counts in its own column and channel", () => {
  const summary = summarizeBankDays([
    { date: "2026-12-12", bank_id: "b1", bank_name: "HBL", kind: "card", amount_paisa: 100_000 },
    { date: "2026-12-12", bank_id: "b1", bank_name: "HBL", kind: "receiving_bank_transfer", amount_paisa: 22_200 },
    { date: "2026-12-12", bank_id: null, bank_name: null, kind: "receiving_card", amount_paisa: 33_300 },
    { date: "2026-12-12", bank_id: "b1", bank_name: "HBL", kind: "deposit", amount_paisa: 40_000 },
  ]);
  // Receiving was invisible before Dec 12 (owner: "receiving amount
  // not count in report") — now it is its own leg, in the right
  // channel, and the day/bank totals tie to the bank balances.
  assert.equal(summary.totals.receiving_bank_transfer_paisa, 22_200);
  assert.equal(summary.totals.receiving_card_paisa, 33_300);
  assert.equal(summary.totals.bank_total_paisa, 22_200 + 40_000);
  assert.equal(summary.totals.card_total_paisa, 100_000 + 33_300);
  assert.equal(summary.totals.total_paisa, 100_000 + 22_200 + 33_300 + 40_000);
  const hbl = summary.by_day[0].banks.find((b) => b.bank_name === "HBL");
  assert.equal(hbl?.receiving_bank_transfer_paisa, 22_200);
  assert.equal(hbl?.bank_total_paisa, 62_200);
  const unassigned = summary.by_day[0].banks.find((b) => b.bank_name === UNASSIGNED_BANK_LABEL);
  assert.equal(unassigned?.receiving_card_paisa, 33_300);
  assert.equal(unassigned?.card_total_paisa, 33_300);
});

test("A-01: income statement lines tie to net income", () => {
  const stmt = buildIncomeStatement({
    bills: 10,
    gross_paisa: 1_000_000,
    discount_paisa: 50_000,
    scheme_discount_paisa: 10_000,
    loyalty_redeem_paisa: 5_000,
    returns_paisa: 30_000,
    tax_paisa: 0,
    adjustments_paisa: -1_000,
    cogs_paisa: 600_000,
    cogs_returned_paisa: 18_000,
    expenses_by_category: [
      { category: "Rent", total_paisa: 100_000 },
      { category: "Utilities", total_paisa: 20_000 },
    ],
    manual_profits_paisa: 7_000,
    stock_audit_variance_paisa: 0,
    stock_audit_shortage_paisa: 0,
    stock_audit_surplus_paisa: 0,
    cash_shortage_paisa: 0,
    cash_extra_paisa: 0,
  });
  // Net revenue: 1,000,000 - 50,000 (discounts already include the
  // 10,000 scheme + 5,000 loyalty) - 30,000 - 0 - 1,000 = 919,000
  assert.equal(stmt.net_revenue_paisa, 919_000);
  // Gross profit: 919,000 - (600,000 - 18,000) = 337,000
  assert.equal(stmt.gross_profit_paisa, 337_000);
  assert.equal(stmt.total_expenses_paisa, 120_000);
  // Net income: 337,000 - 120,000 + 7,000 = 224,000
  assert.equal(stmt.net_income_paisa, 224_000);
  const netLine = stmt.lines.find((l) => l.label === "Net income");
  assert.equal(netLine?.amount_paisa, 224_000);
});

test("A-01: receiving income typed to an income head adds to net income (Head Office excluded at the store)", () => {
  const stmt = buildIncomeStatement({
    bills: 1,
    gross_paisa: 100_000,
    discount_paisa: 0,
    scheme_discount_paisa: 0,
    loyalty_redeem_paisa: 0,
    returns_paisa: 0,
    tax_paisa: 0,
    adjustments_paisa: 0,
    cogs_paisa: 60_000,
    cogs_returned_paisa: 0,
    expenses_by_category: [],
    manual_profits_paisa: 0,
    stock_audit_variance_paisa: 0,
    stock_audit_shortage_paisa: 0,
    stock_audit_surplus_paisa: 0,
    cash_shortage_paisa: 0,
    cash_extra_paisa: 0,
    // Scrap Rs 111 + Delivery Rs 222 + Other Income Rs 333, as in
    // the Dec 12 staging repro — before the fix A-01 read 0 here
    // while Account Heads already showed Rs 666 of income.
    receiving_income_paisa: 66_600,
  });
  assert.equal(stmt.gross_profit_paisa, 40_000);
  assert.equal(stmt.net_income_paisa, 40_000 + 66_600);
  const line = stmt.lines.find((l) => l.label === "Add: Receiving income");
  assert.equal(line?.amount_paisa, 66_600);
  // Gross profit itself is sales-only — receiving never touches it.
  const grossLine = stmt.lines.find((l) => l.label === "Gross profit");
  assert.equal(grossLine?.amount_paisa, 40_000);
});

test("A-01: scheme + loyalty are breakdown lines, never double-subtracted", () => {
  const stmt = buildIncomeStatement({
    bills: 1,
    gross_paisa: 100_000,
    discount_paisa: 15_000,
    scheme_discount_paisa: 10_000,
    loyalty_redeem_paisa: 5_000,
    returns_paisa: 0,
    tax_paisa: 0,
    adjustments_paisa: 0,
    cogs_paisa: 0,
    cogs_returned_paisa: 0,
    expenses_by_category: [],
    manual_profits_paisa: 0,
    stock_audit_variance_paisa: 0,
    stock_audit_shortage_paisa: 0,
    stock_audit_surplus_paisa: 0,
    cash_shortage_paisa: 0,
    cash_extra_paisa: 0,
  });
  // Discounts are 15,000 once — the scheme/loyalty lines only detail it.
  assert.equal(stmt.net_revenue_paisa, 85_000);
});

test("A-01: stock audit shortage lowers net income by exactly the variance", () => {
  const stmt = buildIncomeStatement({
    bills: 0,
    gross_paisa: 0,
    discount_paisa: 0,
    scheme_discount_paisa: 0,
    loyalty_redeem_paisa: 0,
    returns_paisa: 0,
    tax_paisa: 0,
    adjustments_paisa: 0,
    cogs_paisa: 0,
    cogs_returned_paisa: 0,
    expenses_by_category: [],
    manual_profits_paisa: 0,
    stock_audit_variance_paisa: -25_000,
    stock_audit_shortage_paisa: 25_000,
    stock_audit_surplus_paisa: 0,
    cash_shortage_paisa: 0,
    cash_extra_paisa: 0,
  });
  const line = stmt.lines.find((l) => l.label === "Stock audit variance");
  assert.equal(line?.amount_paisa, -25_000);
  assert.equal(line?.record_type, "Stock Audit");
  assert.equal(stmt.stock_audit_variance_paisa, -25_000);
  // No sales, no expenses: net income is exactly the shortage.
  assert.equal(stmt.net_income_paisa, -25_000);
  const netLine = stmt.lines.find((l) => l.label === "Net income");
  assert.equal(netLine?.amount_paisa, -25_000);
});

test("A-01: stock audit surplus raises net income; lines sum to net income", () => {
  const stmt = buildIncomeStatement({
    bills: 10,
    gross_paisa: 1_000_000,
    discount_paisa: 50_000,
    scheme_discount_paisa: 10_000,
    loyalty_redeem_paisa: 5_000,
    returns_paisa: 30_000,
    tax_paisa: 0,
    adjustments_paisa: -1_000,
    cogs_paisa: 600_000,
    cogs_returned_paisa: 18_000,
    expenses_by_category: [{ category: "Rent", total_paisa: 100_000 }],
    manual_profits_paisa: 7_000,
    stock_audit_variance_paisa: 12_000,
    stock_audit_shortage_paisa: 3_000,
    stock_audit_surplus_paisa: 15_000,
    cash_shortage_paisa: 0,
    cash_extra_paisa: 0,
  });
  // Gross profit 337,000 (as in the tie test) + 12,000 variance
  // - 100,000 expenses + 7,000 manual = 256,000.
  assert.equal(stmt.net_income_paisa, 256_000);
  const line = stmt.lines.find((l) => l.label === "Stock audit variance");
  assert.equal(line?.amount_paisa, 12_000);
  assert.match(line?.note ?? "", /Shortage Rs 30\.00 · Surplus Rs 150\.00/);
  // Every line carries a Record Type, and the variance line sits
  // between Gross profit and the expense lines.
  for (const l of stmt.lines) {
    assert.ok(l.record_type.length > 0, `${l.label} has no record_type`);
  }
  const labels = stmt.lines.map((l) => l.label);
  assert.ok(labels.indexOf("Stock audit variance") > labels.indexOf("Gross profit"));
  assert.ok(labels.indexOf("Stock audit variance") < labels.indexOf("Less: Rent"));
  assert.equal(stmt.lines.find((l) => l.label === "Gross sales")?.record_type, "Sale");
  assert.equal(stmt.lines.find((l) => l.label === "Less: Returns")?.record_type, "Return");
  assert.equal(stmt.lines.find((l) => l.label === "Less: Rent")?.record_type, "Expense");
  assert.equal(stmt.lines.find((l) => l.label === "Add: Other income")?.record_type, "Other Income");
  assert.equal(stmt.lines.find((l) => l.label === "Net income")?.record_type, "Total");
});

test("A-01: cash shortage + cash extra break out without double-counting", () => {
  const stmt = buildIncomeStatement({
    bills: 10,
    gross_paisa: 1_000_000,
    discount_paisa: 50_000,
    scheme_discount_paisa: 10_000,
    loyalty_redeem_paisa: 5_000,
    returns_paisa: 30_000,
    tax_paisa: 0,
    adjustments_paisa: -1_000,
    cogs_paisa: 600_000,
    cogs_returned_paisa: 18_000,
    // Shortage Rs 50 sits inside expenses; extra Rs 75 sits inside
    // other income — the statement must show each once, not twice.
    expenses_by_category: [
      { category: "Rent", total_paisa: 100_000 },
      { category: "Cash Shortage", total_paisa: 5_000 },
    ],
    manual_profits_paisa: 8_200,
    stock_audit_variance_paisa: 0,
    stock_audit_shortage_paisa: 0,
    stock_audit_surplus_paisa: 0,
    cash_shortage_paisa: 5_000,
    cash_extra_paisa: 7_500,
  });
  // Gross profit 337,000 - expenses 105,000 + manual 8,200 = 240,200.
  // (The shortage is inside the 105,000; the extra inside the 8,200.)
  assert.equal(stmt.total_expenses_paisa, 105_000);
  assert.equal(stmt.net_income_paisa, 240_200);
  const shortage = stmt.lines.find((l) => l.label === "Less: Cash Shortage");
  assert.equal(shortage?.amount_paisa, -5_000);
  assert.equal(shortage?.record_type, "Cash Shortage");
  const extra = stmt.lines.find((l) => l.label === "Add: Cash Extra");
  assert.equal(extra?.amount_paisa, 7_500);
  assert.equal(extra?.record_type, "Cash Extra");
  // The generic lines carry the remainders only: no second
  // "Less: Cash Shortage" category line, and Other income is
  // 8,200 - 7,500 = 700.
  assert.equal(stmt.lines.filter((l) => l.label === "Less: Cash Shortage").length, 1);
  assert.equal(stmt.lines.find((l) => l.label === "Add: Other income")?.amount_paisa, 700);
  assert.equal(stmt.lines.find((l) => l.label === "Less: Rent")?.amount_paisa, -100_000);
  // Placement: shortage among expenses, extra after total expenses.
  const labels = stmt.lines.map((l) => l.label);
  assert.ok(labels.indexOf("Less: Cash Shortage") > labels.indexOf("Less: Rent"));
  assert.ok(labels.indexOf("Less: Cash Shortage") < labels.indexOf("Total expenses"));
  assert.ok(labels.indexOf("Add: Cash Extra") > labels.indexOf("Total expenses"));
  assert.ok(labels.indexOf("Add: Cash Extra") < labels.indexOf("Net income"));
});

test("A-02: inventory worth — retail value, margin and totals tie", () => {
  const worth = summarizeInventoryWorth([
    { product_id: "p1", name: "Sugar", sku: "S1", category: "Grocery", unit: "kg", qty_on_hand: 10, cost_value_paisa: 100_000, retail_price_paisa: 15_000 },
    { product_id: "p2", name: "Rice", sku: "R1", category: "Grocery", unit: "kg", qty_on_hand: 4, cost_value_paisa: 36_000, retail_price_paisa: 13_000 },
  ]);
  assert.equal(worth.total_cost_paisa, 136_000);
  assert.equal(worth.total_retail_paisa, 202_000);
  assert.equal(worth.total_margin_paisa, 66_000);
  assert.equal(worth.lines[0].retail_value_paisa, 150_000);
  assert.equal(worth.lines[0].margin_paisa, 50_000);
  assert.equal(worth.lines[0].margin_percent, 33.3);
  assert.equal(
    worth.lines.reduce((s, l) => s + l.retail_value_paisa, 0),
    worth.total_retail_paisa,
  );
});

test("A-05: combined position is receivable minus payable", () => {
  const combined = combineReceivablePayable({ receivable_paisa: 125_400, payable_paisa: 80_000 });
  assert.equal(combined.net_position_paisa, 45_400);
  const negative = combineReceivablePayable({ receivable_paisa: 10_000, payable_paisa: 50_000 });
  assert.equal(negative.net_position_paisa, -40_000);
});

test("A-05 group-wise (185): subtotals per group sum to the receivable total", () => {
  const rows = [
    { group_name: "Retailers", outstanding_paisa: 50_000 },
    { group_name: "Retailers", outstanding_paisa: 25_000 },
    { group_name: "Hotels", outstanding_paisa: 125_400 },
    { group_name: null, outstanding_paisa: 10_000 },
    { group_name: "  ", outstanding_paisa: 5_000 },
  ];
  const groups = summarizeReceivableByGroup(rows);
  // Sorted by outstanding desc; blank groups collect under "No group".
  assert.deepEqual(groups, [
    { group: "Hotels", customers: 1, outstanding_paisa: 125_400 },
    { group: "Retailers", customers: 2, outstanding_paisa: 75_000 },
    { group: "No group", customers: 2, outstanding_paisa: 15_000 },
  ]);
  assert.equal(
    groups.reduce((s, g) => s + g.outstanding_paisa, 0),
    rows.reduce((s, r) => s + r.outstanding_paisa, 0),
  );
  assert.deepEqual(summarizeReceivableByGroup([]), []);
});
