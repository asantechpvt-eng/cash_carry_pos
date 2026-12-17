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
