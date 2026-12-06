// @ts-nocheck — executed by Node's type-stripping test runner (like
// lib/payroll.test.ts); the ".ts" import extensions below are
// required by that runner and this file is never imported by the Next
// app, so it stays out of the app typecheck.
// Unit tests for Staff Self Orders (052) — the pure core in
// lib/staff-self-orders-core.ts: the permission matrix (rider
// explicitly included as a creator), the tender identity, the
// pending guard, and the dues arithmetic, including the full rider
// flow: create (pending, not a sale) → cashier confirm (the salary-
// deduction tender) → the rider's dues total → the payroll settle
// split the finalize applies (lib/payroll-math.ts, shared with
// tracked advances). Run with:
//   node --test lib/staff-self-orders.test.ts
// The DB-backed end-to-end proof (real orders through the HTTP API
// on staging) is the staging drive, not this suite — same split as
// payroll (see lib/payroll.test.ts header).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SELF_ORDER_TENDER_NAME,
  SELF_ORDER_TENDER_TYPE,
  SELF_ORDER_CREATOR_ROLES,
  SELF_ORDER_DECIDE_ROLES,
  SELF_ORDER_RECORD_ROLES,
  canCreateSelfOrder,
  canDecideSelfOrder,
  canViewSelfOrderRecord,
  isSelfOrder,
  isPendingSelfOrder,
  selfOrderConversionRefusal,
  isValidPeriod,
  currentPeriod,
  summarizeSelfOrders,
} from "./staff-self-orders-core.ts";
import { STAFF_ROLES } from "./staff-roles.ts";
import { allocateSettlement, computeAdvanceDeduction } from "./payroll-math.ts";

// --- tender identity ---------------------------------------------------------

test("tender: the salary-deduction label is exact and never reads as cash", () => {
  assert.equal(SELF_ORDER_TENDER_NAME, "Staff Self Order — Salary Deduction");
  assert.equal(SELF_ORDER_TENDER_TYPE, "staff_self");
  // Session/Z expected cash sums cash-type payments only — a
  // 'staff_self' snapshot can never inflate the drawer.
  assert.notEqual(SELF_ORDER_TENDER_TYPE, "cash");
});

// --- permission matrix ---------------------------------------------------------

test("permissions: EVERY staff role can create — rider explicitly included", () => {
  for (const role of STAFF_ROLES) {
    assert.equal(canCreateSelfOrder(role), true, `${role} must be able to create`);
  }
  // The rider is a full staff member (owner's ruling): named, not implied.
  assert.ok(SELF_ORDER_CREATOR_ROLES.includes("rider"));
  assert.deepEqual([...SELF_ORDER_CREATOR_ROLES], [...STAFF_ROLES]);
  // Fail-closed for anything that is not a staff role.
  for (const bad of [null, undefined, "", "customer", "platform_admin", "manager", "RIDER "]) {
    assert.equal(canCreateSelfOrder(bad), false, `${String(bad)} must not create`);
  }
});

test("permissions: only cashier/supervisor/owner decide — a rider cannot confirm, not even his own", () => {
  for (const role of ["owner", "supervisor", "cashier"]) {
    assert.equal(canDecideSelfOrder(role), true, role);
  }
  for (const role of ["rider", "waiter", "kitchen", null, undefined, ""]) {
    assert.equal(canDecideSelfOrder(role), false, String(role));
  }
  assert.deepEqual([...SELF_ORDER_DECIDE_ROLES], ["owner", "supervisor", "cashier"]);
});

test("permissions: the record is owner + supervisor only", () => {
  assert.equal(canViewSelfOrderRecord("owner"), true);
  assert.equal(canViewSelfOrderRecord("supervisor"), true);
  for (const role of ["cashier", "rider", "waiter", "kitchen", null]) {
    assert.equal(canViewSelfOrderRecord(role), false, String(role));
  }
  assert.deepEqual([...SELF_ORDER_RECORD_ROLES], ["owner", "supervisor"]);
});

// --- pending guard -------------------------------------------------------------

test("guard: pending detection rides self_status, never the plain order status", () => {
  assert.equal(isPendingSelfOrder({ staff_self_by: "u1", self_status: "pending", status: "open" }), true);
  assert.equal(isPendingSelfOrder({ staff_self_by: "u1", self_status: "confirmed", status: "paid" }), false);
  assert.equal(isPendingSelfOrder({ staff_self_by: "u1", self_status: "rejected", status: "rejected" }), false);
  // An ordinary order is never a self order, whatever its status.
  assert.equal(isSelfOrder({ staff_self_by: null, self_status: "none", status: "open" }), false);
  assert.equal(isPendingSelfOrder({ staff_self_by: null, self_status: null, status: "open" }), false);
  // The DB CHECK forbids identity without a state; the helper agrees.
  assert.equal(isSelfOrder({ staff_self_by: "u1", self_status: "none", status: "open" }), false);
});

// --- periods -------------------------------------------------------------------

test("period: YYYY-MM validated strictly; current period is Karachi's", () => {
  assert.equal(isValidPeriod("2026-10"), true);
  assert.equal(isValidPeriod("2026-01"), true);
  for (const bad of ["2026-13", "2026-00", "2026-1", "26-10", "abcd-ef", "", null, undefined, 202610]) {
    assert.equal(isValidPeriod(bad), false, String(bad));
  }
  // 2026-10-31 20:30 UTC is already 2026-11-01 01:30 in Karachi.
  assert.equal(currentPeriod(new Date("2026-10-31T20:30:00Z")), "2026-11");
  assert.equal(currentPeriod(new Date("2026-10-19T01:00:00Z")), "2026-10");
});

// --- dues arithmetic -------------------------------------------------------------

test("dues: only confirmed-and-paid counts; pending and rejected never do", () => {
  const rows = [
    { self_status: "pending", status: "open", grand_total_paisa: 50_000 },
    { self_status: "confirmed", status: "paid", grand_total_paisa: 185_000 },
    { self_status: "confirmed", status: "paid", grand_total_paisa: "75000" }, // pg bigint arrives as string
    { self_status: "confirmed", status: "refunded", grand_total_paisa: 40_000 }, // refunded: due already reversed
    { self_status: "rejected", status: "rejected", grand_total_paisa: 60_000 },
    { self_status: "none", status: "paid", grand_total_paisa: 999_999 }, // ordinary sale: not ours
  ];
  const t = summarizeSelfOrders(rows);
  assert.deepEqual(t, {
    pending_orders: 1,
    pending_paisa: 50_000,
    due_orders: 2,
    due_paisa: 260_000,
    rejected_orders: 1,
  });
});

// --- THE RIDER FLOW ---------------------------------------------------------------
// A rider (between deliveries, on his own login) punches a self order;
// the cashier confirms it; the amount becomes the rider's salary due.

test("rider flow: create → pending (not a sale) → cashier confirm → tender → rider's dues total", () => {
  const RIDER = "rider-user-id";
  const WAITER = "waiter-user-id";
  const TOTAL = 185_000; // Rs 1,850

  // 1 — CREATE: the rider may create; the waiter may too; the decider
  // is someone else entirely.
  assert.equal(canCreateSelfOrder("rider"), true);
  assert.equal(canDecideSelfOrder("rider"), false, "the rider cannot confirm his own order");
  assert.equal(canDecideSelfOrder("cashier"), true);

  // The row exactly as the server stamps it at creation (identity
  // from the session — the request body cannot name anyone).
  const created = {
    staff_self_by: RIDER,
    staff_self_name: "Rider Ahmed",
    self_status: "pending",
    status: "open",
    grand_total_paisa: TOTAL,
  };

  // 2 — PENDING: visible in the rider's own list as awaiting
  // confirmation; NOT a sale (status 'open', no payment) and NOT
  // yet a due.
  assert.equal(isPendingSelfOrder(created), true);
  let mine = summarizeSelfOrders([created]);
  assert.equal(mine.pending_paisa, TOTAL);
  assert.equal(mine.due_paisa, 0);

  // 3 — CONFIRM writes exactly one payment: the dedicated tender,
  // for the full stored total, no change, never cash.
  const payment = {
    method_name_snapshot: SELF_ORDER_TENDER_NAME,
    method_type_snapshot: SELF_ORDER_TENDER_TYPE,
    amount_paisa: TOTAL,
    tendered_paisa: TOTAL,
    change_paisa: 0,
  };
  assert.equal(payment.method_name_snapshot, "Staff Self Order — Salary Deduction");
  assert.notEqual(payment.method_type_snapshot, "cash");
  assert.equal(payment.amount_paisa, created.grand_total_paisa);

  const confirmed = { ...created, self_status: "confirmed", status: "paid" };

  // 4 — DUES: the rider's own total is the order total, to the paisa.
  mine = summarizeSelfOrders([confirmed]);
  assert.equal(mine.due_orders, 1);
  assert.equal(mine.due_paisa, TOTAL);

  // 5 — SCOPE: another staff member's confirmed order in the same
  // row set never leaks into the rider's total — "mine" filters on
  // staff_self_by = session user, the predicate listMySelfOrders uses.
  const others = {
    staff_self_by: WAITER,
    staff_self_name: "Waiter Bilal",
    self_status: "confirmed",
    status: "paid",
    grand_total_paisa: 275_000,
  };
  const riderRows = [confirmed, others].filter((r) => r.staff_self_by === RIDER);
  assert.equal(summarizeSelfOrders(riderRows).due_paisa, TOTAL);
  assert.equal(summarizeSelfOrders([confirmed, others]).due_paisa, TOTAL + 275_000);

  // 6 — PAYROLL SETTLE: at finalize the rider's sheet deducts the
  // due with the shared tracked-balance rule — fully when the net
  // absorbs it, partially (rest carries) when it cannot.
  const balances = [{ id: "order-1", outstanding_paisa: TOTAL }];
  assert.equal(computeAdvanceDeduction(TOTAL, 500_000), TOTAL);
  assert.deepEqual(allocateSettlement(balances, TOTAL), [
    { advance_id: "order-1", amount_paisa: TOTAL },
  ]);
  const partial = computeAdvanceDeduction(TOTAL, 100_000);
  assert.equal(partial, 100_000);
  assert.deepEqual(allocateSettlement(balances, partial), [
    { advance_id: "order-1", amount_paisa: 100_000 },
  ]);
  assert.equal(TOTAL - partial, 85_000, "the unabsorbed rest carries forward");

  // 7 — REFUND REVERSAL: refunding the confirmed order through the
  // owner flow takes it out of the dues automatically.
  const refunded = { ...confirmed, status: "refunded" };
  assert.equal(summarizeSelfOrders([refunded]).due_paisa, 0);
});

test("reject path: a rejected self order is never a sale and never a due", () => {
  const rejected = {
    staff_self_by: "rider-user-id",
    self_status: "rejected",
    status: "rejected",
    grand_total_paisa: 90_000,
  };
  assert.equal(isSelfOrder(rejected), true);
  assert.equal(isPendingSelfOrder(rejected), false);
  const t = summarizeSelfOrders([rejected]);
  assert.equal(t.rejected_orders, 1);
  assert.equal(t.due_paisa, 0);
  assert.equal(t.pending_paisa, 0);
});

// --- conversion: a saved regular order becomes a self order -----------------

test("conversion: an open, unpaid regular order may convert", () => {
  assert.equal(
    selfOrderConversionRefusal({
      status: "open",
      self_status: "none",
      staff_self_by: null,
      type: "takeaway",
      payments_paisa: 0,
      customer_is_owner_khata: false,
    }),
    null,
  );
  assert.equal(
    selfOrderConversionRefusal({
      status: "open",
      self_status: "none",
      staff_self_by: null,
      type: "dine_in",
      payments_paisa: 0,
    }),
    null,
    "a dine-in order converts too — its table frees when the confirm pays it",
  );
});

test("conversion: a paid order can NEVER convert — status or any payment row", () => {
  const byStatus = selfOrderConversionRefusal({
    status: "paid",
    self_status: "none",
    staff_self_by: null,
    type: "takeaway",
    payments_paisa: 185_000,
  });
  assert.equal(byStatus?.code, "ALREADY_PAID");
  // Even an order still marked open is refused once money has landed
  // on it (a part payment is a payment).
  const byPayments = selfOrderConversionRefusal({
    status: "open",
    self_status: "none",
    staff_self_by: null,
    type: "takeaway",
    payments_paisa: 1,
  });
  assert.equal(byPayments?.code, "ALREADY_PAID");
});

test("conversion: an order that is already a self order is refused by state", () => {
  const pending = selfOrderConversionRefusal({
    status: "open",
    self_status: "pending",
    staff_self_by: "staff-1",
    type: "takeaway",
    payments_paisa: 0,
  });
  assert.equal(pending?.code, "ALREADY_SELF_ORDER");
  const decided = selfOrderConversionRefusal({
    status: "paid",
    self_status: "confirmed",
    staff_self_by: "staff-1",
    type: "takeaway",
    payments_paisa: 50_000,
  });
  assert.equal(decided?.code, "SELF_ORDER_DECIDED");
});

test("conversion: delivery, Owner Khata, held and closed orders are refused plainly", () => {
  const base = {
    self_status: "none",
    staff_self_by: null,
    payments_paisa: 0,
    customer_is_owner_khata: false,
  };
  assert.equal(
    selfOrderConversionRefusal({ ...base, status: "open", type: "delivery" })?.code,
    "SELF_ORDER_TYPE",
  );
  assert.equal(
    selfOrderConversionRefusal({
      ...base,
      status: "open",
      type: "takeaway",
      customer_is_owner_khata: true,
    })?.code,
    "OWNER_KHATA_ORDER",
  );
  assert.equal(
    selfOrderConversionRefusal({ ...base, status: "held", type: "takeaway" })?.code,
    "ORDER_ON_HOLD",
  );
  assert.equal(
    selfOrderConversionRefusal({ ...base, status: "voided", type: "takeaway" })?.code,
    "ORDER_NOT_OPEN",
  );
});
