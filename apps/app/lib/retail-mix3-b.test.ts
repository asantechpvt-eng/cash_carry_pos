// Mix3 Dec 18, slice B guard tests: reports / My Today / Day
// Close / Shift Close / Counter History / dashboard / exports /
// ledgers branch+counter isolation, exact figures tie on every
// surface. Arithmetic tests where the bug was arithmetic; source
// guards where the bug was missing route wiring.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { summarizeDayClose, type DayCloseSaleRow } from "./retail-day-close.ts";
import {
  buildXonaDailySeries,
  summarizeRetailSales,
  type RetailReportSaleRow,
} from "./retail-dashboard.ts";
import {
  attributeDrawerEntry,
  actorCountersForDate,
} from "./retail-drawer-attribution.ts";
import { resolveReportScope } from "./retail-counter-session.ts";
import {
  counterSessionKey,
  synthesizeMissingSessionRows,
  type CounterSessionHistoryRow,
} from "./retail-counter-history.ts";
import { summarizeSaleRows } from "./retail-sales-page.ts";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

const sale = (over: Partial<RetailReportSaleRow>): RetailReportSaleRow => ({
  status: "completed",
  payment_method: "cash",
  total_paisa: 100000,
  subtotal_paisa: 100000,
  discount_paisa: 0,
  counter_no: 1,
  branch_id: "branch-1",
  branch_name: "Branch 1",
  sale_date: "2026-12-17",
  cashier_user_id: "cashier-1",
  cashier_name: "Counter 1",
  ...over,
});

test("manual refund ties counter bucket = sum of its cashiers (exact)", () => {
  const rows: DayCloseSaleRow[] = [sale({})];
  const manual = [
    {
      counter_no: 1,
      branch_id: "branch-1",
      cashier_user_id: "cashier-1",
      cashier_name: "Counter 1",
      total_paisa: 7000, refund_paisa: 7000,
      business_date: "2026-12-17",
    },
  ];
  const s = summarizeDayClose(rows, manual);
  const counter = s.counters.find((c) => c.counter_no === 1)!;
  assert.equal(counter.net_sales_paisa, 93000);
  assert.equal(counter.cash_paisa, 93000);
  assert.equal(
    counter.cashiers.reduce((a, c) => a + c.net_sales_paisa, 0),
    counter.net_sales_paisa,
  );
  assert.equal(s.consolidated.net_sales_paisa, 93000);
});

test("void refund paid elsewhere keeps sale-day cash (248 partition)", () => {
  const rows: DayCloseSaleRow[] = [
    sale({ status: "void", total_paisa: 50000, void_refund_elsewhere_paisa: 50000 }),
    sale({ total_paisa: 20000 }),
  ];
  const s = summarizeDayClose(rows);
  assert.equal(s.consolidated.voids_paisa, 50000);
  assert.equal(s.consolidated.cash_paisa, 70000); // 20000 sale + 50000 counted, refunded elsewhere
  assert.equal(s.consolidated.net_sales_paisa, 20000);
});

test("dashboard/sales core ties Day Close with manual + elsewhere (exact)", () => {
  const rows = [
    sale({ total_paisa: 100000, returned_paisa: 10000, returned_refund_paisa: 10000, returned_refund_elsewhere_paisa: 4000 }),
    sale({ counter_no: 2, branch_id: "branch-2", branch_name: "Branch 2", total_paisa: 30000 }),
  ];
  const manual = [
    { counter_no: 1, branch_id: "branch-1", cashier_user_id: "cashier-1", cashier_name: "Counter 1", total_paisa: 7000, refund_paisa: 7000, business_date: "2026-12-17" },
    { counter_no: null, branch_id: null, cashier_user_id: "owner-1", cashier_name: null, total_paisa: 3000, refund_paisa: 3000, business_date: "2026-12-17" },
  ];
  const dc = summarizeDayClose(rows, manual);
  const byBranch = summarizeRetailSales(rows, "branch", manual);
  // Net: 100000-10000 + 30000 - 7000 - 3000 = 110000 everywhere.
  assert.equal(dc.consolidated.net_sales_paisa, 110000);
  assert.equal(byBranch.totals.net_sales_paisa, 110000);
  // Cash: branch1 100000-(10000-4000)-7000=87000, branch2 30000,
  // unattributed manual only in totals: 87000+30000-3000=114000.
  assert.equal(dc.consolidated.cash_paisa, 114000);
  assert.equal(byBranch.totals.cash_paisa, 114000);
  const b1 = byBranch.rows.find((g) => g.key === "branch-1")!;
  assert.equal(b1.net_sales_paisa, 83000);
  assert.equal(b1.cash_paisa, 87000);
  const byDay = summarizeRetailSales(rows, "day", manual);
  assert.equal(byDay.rows[0].net_sales_paisa, 110000);
  const byCounter = summarizeRetailSales(rows, "counter", manual);
  assert.equal(byCounter.totals.net_sales_paisa, 110000);
  assert.equal(
    byCounter.rows.find((g) => g.key === "branch-1::1")!.net_sales_paisa,
    83000,
  );
});

test("cash-only manual refund hits cash, never net sales", () => {
  const rows = [sale({ total_paisa: 40000 })];
  const manual = [
    { counter_no: 1, branch_id: "branch-1", cashier_user_id: "cashier-1", cashier_name: "Counter 1", total_paisa: 5000, refund_paisa: 5000, cash_only: true, business_date: "2026-12-17" },
  ];
  const dc = summarizeDayClose(rows, manual);
  const dash = summarizeRetailSales(rows, "branch", manual);
  assert.equal(dc.consolidated.net_sales_paisa, 40000);
  assert.equal(dash.totals.net_sales_paisa, 40000);
  assert.equal(dc.consolidated.cash_paisa, 35000);
  assert.equal(dash.totals.cash_paisa, 35000);
});

test("Xona daily series nets manual returns on the paying day", () => {
  const series = buildXonaDailySeries({
    sales: [{ date: "2026-12-17", status: "completed", total_paisa: 100000, returned_paisa: 0 }],
    items: [{ date: "2026-12-17", product_id: "p1", product_name: "Item", base_qty: 1, cost_paisa: 60000 }],
    from: "2026-12-17",
    to: "2026-12-17",
    manualReturns: [
      { cashier_user_id: "c1", cashier_name: null, business_date: "2026-12-17", total_paisa: 7000, refund_paisa: 7000 },
      { business_date: "2026-12-17", total_paisa: 5000, refund_paisa: 5000, cash_only: true },
    ],
  });
  assert.equal(series[0].sales_paisa, 93000);
  assert.equal(series[0].profit_paisa, 33000);
});

test("attribution never charges another branch's same-number counter", () => {
  const entry = {
    kind: "expense" as const,
    amount_paisa: 2500,
    created_by: "user-1",
    created_by_role: "supervisor",
    branch_id: "branch-1",
    business_date: "2026-12-17",
  };
  const sessions = [
    { counter_no: 1, opened_by: "user-1", business_date: "2026-12-17", branch_id: "branch-2" },
  ];
  assert.equal(attributeDrawerEntry(entry, sessions, []), null);
  const own = [
    { counter_no: 1, opened_by: "user-1", business_date: "2026-12-17", branch_id: "branch-1" },
  ];
  assert.equal(attributeDrawerEntry(entry, own, []), 1);
  // Legacy unknown branch keeps matching.
  assert.equal(
    attributeDrawerEntry({ ...entry, branch_id: null }, sessions, []),
    1,
  );
  const counters = actorCountersForDate(
    "user-1",
    "2026-12-17",
    sessions,
    [{ cashier_user_id: "user-1", counter_no: 2, business_date: "2026-12-17", branch_id: "branch-1" }],
    "branch-1",
  );
  assert.deepEqual(counters, [2]);
});

test("salesman/purchaser readers bind to own branch; explicit all refused", () => {
  for (const role of ["salesman", "purchaser", "stock_keeper", "karigar", "counter"]) {
    const ok = resolveReportScope({
      role,
      businessType: "retail",
      userBranchId: "branch-2",
      mainBranchId: "branch-1",
      userId: "u1",
    });
    assert.ok(!("error" in ok), role);
    if (!("error" in ok)) assert.equal(ok.scope.branchId, "branch-2");
    const all = resolveReportScope({
      role,
      businessType: "retail",
      userBranchId: "branch-2",
      mainBranchId: "branch-1",
      userId: "u1",
      requestedAll: true,
    });
    assert.ok("error" in all, role);
  }
});

test("Counter History synthesizes a row for a till with no session", () => {
  const key = counterSessionKey("branch-1", 3, "2026-12-17");
  const saleBuckets = new Map([
    [key, {
      bills: 2, net_sales_paisa: 45000, cash_sales_paisa: 45000,
      card_sales_paisa: 0, credit_sales_paisa: 0, jazzcash_sales_paisa: 0,
      easypaisa_sales_paisa: 0, bank_transfer_sales_paisa: 0,
      cash_on_delivery_sales_paisa: 0,
    }],
  ]);
  const moneyBuckets = new Map([
    [key, {
      expenses_paisa: 5000, supplier_payments_paisa: 0,
      customer_receipts_paisa: 2000, manual_return_refunds_paisa: 1000,
    }],
  ]);
  const rows = synthesizeMissingSessionRows(
    [] as CounterSessionHistoryRow[],
    saleBuckets,
    moneyBuckets,
    new Map(),
    new Map([["branch-1", "Branch 1"]]),
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].counter_no, 3);
  assert.equal(rows[0].branch_name, "Branch 1");
  assert.equal(rows[0].opened_at, null);
  assert.equal(rows[0].net_sales_paisa, 45000);
  // Drawer: 0 float + 45000 cash - 5000 expense + 2000 receipt - 1000 refund.
  assert.equal(rows[0].drawer_expected_paisa, 41000);
  // Existing session row is never duplicated.
  const again = synthesizeMissingSessionRows(rows, saleBuckets, moneyBuckets);
  assert.equal(again.length, 1);
});

test("sales page profit total is null when profit is stripped", () => {
  const totals = summarizeSaleRows([
    {
      status: "completed", total_paisa: 10000, profit_paisa: null,
      units: 1, amount_received_paisa: 10000, payment_method: "cash",
    } as never,
  ]);
  assert.equal(totals.profit_paisa, null);
  assert.equal(totals.total_paisa, 10000);
});

test("route wiring: profit strip, branch locks, manual/void tie", () => {
  const dash = read("../app/api/retail/dashboard/route.ts");
  assert.ok(dash.includes("voidRefundElsewhereSql(shift)"));
  assert.ok(dash.includes("synthesizeMissingSessionRows("));
  assert.ok(dash.includes("canSeeProfit"));
  const sales = read("../app/api/retail/reports/sales/route.ts");
  assert.ok(sales.includes("manualReturnRows("));
  assert.ok(sales.includes("voidRefundElsewhereSql(shift)"));
  const daily = read("../app/api/retail/daily-summary/route.ts");
  assert.ok(daily.includes("resolveReportScope"));
  assert.ok(daily.includes("profit_paisa: canSeeProfit"));
  const credit = read("../app/api/retail/credit/route.ts");
  assert.ok(credit.includes("resolveBoundBranch"));
  assert.ok(credit.includes("fetchCreditCustomers(client, branch.branchId)"));
  const custLedger = read("../app/api/retail/ledgers/customers/route.ts");
  assert.ok(custLedger.includes("fetchCreditCustomers(client, branch.branchId)"));
  const exportsRoute = read("../app/api/retail/exports/[kind]/route.ts");
  assert.ok(exportsRoute.includes("voidRefundElsewhereSql(await fetchShiftSettings(client))"));
  assert.ok(exportsRoute.includes("canSeeProfit ? months"));
  const owner = read("../app/api/retail/day-close/owner/route.ts");
  assert.ok(owner.includes('requestedAll: branchParam === "all",'));
  assert.ok(!owner.includes('branchParam === "all" || branchParam === null'));
  const salesList = read("../app/api/retail/sales/route.ts");
  assert.ok(salesList.includes("profit_paisa: null"));
});
