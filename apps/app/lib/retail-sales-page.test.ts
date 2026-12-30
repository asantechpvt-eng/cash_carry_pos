// Unit tests for the Retail Sales page shaping
// (lib/retail-sales-page.ts, Xona full-parity Nov 2026).
// Run: node --test lib/retail-sales-page.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeRetailSales } from "./retail-dashboard.ts";
import {
  filterSaleRowsByCustomer,
  saleBillRef,
  saleSlipRef,
  saleMethodDisplay,
  saleMethodLabel,
  salePaidPending as paidPending,
  saleTypeLabel,
  summarizeSaleRows,
  type RetailSaleSummaryRow,
} from "./retail-sales-page.ts";

function row(over: Partial<RetailSaleSummaryRow>): RetailSaleSummaryRow {
  return {
    id: "11111111-2222-3333-4444-555555555555",
    created_at: "2026-11-09T10:00:00Z",
    sale_date: "2026-11-09",
    customer_id: null,
    customer_name: null,
    status: "completed",
    payment_method: "cash",
    payment_status: "paid",
    amount_received_paisa: null,
    rate_type: "retail",
    salesperson_name: null,
    subtotal_paisa: 100000,
    discount_paisa: 0,
    total_paisa: 100000,
    item_count: 1,
    units: 2,
    profit_paisa: 10000,
    ...over,
  };
}

test("salePaidPending: paid bills are fully paid, unpaid fully pending", () => {
  assert.deepEqual(paidPending(row({})), { paid_paisa: 100000, pending_paisa: 0 });
  assert.deepEqual(paidPending(row({ payment_status: "unpaid", payment_method: "credit" })), {
    paid_paisa: 0,
    pending_paisa: 100000,
  });
  // A bill stored with method 'credit' is on the ledger even when
  // the status column carries the migration default 'paid'.
  assert.deepEqual(paidPending(row({ payment_status: "paid", payment_method: "credit" })), {
    paid_paisa: 0,
    pending_paisa: 100000,
  });
});

test("salePaidPending: partial pays the received amount, void pays nothing", () => {
  assert.deepEqual(
    paidPending(
      row({ payment_status: "partial", payment_method: "cash", amount_received_paisa: 40000 }),
    ),
    { paid_paisa: 40000, pending_paisa: 60000 },
  );
  // A received amount above the total can never over-pay.
  assert.deepEqual(
    paidPending(
      row({ payment_status: "partial", payment_method: "cash", amount_received_paisa: 999999 }),
    ),
    { paid_paisa: 100000, pending_paisa: 0 },
  );
  assert.deepEqual(paidPending(row({ status: "void" })), { paid_paisa: 0, pending_paisa: 0 });
});

test("summarizeSaleRows totals completed bills only, paid + pending = total", () => {
  const totals = summarizeSaleRows([
    row({}),
    row({ payment_status: "unpaid", payment_method: "credit", total_paisa: 50000, profit_paisa: 5000, units: 1 }),
    row({ payment_status: "partial", amount_received_paisa: 20000, total_paisa: 80000, profit_paisa: 8000, units: 3 }),
    row({ status: "void", total_paisa: 999999, profit_paisa: 999999, units: 99 }),
  ]);
  assert.equal(totals.bills, 3);
  assert.equal(totals.total_paisa, 230000);
  assert.equal(totals.profit_paisa, 23000);
  assert.equal(totals.paid_paisa, 100000 + 0 + 20000);
  assert.equal(totals.pending_paisa, 0 + 50000 + 60000);
  assert.equal(totals.paid_paisa + totals.pending_paisa, totals.total_paisa);
  assert.equal(totals.units, 6);
});

test("sales page totals reconcile with the dashboard/reports aggregation", () => {
  // The SAME three completed bills through the dashboard's own
  // summarizer (summarizeRetailSales, groupBy=day) and through the
  // page's totals: the bill count and the sales total must agree
  // exactly — one definition of a day's sales, two readers.
  const bills = [
    row({ sale_date: "2026-11-09", total_paisa: 100000, subtotal_paisa: 100000 }),
    row({ sale_date: "2026-11-09", payment_method: "credit", payment_status: "unpaid", total_paisa: 50000, subtotal_paisa: 50000 }),
    row({ sale_date: "2026-11-09", payment_method: "cash", payment_status: "partial", amount_received_paisa: 20000, total_paisa: 80000, subtotal_paisa: 80000 }),
  ];
  const page = summarizeSaleRows(bills);
  const report = summarizeRetailSales(
    bills.map((b) => ({
      branch_id: "branch-1",
      branch_name: "Main",
      sale_date: b.sale_date,
      counter_no: 1,
      cashier_user_id: "cashier-1",
      cashier_name: "Cashier",
      status: b.status,
      payment_method: b.payment_method,
      subtotal_paisa: b.subtotal_paisa,
      discount_paisa: b.discount_paisa,
      total_paisa: b.total_paisa,
    })),
    "day",
  );
  assert.equal(page.bills, report.totals.bills);
  assert.equal(page.total_paisa, report.totals.total_paisa);
});

test("bill ref, sale type and method labels", () => {
  assert.equal(saleBillRef("11111111-2222-3333-4444-555555555555"), "1111111122223333".slice(0, 8).toUpperCase());
  assert.equal(saleTypeLabel("wholesale"), "Wholesale");
  assert.equal(saleTypeLabel("retail"), "Retail");
  assert.equal(saleTypeLabel("other"), "Retail");
  assert.equal(saleMethodLabel("bank_transfer"), "Bank Transfer");
  assert.equal(saleMethodLabel("cash_on_delivery"), "Cash on Delivery");
  assert.equal(saleMethodLabel("jazzcash"), "JazzCash");
});

test("saleMethodDisplay: a split bill shows its tender breakdown (Dec 3)", () => {
  const fmt = (p: number) => `Rs ${p / 100}`;
  assert.equal(
    saleMethodDisplay(
      "split",
      [
        { method: "cash", amountPaisa: 100000, paymentBankId: null },
        { method: "card", amountPaisa: 50000, paymentBankId: null },
      ],
      fmt,
    ),
    "Split (Cash Rs 1000 · Card Rs 500)",
  );
  // Legacy split without legs + plain methods keep the plain label.
  assert.equal(saleMethodDisplay("split", null, fmt), "Split");
  assert.equal(saleMethodDisplay("split", [], fmt), "Split");
  assert.equal(saleMethodDisplay("cash", null, fmt), "Cash");
});

test("filterSaleRowsByCustomer matches names, walk-ins included", () => {
  const rows = [
    row({ customer_name: "Ahmed Khan" }),
    row({ customer_name: null }),
    row({ customer_name: "Bilal Ahmed" }),
  ];
  assert.equal(filterSaleRowsByCustomer(rows, "ahmed").length, 2);
  assert.equal(filterSaleRowsByCustomer(rows, "walk").length, 1);
  assert.equal(filterSaleRowsByCustomer(rows, "").length, 3);
});

test("saleSlipRef: the customer's slip number wins over the hex ref (Dec 30)", () => {
  const id = "11111111-2222-3333-4444-555555555555";
  // Printed number (the slip in the customer's hand) wins.
  assert.equal(saleSlipRef({ id, invoice_no: 140, printed_invoice_no: 105 }), "105");
  // No printed number: the live invoice number shows.
  assert.equal(saleSlipRef({ id, invoice_no: 140, printed_invoice_no: null }), "140");
  assert.equal(saleSlipRef({ id, invoice_no: 140 }), "140");
  // String numerics from pg coerce the same way.
  assert.equal(saleSlipRef({ id, invoice_no: "57", printed_invoice_no: "57" }), "57");
  // Legacy bill with no invoice number at all: hex fallback.
  assert.equal(
    saleSlipRef({ id, invoice_no: null, printed_invoice_no: null }),
    "11111111".slice(0, 8).toUpperCase(),
  );
});
