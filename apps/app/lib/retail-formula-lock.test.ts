// FORMULA LOCK (owner Dec 16, 2026): exact-figure regression guard for
// every money formula. If any hisaab formula is touched by mistake,
// these tests fail with the exact paisa difference. Do not edit the
// expected figures to make a change pass — a figure change here means
// the shop's hisaab changed; that needs the owner's explicit order.
import test from "node:test";
import assert from "node:assert/strict";
import { computeCheckoutBillPaisa, computeCheckoutLinePaisa, totalDiscountPercent } from "./retail-checkout.ts";
import { computeBillDiscountPaisa, receiptPercentBasePaisa } from "./retail-bill.ts";
import { allocateFefo, computeLineTotalPaisa, computeSaleTotals, lineBaseQty } from "./retail-sale.ts";
import { isCashOverPaid, isCashShortPaid, MAX_CASH_OVER_PAISA, paymentOverPaisa, paymentShortPaisa } from "./retail-cash-short.ts";
import { computeCashRetainedPaisa, computeExpectedDrawerPaisa } from "./retail-cash-movements.ts";
import { summarizeDrawerAttribution } from "./retail-drawer-attribution.ts";
import { summarizeDayClose } from "./retail-day-close.ts";
import { customerLedgerColumns, ledgerColumnTotals, supplierLedgerColumns } from "./retail-ledgers.ts";
import { grnLineTotalPaisa, grnTotalPaisa } from "./retail-stock.ts";
import { grnLineRemainingQty, returnLineClaimPaisa, returnTotalClaimPaisa } from "./retail-returns.ts";
import { summarizeRetailExpenseRows } from "./retail-expenses.ts";
import { headBalancePaisa } from "./retail-accounts.ts";
import { marginPercent } from "./retail-bill-profit.ts";
import { buildIncomeStatement } from "./retail-reports-a-suite.ts";
import { computeSalaryCore } from "./payroll-math.ts";
import { computeRetailTax } from "./retail-tax.ts";

test("LOCK sale+discount: line 10% and bill 10% on net base, exact paisa", () => {
  const a = computeCheckoutLinePaisa({ unitPricePaisa: 100000, qty: 2, discountPercent: 10 });
  assert.deepEqual(a, { grossPaisa: 200000, discountPaisa: 20000, totalPaisa: 180000 });
  const child = computeCheckoutLinePaisa({ unitPricePaisa: 140000, qty: 2, discountPercent: 0 });
  assert.deepEqual(child, { grossPaisa: 280000, discountPaisa: 0, totalPaisa: 280000 });
  const base = receiptPercentBasePaisa({ discountableNetPaisa: 460000, schemeDiscountPaisa: 0 });
  assert.equal(base, 460000);
  const billDisc = computeBillDiscountPaisa({ subtotalPaisa: 480000, percentBasePaisa: base, mode: "percent", value: 10, percentAllowed: true });
  assert.equal(billDisc, 46000);
  const bill = computeCheckoutBillPaisa({ lines: [{ unitPricePaisa: 100000, qty: 2, discountPercent: 10 }, { unitPricePaisa: 140000, qty: 2 }], billDiscountPaisa: billDisc });
  assert.deepEqual(bill, { subtotalPaisa: 480000, lineDiscountPaisa: 20000, totalDiscountPaisa: 66000, totalPaisa: 414000 });
  assert.equal(totalDiscountPercent({ lineDiscPaisa: 15000, unitPricePaisa: 125000, qty: 1 }), 12);
});

test("LOCK nested+wholesale: child factor stock, wholesale no default discount", () => {
  assert.equal(lineBaseQty(2, 0.5), 1);
  assert.equal(lineBaseQty(3, 0.25), 0.75);
  assert.equal(computeLineTotalPaisa(140000, 2), 280000);
  const wholesale = computeCheckoutLinePaisa({ unitPricePaisa: 80000, qty: 3, discountPercent: 0 });
  assert.deepEqual(wholesale, { grossPaisa: 240000, discountPaisa: 0, totalPaisa: 240000 });
});

test("LOCK sale totals: cash change, credit zero given, discount clamp", () => {
  assert.deepEqual(computeSaleTotals({ lineTotalsPaisa: [180000, 280000], discountPaisa: 46000, paymentMethod: "cash", givenPaisa: 500000 }),
    { subtotal_paisa: 460000, discount_paisa: 46000, total_paisa: 414000, given_paisa: 500000, change_paisa: 86000 });
  assert.deepEqual(computeSaleTotals({ lineTotalsPaisa: [100000], discountPaisa: 0, paymentMethod: "credit", givenPaisa: 100000 }),
    { subtotal_paisa: 100000, discount_paisa: 0, total_paisa: 100000, given_paisa: 0, change_paisa: 0 });
  assert.equal(computeSaleTotals({ lineTotalsPaisa: [50000], discountPaisa: 90000, paymentMethod: "cash", givenPaisa: 0 }).total_paisa, 0);
});

test("LOCK cash short/over: 1 paisa short blocks, over max Rs 4,999", () => {
  assert.equal(paymentShortPaisa(200500, 200499), 1);
  assert.equal(isCashShortPaid({ method: "cash", paymentStatus: "paid", totalPaisa: 200500, receivedPaisa: 200000 }), true);
  assert.equal(MAX_CASH_OVER_PAISA, 499900);
  assert.equal(paymentOverPaisa(200500, 700400), 499900);
  assert.equal(paymentOverPaisa(200500, 700500), 500000);
  assert.equal(isCashOverPaid({ method: "cash", paymentStatus: "paid", totalPaisa: 200500, receivedPaisa: 700500 }), true);
});

test("LOCK return at sale rate: 1 of 2 at 10% refunds exact net", () => {
  const refund = computeCheckoutLinePaisa({ unitPricePaisa: 100000, qty: 1, discountPercent: 10 });
  assert.equal(refund.totalPaisa, 90000);
});

test("LOCK GRN + purchase return + stock FEFO exact", () => {
  assert.equal(grnLineTotalPaisa({ qty: 10, cost_paisa: 50000 }), 500000);
  assert.equal(grnTotalPaisa([{ qty: 10, cost_paisa: 50000 }, { qty: 7, cost_paisa: 60000 }]), 920000);
  assert.equal(returnLineClaimPaisa(2, 50000), 100000);
  assert.equal(returnTotalClaimPaisa([{ qty: 2, cost_paisa: 50000 }, { qty: 1, cost_paisa: 60000 }]), 160000);
  assert.equal(grnLineRemainingQty(10, 3), 7);
  assert.deepEqual(allocateFefo([{ id: "b1", qty_on_hand: 5 }, { id: "b2", qty_on_hand: 10 }], 12),
    [{ batch_id: "b1", qty: 5 }, { batch_id: "b2", qty: 7 }]);
  assert.equal(allocateFefo([{ id: "b1", qty_on_hand: 5 }], 6), null);
});

test("LOCK drawer/My Today attribution: counter own entries only, branch ties", () => {
  assert.equal(computeExpectedDrawerPaisa(100000, 260000, 50000), 310000);
  assert.equal(computeCashRetainedPaisa(310000, 200000), 110000);
  const date = "2026-12-16";
  const s = summarizeDrawerAttribution([
    { kind: "expense", amount_paisa: 20000, created_by: "u1", counter_no: 1, business_date: date },
    { kind: "supplier_payment", amount_paisa: 30000, created_by: "u1", counter_no: 1, business_date: date },
    { kind: "customer_receipt", amount_paisa: 50000, created_by: "u1", counter_no: 1, business_date: date },
    { kind: "manual_return_refund", amount_paisa: 10000, created_by: "u1", counter_no: 1, business_date: date },
    { kind: "expense", amount_paisa: 70000, created_by: "owner", created_by_role: "owner", business_date: date },
  ], [{ counter_no: 1, opened_by: "u1", business_date: date }], []);
  assert.equal(s.counters.get(1)?.net_paisa, -10000);
  assert.equal(s.unattributed.net_paisa, -70000);
  assert.equal(s.branch.net_paisa, -80000);
  assert.equal((s.counters.get(1)?.net_paisa ?? 0) + s.unattributed.net_paisa, s.branch.net_paisa);
});

test("LOCK Day Close: gross-discount=total, expected cash = cash only", () => {
  const row = (p: Record<string, unknown>) => ({ counter_no: 1, cashier_user_id: "u1", cashier_name: "Counter 1", status: "completed", payment_method: "cash", subtotal_paisa: 0, discount_paisa: 0, total_paisa: 0, ...p }) as never;
  const s = summarizeDayClose([
    row({ subtotal_paisa: 300000, discount_paisa: 40000, total_paisa: 260000 }),
    row({ payment_method: "card", subtotal_paisa: 40000, total_paisa: 40000 }),
    row({ payment_method: "credit", subtotal_paisa: 50000, total_paisa: 50000, amount_received_paisa: 0 }),
    row({ status: "void", subtotal_paisa: 99900, total_paisa: 99900 }),
  ]);
  assert.equal(s.consolidated.gross_paisa, 390000);
  assert.equal(s.consolidated.discount_paisa, 40000);
  assert.equal(s.consolidated.total_paisa, 350000);
  assert.equal(s.consolidated.gross_paisa - s.consolidated.discount_paisa, s.consolidated.total_paisa);
  assert.equal(s.consolidated.cash_paisa, 260000);
  assert.equal(s.consolidated.expected_cash_paisa, 260000);
});

test("LOCK ledger A-04 columns: Payment|Supplies|Balance minus owed, totals exact", () => {
  const cols = [supplierLedgerColumns("purchase", 800000, 800000), supplierLedgerColumns("payment", 500000, 300000)];
  assert.deepEqual(ledgerColumnTotals(cols), { payment_paisa: 500000, supplies_paisa: 800000, sales_paisa: 0 });
  assert.equal(cols[1].balance_paisa, -300000);
  const cust = [customerLedgerColumns("sale", 125400, 125400), customerLedgerColumns("payment", 25400, 100000)];
  assert.deepEqual(ledgerColumnTotals(cust), { payment_paisa: -25400, supplies_paisa: 0, sales_paisa: -125400 });
  assert.equal(cust[1].balance_paisa, -100000);
});

test("LOCK expense + Head Office/account direction exact", () => {
  const e = summarizeRetailExpenseRows([
    { category_name: "Rent", amount_paisa: 500000, status: "active" },
    { category_name: "Rent", amount_paisa: 100000, status: "active" },
    { category_name: "Gas", amount_paisa: 50000, status: "void" },
  ] as never);
  assert.equal(e.total_paisa, 600000);
  // Head Office ledger: till pay TO credits the ledger (credit-normal),
  // receiving/expense FROM debits it. Balance = credit - debit.
  assert.equal(headBalancePaisa("liability", 200000, 1430000), 1230000);
  assert.equal(headBalancePaisa("expense", 600000, 100000), 500000);
  assert.equal(headBalancePaisa("asset", 310000, 50000), 260000);
});

test("LOCK profit + income statement: no double discount, shortage/extra once", () => {
  assert.equal(marginPercent(414000 - 300000, 414000), 27.5);
  const st = buildIncomeStatement({
    bills: 3, gross_paisa: 390000, discount_paisa: 40000, scheme_discount_paisa: 10000,
    loyalty_redeem_paisa: 5000, returns_paisa: 20000, tax_paisa: 0, adjustments_paisa: 0,
    cogs_paisa: 220000, cogs_returned_paisa: 12000, stock_audit_variance_paisa: -8000,
    expenses_by_category: [{ category: "Rent", total_paisa: 50000 }, { category: "Cash Shortage", total_paisa: 3000 }],
    manual_profits_paisa: 9000, cash_extra_paisa: 4000, receiving_income_paisa: 6000,
  } as never);
  // net revenue 330000, net cogs 208000, gross profit 122000,
  // net income 122000-8000-53000+9000+6000 = 76000
  const net = st.lines.find((l) => l.label === "Net income") ?? st.lines[st.lines.length - 1];
  assert.equal(net.amount_paisa, 76000);
});

test("LOCK payroll + tax exact", () => {
  const sal = computeSalaryCore({ salaryType: "fixed", monthlySalaryPaisa: 6000000, dailyRatePaisa: 0, salaryBasisDays: 30, presentDays: 26, halfDays: 2, absentDays: 2, leaveDays: 0 } as never);
  assert.equal(sal.base_paisa, 6000000);
  assert.equal(sal.absence_deduction_paisa, 600000); // (2 + 0.5*2)/30 * 6,000,000
  const tax = computeRetailTax({ lineTotalsPaisa: [100000], discountPaisa: 0, ratePercent: 18, inclusive: false, enabled: true });
  assert.equal(tax.tax_paisa, 18000);
  assert.equal(tax.payable_paisa, 118000);
  const off = computeRetailTax({ lineTotalsPaisa: [100000], discountPaisa: 0, ratePercent: 18, inclusive: false, enabled: false });
  assert.equal(off.tax_paisa, 0);
  assert.equal(off.payable_paisa, 100000);
});
