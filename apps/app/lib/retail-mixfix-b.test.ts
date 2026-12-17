// Mix audit Dec 17, slice B guard tests. Exact figures where the
// bug was arithmetic; source guards where the bug was a missing
// gate (route wiring cannot run without a DB in unit tests).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  EXPORT_KIND_PERMISSION,
  exportKindPermissions,
} from "./retail-export-permissions.ts";
import { RETAIL_EXPORT_KINDS } from "./retail-csv.ts";
import {
  effectivePermissions,
  legacyPermissionsForRole,
} from "./retail-permissions-core.ts";
import { reportBranchDecision } from "./retail-report-branch.ts";
import { allReports } from "./retail-reports-hub.ts";
import { pickTillCounterNo } from "./retail-device-counter.ts";
import {
  counterHistoryMoneyBySession,
  counterHistorySaleBuckets,
  counterSessionKey,
  normalizeSessionStatuses,
  summarizeCounterHistory,
  type CounterSessionHistoryRow,
} from "./retail-counter-history.ts";

const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");

test("B1: every export kind needs its screen tick, builder needs custom-reports", () => {
  // No kind is left on export_data alone.
  assert.deepEqual(
    Object.keys(EXPORT_KIND_PERMISSION).sort(),
    [...RETAIL_EXPORT_KINDS].sort(),
  );
  const hubIds = new Set(allReports().map((r) => r.id));
  for (const [kind, tick] of Object.entries(EXPORT_KIND_PERMISSION)) {
    assert.ok(tick.length > 0, kind);
    if (tick.startsWith("report:")) {
      assert.ok(hubIds.has(tick.slice("report:".length)), `${kind} -> ${tick}`);
    }
  }
  assert.deepEqual(exportKindPermissions("income-statement", false), [
    "report:income-statement",
  ]);
  assert.deepEqual(exportKindPermissions("customers", true), [
    "customers_manage",
    "report:custom-reports",
  ]);
  // Route wiring: export_data AND the per-kind ticks, branch lock
  // resolved for every kind (not only filterable ones).
  const route = read("../app/api/retail/exports/[kind]/route.ts");
  assert.ok(route.includes("exportKindPermissions(kind, isBuilderExport)"));
  assert.ok(route.includes("Branch lock on EVERY kind"));
});

test("B1: counter legacy has no export_data and no report ticks; owner full", () => {
  const counter = legacyPermissionsForRole("counter");
  assert.ok(!counter.includes("export_data"));
  assert.ok(!counter.some((k) => k.startsWith("report:")));
  assert.ok(!effectivePermissions("cashier", []).includes("export_data"));
  // Owner keeps everything; supervisor legacy keeps export.
  assert.ok(legacyPermissionsForRole("owner").includes("export_data"));
  assert.ok(legacyPermissionsForRole("supervisor").includes("export_data"));
  // Owner can still tick export for a counter user explicitly.
  assert.ok(
    effectivePermissions("cashier", [
      { permission: "export_data", allowed: true },
    ]).includes("export_data"),
  );
});

test("B2: report branch decision binds staff, owner keeps all-branches", () => {
  const b1 = "11111111-1111-1111-1111-111111111111";
  const b2 = "22222222-2222-2222-2222-222222222222";
  const staff = {
    isOwner: false,
    canSwitch: false,
    boundBranchId: b1,
    mainBranchId: b1,
    branches: [
      { id: b1, name: "Branch 1", is_active: true },
      { id: b2, name: "Branch 2", is_active: true },
    ],
  };
  // Absent = own branch, never all.
  assert.deepEqual(reportBranchDecision(staff, null), { branchId: b1 });
  assert.deepEqual(reportBranchDecision(staff, b1), { branchId: b1 });
  // Other branch / all refused; malformed id is a 400.
  assert.equal(
    (reportBranchDecision(staff, b2) as { status?: number }).status,
    403,
  );
  assert.equal(
    (reportBranchDecision(staff, "all") as { status?: number }).status,
    403,
  );
  assert.equal(
    (reportBranchDecision(staff, "nope") as { status?: number }).status,
    400,
  );
  const owner = { ...staff, isOwner: true, canSwitch: true, boundBranchId: null };
  assert.deepEqual(reportBranchDecision(owner, null), { branchId: null });
  assert.deepEqual(reportBranchDecision(owner, "all"), { branchId: null });
  assert.deepEqual(reportBranchDecision(owner, b2), { branchId: b2 });
  // Branch-switch ticked staff behave like the owner picker.
  const ticked = { ...staff, canSwitch: true, boundBranchId: null };
  assert.deepEqual(reportBranchDecision(ticked, "all"), { branchId: null });
});

test("B2: every report route resolves the branch lock", () => {
  const routes = [
    "account-ledger", "all-items", "audit", "audit-trail",
    "bank-deposits", "bank-summary", "bill-audit", "bill-profit",
    "card-banks", "cash-position", "consolidated",
    "customer-ageing", "customer-receipts", "customer-sales",
    "discounted-items", "exceptions", "expenses", "h-office",
    "income-statement", "insights", "inventory-worth",
    "manual-profits", "monthly", "owner-capital",
    "price-change-history", "product-profit", "purchase-returns",
    "purchases", "receivable-payable", "receiving",
    "return-items", "sales", "salesperson-sales", "stock-health",
    "supplier-payables", "supplier-payments", "suppliers", "tax",
    "tax-invoices", "top-selling", "transfers",
  ];
  for (const name of routes) {
    const src = read(`../app/api/retail/reports/${name}/route.ts`);
    assert.ok(
      src.includes("resolveReportBranch") ||
        src.includes("fetchActorBranchLock") ||
        src.includes("resolveReportScope"),
      `${name} has no branch lock`,
    );
  }
});

test("B5: cashier ?counter= override never opens another till", () => {
  // Counter 1 user asking for Counter 2 / Owner 99, manage or not.
  assert.equal(pickTillCounterNo({ identityCounterNo: 1, requestedCounterNo: 2, role: "cashier" }), 1);
  assert.equal(pickTillCounterNo({ identityCounterNo: 1, requestedCounterNo: 99, role: "cashier", manageCounter: true }), 1);
  assert.equal(pickTillCounterNo({ identityCounterNo: 2, requestedCounterNo: 1, role: "counter", manageCounter: true }), 2);
  // Owner/supervisor manage another counter only explicitly.
  assert.equal(pickTillCounterNo({ identityCounterNo: 99, requestedCounterNo: 2, role: "owner", manageCounter: true }), 2);
  assert.equal(pickTillCounterNo({ identityCounterNo: 99, requestedCounterNo: 2, role: "owner" }), 99);
  assert.equal(pickTillCounterNo({ identityCounterNo: 89, requestedCounterNo: 1, role: "supervisor", manageCounter: true }), 1);
  // Route wiring guards.
  const movements = read("../app/api/retail/cash/movements/route.ts");
  assert.ok(movements.includes("effectiveCounterNo"));
  assert.ok(movements.includes('params.get("manage") === "1"'));
  const z = read("../app/api/retail/day-close/z-report/route.ts");
  assert.ok(z.includes("effectiveCounterNo"));
  assert.ok(z.includes("pickTillCounterNo"));
  const counts = read("../app/api/retail/day-close/cash-counts/route.ts");
  assert.ok(counts.includes("ownCounterNo"));
  assert.ok(counts.includes("fetchCashCounts(client, date, requestedBranchId, ownCounterNo)"));
});

test("B3: Counter History buckets tie to drawer exact figures", () => {
  // Rupees x100 = paisa. Card 1000 refund 200 + partial cash
  // 1000 received 400 + JazzCash 1000 + split 1000 (cash 300 /
  // credit 700) => net 3800, cash 500, card 1000, credit 1300.
  const base = {
    branch_id: "b1",
    counter_no: 1,
    business_date: "2026-12-17",
    cashier_user_id: "u1",
    cashier_name: "Counter 1",
    status: "completed",
    subtotal_paisa: 100000,
    discount_paisa: 0,
    total_paisa: 100000,
  };
  const buckets = counterHistorySaleBuckets([
    { ...base, payment_method: "card", amount_received_paisa: 100000, returned_paisa: 20000, returned_refund_paisa: 20000 },
    { ...base, payment_method: "cash", amount_received_paisa: 40000 },
    { ...base, payment_method: "jazzcash", amount_received_paisa: 100000 },
    {
      ...base,
      payment_method: "split",
      amount_received_paisa: 30000,
      split_legs: [
        { method: "cash", amountPaisa: 30000 },
        { method: "credit", amountPaisa: 70000 },
      ],
    },
  ]);
  const b = buckets.get(counterSessionKey("b1", 1, "2026-12-17"))!;
  assert.equal(b.bills, 4);
  assert.equal(b.net_sales_paisa, 380000);
  assert.equal(b.cash_sales_paisa, 50000);
  assert.equal(b.card_sales_paisa, 100000);
  assert.equal(b.credit_sales_paisa, 130000);
  assert.equal(b.jazzcash_sales_paisa, 100000);
  assert.equal(
    b.cash_sales_paisa + b.card_sales_paisa + b.credit_sales_paisa + b.jazzcash_sales_paisa,
    b.net_sales_paisa,
  );
});

test("B4: attribution role guard, legacy dedupe, null actor", () => {
  const date = "2026-12-17";
  const sessions = [
    { counter_no: 1, opened_by: "legacy", business_date: date, opened_at: "2026-12-17T08:00:00Z", branch_id: "b1" },
    { counter_no: 2, opened_by: "legacy", business_date: date, opened_at: "2026-12-17T09:00:00Z", branch_id: "b1" },
  ];
  const triples = sessions.map((x) => ({ branch_id: "b1", counter_no: x.counter_no, business_date: date }));
  const entry = (p: Record<string, unknown>) => ({
    kind: "expense" as const,
    amount_paisa: 10000,
    created_by: "x",
    business_date: date,
    branch_id: "b1",
    ...p,
  });
  const buckets = counterHistoryMoneyBySession(
    [
      // Owner with stale Counter 1 till stamp: never Counter 1.
      entry({ created_by: "owner", created_by_role: "owner", till_counter_no: 1 }),
      // Legacy actor opened both counters, no timestamp proof:
      // exactly once or not at all — never both sessions.
      entry({ created_by: "legacy", created_by_role: "cashier", amount_paisa: 20000 }),
      // Null actor with recorded till stamp: attributed.
      entry({ created_by: null, till_counter_no: 2, amount_paisa: 30000 }),
      // Null actor, no stamp: unattributed, not dropped onto a till.
      entry({ created_by: null, amount_paisa: 40000 }),
    ],
    sessions,
    [],
    triples,
  );
  const total = [...buckets.values()].reduce((sum, b) => sum + b.expenses_paisa, 0);
  assert.ok(total <= 50000, `no double-count, got ${total}`);
  assert.equal(buckets.get(counterSessionKey("b1", 1, date))?.expenses_paisa ?? 0, 0);
  assert.ok((buckets.get(counterSessionKey("b1", 2, date))?.expenses_paisa ?? 0) >= 30000);
});

test("B10: Session ON comes from current sessions, not filtered rows", () => {
  const row = (p: Partial<CounterSessionHistoryRow>): CounterSessionHistoryRow => ({
    id: "r1", branch_id: "b1", branch_name: "Branch 1", counter_no: 1,
    business_date: "2026-12-16", status: "closed", opened_by_name: "Counter 1",
    counted_by_name: null, opened_at: "2026-12-16T08:00:00Z", closed_at: null,
    opening_float_paisa: 0, bills: 0, net_sales_paisa: 0, cash_sales_paisa: 0,
    card_sales_paisa: 0, credit_sales_paisa: 0, jazzcash_sales_paisa: 0,
    easypaisa_sales_paisa: 0, bank_transfer_sales_paisa: 0,
    cash_on_delivery_sales_paisa: 0, expected_cash_paisa: null,
    counted_cash_paisa: 0, variance_paisa: 0, deposit_paisa: 0,
    next_float_paisa: null, expenses_paisa: 0, supplier_payments_paisa: 0,
    customer_receipts_paisa: 0, receiving_paisa: 0, head_office_out_paisa: 0,
    manual_return_refunds_paisa: 0, safe_drops_paisa: 0, bank_deposits_paisa: 0,
    drawer_expected_paisa: 0, ...p,
  });
  const yesterday = [row({})];
  const todayOpen = [row({
    id: "r2", business_date: "2026-12-17", status: "open",
    counted_cash_paisa: null, opened_at: "2026-12-17T08:00:00Z",
  })];
  const counters = summarizeCounterHistory(yesterday, [], "2026-12-17", todayOpen);
  assert.equal(counters[0].open_sessions, 1);
  assert.equal(counters[0].sessions, 1);
  // Filtered yesterday row itself stays Closed.
  assert.equal(normalizeSessionStatuses(yesterday, "2026-12-17", todayOpen)[0].status, "closed");
  // Today filtered + today open = ON.
  assert.equal(normalizeSessionStatuses(todayOpen, "2026-12-17", todayOpen)[0].status, "open");
  // Branch column + truncated flag wiring.
  const ui = read("../app/retail/dashboard/DashboardApp.tsx");
  assert.ok(ui.includes("<th className={th}>Branch</th>"));
  assert.ok(ui.includes('"Date","Branch","Till"'));
  assert.ok(ui.includes("narrow the date range for older sessions"));
  const route = read("../app/api/retail/dashboard/route.ts");
  assert.ok(route.includes("counterHistoryTruncated"));
  assert.ok(route.includes("counterHistorySaleBuckets"));
  assert.ok(route.includes("counterHistoryMoneyBySession"));
  assert.ok(!route.includes("JOIN users actor ON actor.id = e.created_by"));
});
