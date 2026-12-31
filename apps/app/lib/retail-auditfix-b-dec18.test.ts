// Audit fix slice B (Dec 18, 2026) — hisaab mix guards.
// Exact figures: stamped history never moves drawer on a role
// change, the branch_switch tick never widens a counter to
// all-counters hisaab, a back-dated cash bill cannot rewrite a
// closed drawer, offline cashier/counter mismatch parks, a
// missing offline counter never defaults to Counter 1, and
// only till seats may void. No formula or figure changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { summarizeDrawerAttribution } from "./retail-drawer-attribution.ts";
import { resolveReportScope } from "./retail-counter-session.ts";
import { backdatedCashSaleRefusal } from "./retail-day-close-easy.ts";
import { resolveOfflineSaleCashier } from "./offline-sale-cashier-guard.ts";
import { receiveOfflineMoney } from "./offline-money-sync.ts";

const DATE = "2026-12-18";
const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");

test("B1: promoted Counter 1 stamped expense stays in Counter 1 drawer exact", () => {
  // Counter 1 user punched a Rs 2,222 cash expense + Rs 500
  // supplier payment stamped till 1, then was promoted to
  // supervisor (current role supervisor, current till 89).
  // History stays Counter 1: expenses 222200, supplier 50000,
  // net -272200. Nothing moves to 89 or unattributed.
  const a = summarizeDrawerAttribution(
    [
      {
        kind: "expense", amount_paisa: 222200, created_by: "ali",
        created_by_role: "supervisor", till_counter_no: 1,
        till_counter_stamped: true, branch_id: "b1", business_date: DATE,
      },
      {
        kind: "supplier_payment", amount_paisa: 50000, created_by: "ali",
        created_by_role: "supervisor", till_counter_no: 1,
        till_counter_stamped: true, branch_id: "b1", business_date: DATE,
      },
      {
        kind: "customer_receipt", amount_paisa: 100000, created_by: "ali",
        created_by_role: "owner", till_counter_no: 1,
        till_counter_stamped: true, branch_id: "b1", business_date: DATE,
      },
    ],
    [],
    [],
  );
  assert.equal(a.counters.get(1)?.expenses_paisa, 222200);
  assert.equal(a.counters.get(1)?.supplier_payments_paisa, 50000);
  assert.equal(a.counters.get(1)?.customer_receipts_paisa, 100000);
  assert.equal(a.counters.get(1)?.net_paisa, -172200);
  assert.equal(a.counters.get(89), undefined);
  assert.equal(a.counters.get(99), undefined);
  assert.equal(a.unattributed.net_paisa, 0);
  assert.equal(a.branch.net_paisa, -172200);
});

test("B1: unstamped fallback still role-guarded (stale till never charges)", () => {
  // No stamp on the row: till_counter_no is the actor's CURRENT
  // till. Owner with stale till 1 and supervisor with stale
  // till 1 stay unattributed exact; counter with stale till 99
  // stays unattributed. The Dec 17 rent guard is unchanged.
  const a = summarizeDrawerAttribution(
    [
      {
        kind: "expense", amount_paisa: 222200, created_by: "owner",
        created_by_role: "owner", till_counter_no: 1,
        till_counter_stamped: false, branch_id: "b1", business_date: DATE,
      },
      {
        kind: "expense", amount_paisa: 30000, created_by: "sup",
        created_by_role: "supervisor", till_counter_no: 1,
        branch_id: "b1", business_date: DATE,
      },
      {
        kind: "expense", amount_paisa: 40000, created_by: "c1",
        created_by_role: "counter", till_counter_no: 99,
        branch_id: "b1", business_date: DATE,
      },
    ],
    [],
    [],
  );
  assert.equal(a.counters.get(1), undefined);
  assert.equal(a.counters.get(99), undefined);
  assert.equal(a.unattributed.expenses_paisa, 292200);
  // Fetchers must carry the stamp flag, not only COALESCE.
  const store = read("./retail-drawer-attribution-store.ts");
  assert.ok(store.includes("(e.till_counter_no IS NOT NULL) AS till_counter_stamped"));
  assert.ok(store.includes("(t.till_counter_no IS NOT NULL) AS till_counter_stamped"));
  assert.ok(store.includes("(r.till_counter_no IS NOT NULL) AS till_counter_stamped"));
  const dayClose = read("../app/api/retail/day-close/route.ts");
  assert.ok(dayClose.includes("till_counter_stamped: r.till_counter_stamped === true"));
});

test("B2: branch_switch tick changes branch only, counter stays own hisaab", () => {
  const base = {
    businessType: "retail",
    userBranchId: "branch-1",
    mainBranchId: "branch-1",
    userId: "counter-1-user",
    permissions: ["branch_switch"],
  };
  // Ticked counter picking Branch 2: Branch 2, but still own
  // sales only — never all counters.
  const picked = resolveReportScope({
    ...base, role: "counter", requestedBranchId: "branch-2",
  });
  assert.ok("scope" in picked);
  assert.deepEqual(picked.scope, {
    branchId: "branch-2",
    counterNo: null,
    cashierUserId: "counter-1-user",
    cashierScoped: true,
    branchLocked: false,
  });
  // No branch picked: own branch, own hisaab (not all branches).
  const home = resolveReportScope({ ...base, role: "cashier" });
  assert.ok("scope" in home);
  assert.equal(home.scope.branchId, "branch-1");
  assert.equal(home.scope.cashierScoped, true);
  assert.equal(home.scope.cashierUserId, "counter-1-user");
  // All branches refused for a counter seat (same-number
  // counters across branches must never merge).
  const all = resolveReportScope({
    ...base, role: "counter", requestedAll: true,
  });
  assert.ok("error" in all);
  // Supervisor and owner scope unchanged by the tick.
  const sup = resolveReportScope({
    ...base, role: "supervisor", userId: "sup-user",
    requestedBranchId: "branch-2",
  });
  assert.ok("scope" in sup);
  assert.equal(sup.scope.branchId, "branch-2");
  assert.equal(sup.scope.cashierUserId, null);
  assert.equal(sup.scope.cashierScoped, false);
  const owner = resolveReportScope({
    ...base, role: "owner", userId: "owner-user", requestedAll: true,
  });
  assert.ok("scope" in owner);
  assert.equal(owner.scope.branchId, null);
  assert.equal(owner.scope.cashierScoped, false);
});

test("B3: back-dated cash bill after Shift Close is blocked exact", () => {
  const refusal = backdatedCashSaleRefusal({
    saleDate: "2026-12-17",
    shiftDate: DATE,
    paymentMethod: "cash",
    todaySessionClosed: true,
    counterNo: 1,
  });
  assert.equal(
    refusal,
    "This back-dated cash bill cannot be saved: the Counter 1 session " +
      "for today (2026-12-18) is already closed, and this cash would " +
      "change that closed drawer. Re-open the session from Shift Close " +
      "first, then save the bill.",
  );
  // Split bill with a cash leg is drawer cash too.
  assert.ok(
    backdatedCashSaleRefusal({
      saleDate: "2026-12-17", shiftDate: DATE, paymentMethod: "split",
      splitLegs: [
        { method: "cash", amountPaisa: 50000 },
        { method: "card", amountPaisa: 50000 },
      ],
      todaySessionClosed: true, counterNo: 2,
    })?.includes("Counter 2"),
  );
  // Session still open: back-dated entry keeps existing rules.
  assert.equal(
    backdatedCashSaleRefusal({
      saleDate: "2026-12-17", shiftDate: DATE, paymentMethod: "cash",
      todaySessionClosed: false, counterNo: 1,
    }),
    null,
  );
  // Non-cash back-dated bill moves no drawer cash.
  assert.equal(
    backdatedCashSaleRefusal({
      saleDate: "2026-12-17", shiftDate: DATE, paymentMethod: "card",
      todaySessionClosed: true, counterNo: 1,
    }),
    null,
  );
  // Current-shift bill is the open-session gate's job, not this.
  assert.equal(
    backdatedCashSaleRefusal({
      saleDate: DATE, shiftDate: DATE, paymentMethod: "cash",
      todaySessionClosed: true, counterNo: 1,
    }),
    null,
  );
  // The sale store enforces it in the transaction, reusing the
  // closed-bucket guard the cash-expense path uses.
  const store = read("./retail-sale-store.ts");
  assert.ok(store.includes("closedDrawerBucketError(client, {"));
  assert.ok(store.includes("backdatedCashSaleRefusal({"));
  assert.ok(store.includes("businessDate: shiftDate"));
});

test("B4: offline cashier/counter mismatch and unknown counter park", () => {
  // Stamped cashier now holds Counter 2, bill stamped Counter 1.
  const mismatch = resolveOfflineSaleCashier({
    counterNo: 1,
    stampedCashier: { id: "ali", fullName: "Ali", tillCounterNo: 2 },
    tillUser: { id: "counter-1-user" },
  });
  assert.equal(mismatch.cashierId, undefined);
  assert.equal(mismatch.status, 422);
  assert.ok(mismatch.error?.includes("parked for checking"));
  // Matching stamp lands as that cashier exact.
  assert.deepEqual(
    resolveOfflineSaleCashier({
      counterNo: 1,
      stampedCashier: { id: "ali", fullName: "Ali", tillCounterNo: 1 },
      tillUser: null,
    }),
    { cashierId: "ali" },
  );
  // No stamped cashier on live: the till holder is the cashier.
  assert.deepEqual(
    resolveOfflineSaleCashier({
      counterNo: 3, stampedCashier: null, tillUser: { id: "c3" },
    }),
    { cashierId: "c3" },
  );
  // Unknown counter parks — never the pinned owner sync user.
  const unknown = resolveOfflineSaleCashier({
    counterNo: 7, stampedCashier: null, tillUser: null,
  });
  assert.equal(unknown.cashierId, undefined);
  assert.equal(unknown.status, 422);
  assert.ok(unknown.error?.includes("Counter 7"));
  const route = read("../app/api/offline-sync/push/route.ts");
  assert.ok(route.includes("resolveOfflineSaleCashier({"));
  assert.ok(!route.includes("tillUser.rows[0]?.id ?? userId"));
  assert.ok(route.includes("no valid counter stamp"));
});

test("B5: offline movement/session-close without counter parks, never Counter 1", async () => {
  const client = {
    query: async () => {
      throw new Error("must park before any DB write");
    },
  };
  const deps = {} as never;
  const movement = await receiveOfflineMoney(client as never, {
    tenantId: "tenant", syncUserId: "sync", entity: "cash_movement",
    action: "upsert",
    payload: {
      id: "00000000-0000-4000-8000-000000000301",
      businessDate: DATE, kind: "receiving", amountPaisa: 750000,
      // counterNo missing on purpose
    },
    deps,
  });
  assert.ok("error" in movement);
  assert.equal(movement.status, 422);
  const close = await receiveOfflineMoney(client as never, {
    tenantId: "tenant", syncUserId: "sync", entity: "session_close",
    action: "upsert",
    payload: {
      id: "00000000-0000-4000-8000-000000000302",
      businessDate: DATE, countedCashPaisa: 500000,
      // counterNo missing on purpose
    },
    deps,
  });
  assert.ok("error" in close);
  assert.equal(close.status, 422);
  const sync = read("./offline-money-sync.ts");
  assert.ok(!sync.includes("if (v === null || v === undefined) return 1;"));
});

test("B6: void route role gate — till seats only, tick + password approval unchanged", () => {
  const route = read("../app/api/retail/sales/[id]/void/route.ts");
  assert.ok(route.includes('const ROLES = ["owner", "supervisor", "cashier"]'));
  const roleAt = route.indexOf("requireRole(session, [...ROLES])");
  const permAt = route.indexOf('requirePermission(session, "void_bill")');
  assert.ok(roleAt > 0, "requireRole enforced");
  assert.ok(permAt > roleAt, "void_bill tick still checked after role");
  assert.ok(route.includes("verifySupervisorPassword"), "password approval unchanged");
});
