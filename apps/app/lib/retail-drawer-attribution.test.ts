// Exact-figure tests for Dec 15, 2026 audit group 2 (money
// tie-out): counter drawer attribution, split cash leg in My
// Today/drawer, purchase returns out of the cash list, and
// Gross Sales (before discount) − Discount = Net Sales
// (Dec 31, 2026 owner-ordered Gross Sales meaning). All amounts paisa.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  summarizeDrawerAttribution,
  type DrawerMoneyEntry,
} from "./retail-drawer-attribution.ts";
import { summarizeDayClose, type DayCloseSaleRow } from "./retail-day-close.ts";
import { cashYouShouldHavePaisa } from "./retail-day-close-easy.ts";
import { movementWithinDrawerPaisa } from "./retail-cash-movements.ts";
import { summarizeRetailSales } from "./retail-dashboard.ts";

const DATE = "2026-12-15";
const sessions = [
  { counter_no: 1, opened_by: "counter1", business_date: DATE, branch_id: "b1" },
  { counter_no: 2, opened_by: "counter2", business_date: DATE, branch_id: "b1" },
];
const saleCounters = [
  { cashier_user_id: "counter1", counter_no: 1, business_date: DATE, branch_id: "b1" },
  { cashier_user_id: "counter2", counter_no: 2, business_date: DATE, branch_id: "b1" },
];
// Branch entries: counter1 expense Rs300 + supplier Rs700,
// counter2 expense Rs200, owner (no counter) supplier Rs4,000 +
// expense Rs1,000 + customer receipt Rs500.
const entries: DrawerMoneyEntry[] = [
  { kind: "expense", amount_paisa: 30000, created_by: "counter1", business_date: DATE },
  { kind: "supplier_payment", amount_paisa: 70000, created_by: "counter1", business_date: DATE },
  { kind: "expense", amount_paisa: 20000, created_by: "counter2", business_date: DATE },
  { kind: "supplier_payment", amount_paisa: 400000, created_by: "owner", business_date: DATE },
  { kind: "expense", amount_paisa: 100000, created_by: "owner", business_date: DATE },
  { kind: "customer_receipt", amount_paisa: 50000, created_by: "owner", business_date: DATE },
];

test("branch entries are charged to their actor's counter only, owner unattributed", () => {
  const a = summarizeDrawerAttribution(entries, sessions, saleCounters);
  assert.equal(a.counters.get(1)?.expenses_paisa, 30000);
  assert.equal(a.counters.get(1)?.supplier_payments_paisa, 70000);
  assert.equal(a.counters.get(2)?.expenses_paisa, 20000);
  assert.equal(a.counters.get(2)?.supplier_payments_paisa, 0);
  // Owner worked no counter: charged to NO counter.
  assert.equal(a.unattributed.expenses_paisa, 100000);
  assert.equal(a.unattributed.supplier_payments_paisa, 400000);
  assert.equal(a.unattributed.customer_receipts_paisa, 50000);
  assert.equal(a.unattributed.net_paisa, -450000);
  // Branch = Σ counters + unattributed, exact.
  assert.equal(a.branch.expenses_paisa, 150000);
  assert.equal(a.branch.supplier_payments_paisa, 470000);
  assert.equal(
    a.branch.net_paisa,
    (a.counters.get(1)?.net_paisa ?? 0) +
      (a.counters.get(2)?.net_paisa ?? 0) +
      a.unattributed.net_paisa,
  );
});

test("counter drawer = own float + own cash sale (split leg in) + own receiving − own payments; branch ties", () => {
  const a = summarizeDrawerAttribution(entries, sessions, saleCounters);
  // Counter 1: float Rs1,000, cash sale Rs5,000 (incl. split
  // cash leg Rs2,000), receiving Rs500, own expense/supplier.
  const c1 = cashYouShouldHavePaisa({
    floatPaisa: 100000,
    cashSalePaisa: 500000,
    moneyReceivedPaisa: a.counters.get(1)?.customer_receipts_paisa ?? 0,
    receivingPaisa: 50000,
    expensesPaisa: a.counters.get(1)?.expenses_paisa ?? 0,
    supplierPaymentsPaisa: a.counters.get(1)?.supplier_payments_paisa ?? 0,
    safeDropsPaisa: 0,
  });
  assert.equal(c1, 550000);
  // Counter 2: float Rs1,000, cash Rs3,000, own expense Rs200.
  const c2 = cashYouShouldHavePaisa({
    floatPaisa: 100000,
    cashSalePaisa: 300000,
    moneyReceivedPaisa: 0,
    expensesPaisa: a.counters.get(2)?.expenses_paisa ?? 0,
    safeDropsPaisa: 0,
  });
  assert.equal(c2, 380000);
  // Branch drawer = counters + owner/unattributed, exact.
  assert.equal(c1 + c2 + a.unattributed.net_paisa, 480000);
  // Head Office Rs5,000 from counter 1 fits its true drawer
  // (the old branch-charged drawer read Rs800 and refused it).
  assert.equal(movementWithinDrawerPaisa(500000, c1), true);
});

function sale(partial: Partial<DayCloseSaleRow>): DayCloseSaleRow {
  return {
    branch_id: "b1",
    branch_name: "Branch 1",
    counter_no: 1,
    cashier_user_id: "counter1",
    cashier_name: "Counter 1",
    status: "completed",
    payment_method: "cash",
    subtotal_paisa: 0,
    discount_paisa: 0,
    total_paisa: 0,
    ...partial,
  };
}

test("split bill cash leg Rs2,000 is in the counter cash sale / drawer", () => {
  const summary = summarizeDayClose([
    sale({
      payment_method: "split",
      subtotal_paisa: 500000,
      total_paisa: 500000,
      split_legs: [
        { method: "cash", amountPaisa: 200000 },
        { method: "card", amountPaisa: 300000 },
      ],
    }),
    sale({ subtotal_paisa: 300000, total_paisa: 300000, amount_received_paisa: 300000 }),
  ]);
  assert.equal(summary.consolidated.cash_paisa, 500000);
  assert.equal(summary.counters[0].cash_paisa, 500000);
  assert.equal(summary.consolidated.card_paisa, 300000);
});

test("Gross Sales is before-discount, returned items out: 16,020 − Discount 0 = Net Sales 16,020 everywhere", () => {
  const rows = [
    sale({
      subtotal_paisa: 1722000,
      total_paisa: 1722000,
      amount_received_paisa: 1722000,
      returned_paisa: 120000,
      returned_refund_paisa: 120000,
      returned_gross_paisa: 120000,
    }),
  ];
  const summary = summarizeDayClose(rows);
  // (Dec 31) Gross Sales = subtotal 17,220 − returned lines'
  // gross 1,200 = 16,020 (the before-discount figure, returned
  // items already out); discount is 0, so Net Sales is the same.
  assert.equal(summary.consolidated.gross_sales_paisa, 1602000);
  assert.equal(summary.consolidated.gross_sales_paisa, summary.consolidated.gross_paisa);
  assert.equal(summary.consolidated.returns_paisa, 120000);
  assert.equal(summary.consolidated.net_sales_paisa, 1602000);
  assert.equal(
    summary.consolidated.gross_sales_paisa -
      summary.consolidated.discount_paisa,
    summary.consolidated.net_sales_paisa,
  );
  // Sales report rows carry the same three figures (not dropped).
  const report = summarizeRetailSales(
    rows.map((r) => ({ ...r, branch_id: "b1", sale_date: DATE })),
    "day",
  );
  assert.equal(report.rows[0].gross_sales_paisa, 1602000);
  assert.equal(report.rows[0].returns_paisa, 120000);
  assert.equal(report.rows[0].net_sales_paisa, 1602000);
  assert.equal(report.totals.net_sales_paisa, 1602000);
});

test("manual return attributed to a counter ties counter + branch; unattributed stays consolidated", () => {
  const summary = summarizeDayClose(
    [sale({ subtotal_paisa: 100000, total_paisa: 100000, amount_received_paisa: 100000 })],
    [
      {
        cashier_user_id: "counter1",
        cashier_name: "Counter 1",
        total_paisa: 10000,
        refund_paisa: 10000,
        counter_no: 1,
        branch_id: "b1",
      },
      {
        cashier_user_id: "owner",
        cashier_name: "Owner",
        total_paisa: 5000,
        refund_paisa: 5000,
        counter_no: null,
        branch_id: "b1",
      },
    ],
  );
  assert.equal(summary.counters[0].cash_paisa, 90000);
  assert.equal(summary.consolidated.cash_paisa, 85000);
  assert.equal(summary.consolidated.gross_sales_paisa, 100000);
  assert.equal(summary.consolidated.returns_paisa, 15000);
  assert.equal(summary.consolidated.net_sales_paisa, 85000);
});

test("cash list carries no purchase return; dashboard/sales fetch returns", () => {
  const dayClose = readFileSync(
    new URL("../app/api/retail/day-close/route.ts", import.meta.url),
    "utf8",
  );
  const owner = readFileSync(
    new URL("../app/api/retail/day-close/owner/route.ts", import.meta.url),
    "utf8",
  );
  // Cancelled/sent purchase returns move no drawer cash and must
  // not sit in My Today / Day Close cash in/out (was -300,000).
  assert.ok(!dayClose.includes("purchase_return_cancelled"));
  assert.ok(!owner.includes("purchase_return_cancelled"));
  const dashboard = readFileSync(
    new URL("../app/api/retail/dashboard/route.ts", import.meta.url),
    "utf8",
  );
  const salesReport = readFileSync(
    new URL("../app/api/retail/reports/sales/route.ts", import.meta.url),
    "utf8",
  );
  assert.ok(dashboard.includes("returned_paisa"));
  assert.ok(salesReport.includes("returned_paisa"));
  // Counter drawer store attributes, never branch-charges.
  const countsStore = readFileSync(
    new URL("./retail-cash-counts-store.ts", import.meta.url),
    "utf8",
  );
  assert.ok(countsStore.includes("fetchDrawerAttribution"));
});

test("owner office entries never charge a counter the owner opened", () => {
  const ownerSessions = [
    { counter_no: 78, opened_by: "owner", business_date: DATE, branch_id: "b1", opened_at: "2026-12-15T04:00:00Z" },
  ];
  const a = summarizeDrawerAttribution(
    [
      { kind: "supplier_payment", amount_paisa: 777700, created_by: "owner", created_by_role: "owner", business_date: DATE, created_at: "2026-12-15T10:00:00Z" },
      { kind: "customer_receipt", amount_paisa: 666600, created_by: "owner", created_by_role: "owner", business_date: DATE, created_at: "2026-12-15T10:05:00Z" },
    ],
    ownerSessions,
    [{ cashier_user_id: "owner", counter_no: 78, business_date: DATE, branch_id: "b1" }],
  );
  assert.equal(a.counters.get(78), undefined);
  assert.equal(a.unattributed.supplier_payments_paisa, 777700);
  assert.equal(a.unattributed.customer_receipts_paisa, 666600);
  // Counter 78 drawer: float Rs500 + cash sale Rs3,000 = Rs3,500 exact.
  assert.equal(
    cashYouShouldHavePaisa({ floatPaisa: 50000, cashSalePaisa: 300000, moneyReceivedPaisa: 0, expensesPaisa: 0, supplierPaymentsPaisa: 0, safeDropsPaisa: 0 }),
    350000,
  );
});

test("till identity: Owner expense/payment Owner till par, Owner 2 alag, counter mix nahi (Dec 17)", () => {
  const a = summarizeDrawerAttribution(
    [
      { kind: "expense", amount_paisa: 150000, created_by: "owner", created_by_role: "owner", till_counter_no: 99, business_date: DATE },
      { kind: "supplier_payment", amount_paisa: 400000, created_by: "owner", created_by_role: "owner", till_counter_no: 99, business_date: DATE },
      { kind: "customer_receipt", amount_paisa: 300000, created_by: "owner2", created_by_role: "owner", till_counter_no: 98, business_date: DATE },
      { kind: "expense", amount_paisa: 20000, created_by: "counter1", till_counter_no: 1, business_date: DATE },
    ],
    [],
    [],
  );
  assert.equal(a.counters.get(99)?.expenses_paisa, 150000);
  assert.equal(a.counters.get(99)?.supplier_payments_paisa, 400000);
  assert.equal(a.counters.get(98)?.customer_receipts_paisa, 300000);
  assert.equal(a.counters.get(1)?.expenses_paisa, 20000);
  assert.equal(a.unattributed.net_paisa, 0);
});

test("stale owner till 1: rent Rs2,222 Counter 1 drawer mein nahi (Dec 17)", () => {
  const a = summarizeDrawerAttribution(
    [
      { kind: "expense", amount_paisa: 222200, created_by: "owner", created_by_role: "owner", till_counter_no: 1, business_date: DATE },
    ],
    [],
    [],
  );
  assert.equal(a.counters.get(1), undefined);
  assert.equal(a.unattributed.expenses_paisa, 222200);
  // Counter 1 float Rs1,770 with no sale/expense stays Rs1,770,
  // never -Rs452 from somebody else's rent.
  assert.equal(
    cashYouShouldHavePaisa({ floatPaisa: 177000, cashSalePaisa: 0, moneyReceivedPaisa: 0, expensesPaisa: 0, supplierPaymentsPaisa: 0, safeDropsPaisa: 0 }),
    177000,
  );
});
