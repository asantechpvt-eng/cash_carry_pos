// @ts-nocheck — executed by Node's type-stripping test runner (same
// style as lib/payroll.test.ts); the ".ts" import extensions below
// are required by that runner and this file is never imported by the
// Next app. Run with: node --test lib/finance-roles.test.ts
//
// Pins the finance permission matrix (lib/finance-roles.ts) — the
// same constants the API routes and the sidebar import, so a green
// run here means the deployed gates really are this matrix.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ACCOUNTING_BOOKS_ROLES,
  ACCOUNTING_DASHBOARD_ROLES,
  LEAVE_DECIDE_ROLES,
  OWNER_ONLY_ROLES,
  PAYROLL_ROLES,
  canViewSalarySlip,
  payrollAdminRolesForBusinessType,
  payrollRolesForBusinessType,
} from "./finance-roles.ts";
import { STAFF_ROLES, STAFF_ROLE_LABELS, isStaffRole } from "./staff-roles.ts";

const OPERATIONAL = ["cashier", "waiter", "kitchen", "rider"];

test("accountant is a creatable staff role with a label", () => {
  assert.ok(STAFF_ROLES.includes("accountant"));
  assert.equal(STAFF_ROLE_LABELS.accountant, "Accountant");
  assert.equal(isStaffRole("accountant"), true);
  assert.equal(isStaffRole("bogus"), false);
});

test("accountant reaches the full accounting surface", () => {
  assert.ok(ACCOUNTING_DASHBOARD_ROLES.includes("accountant"));
  assert.ok(ACCOUNTING_BOOKS_ROLES.includes("accountant"));
  assert.ok(PAYROLL_ROLES.includes("accountant"));
});

test("owner keeps full accounting access everywhere", () => {
  for (const list of [
    ACCOUNTING_DASHBOARD_ROLES,
    ACCOUNTING_BOOKS_ROLES,
    PAYROLL_ROLES,
    OWNER_ONLY_ROLES,
  ]) {
    assert.ok(list.includes("owner"));
  }
});

test("salary lock preserved: supervisor/manager is in NO payroll list", () => {
  // The Oct-12 RBAC rule: salaries are owner-only data. The
  // accountant joins the owner; the supervisor (manager) does not —
  // their attendance rights never extend to salary figures.
  assert.ok(!PAYROLL_ROLES.includes("supervisor"));
  assert.ok(!ACCOUNTING_DASHBOARD_ROLES.includes("supervisor"));
  assert.deepEqual(OWNER_ONLY_ROLES, ["owner"]);
});

test("leave decisions (Oct 25 2026): owner + supervisor, and nothing else", () => {
  // Deciding a leave is HR, not money — the supervisor's place here
  // is deliberately narrow: the leave list/decide routes carry no
  // salary figure, and he stays out of every money list above.
  assert.deepEqual([...LEAVE_DECIDE_ROLES], ["owner", "supervisor"]);
  assert.ok(!LEAVE_DECIDE_ROLES.includes("accountant"));
  assert.ok(!LEAVE_DECIDE_ROLES.includes("cashier"));
});

test("finance privacy lockdown (Oct 22 2026): supervisor is in NO finance list", () => {
  // The owner's order: the money book (expenses, accounting,
  // profit/loss, payroll figures) is owner + accountant only. The
  // supervisor's Train-8 books place is revoked — this is the pin
  // that closes audit item M-3 (legacy expense POST) and every
  // other ACCOUNTING_BOOKS_ROLES surface in one move.
  assert.ok(!ACCOUNTING_BOOKS_ROLES.includes("supervisor"));
  assert.ok(!ACCOUNTING_DASHBOARD_ROLES.includes("supervisor"));
  assert.ok(!PAYROLL_ROLES.includes("supervisor"));
  assert.ok(!OWNER_ONLY_ROLES.includes("supervisor"));
  assert.deepEqual(ACCOUNTING_BOOKS_ROLES, ["owner", "accountant"]);
});

test("operational roles reach no finance surface", () => {
  for (const role of OPERATIONAL) {
    assert.ok(!ACCOUNTING_DASHBOARD_ROLES.includes(role), role);
    assert.ok(!ACCOUNTING_BOOKS_ROLES.includes(role), role);
    assert.ok(!PAYROLL_ROLES.includes(role), role);
    assert.ok(!OWNER_ONLY_ROLES.includes(role), role);
  }
});

test("purchaser and section staff reach no finance surface either", () => {
  for (const role of ["purchaser", "section_staff"]) {
    assert.ok(!ACCOUNTING_DASHBOARD_ROLES.includes(role), role);
    assert.ok(!ACCOUNTING_BOOKS_ROLES.includes(role), role);
    assert.ok(!PAYROLL_ROLES.includes(role), role);
    assert.ok(!OWNER_ONLY_ROLES.includes(role), role);
  }
});

test("salary slip: the finance pair see anyone's, a member only his own", () => {
  const me = "11111111-1111-4111-8111-111111111111";
  const other = "22222222-2222-4222-8222-222222222222";
  // Own slip — every role, including roles with no finance access.
  for (const role of ["owner", "accountant", "supervisor", "cashier", "waiter", "purchaser", "section_staff"]) {
    assert.equal(canViewSalarySlip(role, me, me), true, `${role} own`);
  }
  // Someone else's slip — finance pair only.
  assert.equal(canViewSalarySlip("owner", me, other), true);
  assert.equal(canViewSalarySlip("accountant", me, other), true);
  for (const role of ["supervisor", "cashier", "waiter", "kitchen", "rider", "purchaser", "section_staff"]) {
    assert.equal(canViewSalarySlip(role, me, other), false, `${role} other`);
  }
  // No role resolved yet (pre-role token) and no self match: closed.
  assert.equal(canViewSalarySlip(null, me, other), false);
  assert.equal(canViewSalarySlip(undefined, me, other), false);
});

test("accountant is not an HR operator: attendance/leave admin stays owner-only", () => {
  assert.ok(!OWNER_ONLY_ROLES.includes("accountant"));
});

test("retail payroll (Dec 5, 2026): supervisor joins ONLY at retail-family shops", () => {
  // The manager (supervisor) gets complete payroll access at retail
  // shops; the resolved lists for restaurant tenants are the base
  // lists, byte for byte — the Oct-22 lockdown is untouched there.
  for (const bt of ["retail", "bakery", "department_store"]) {
    assert.deepEqual(
      [...payrollRolesForBusinessType(bt)],
      ["owner", "accountant", "supervisor"],
      bt,
    );
    assert.deepEqual(
      [...payrollAdminRolesForBusinessType(bt)],
      ["owner", "supervisor"],
      bt,
    );
  }
  for (const bt of ["restaurant", null, undefined, "bogus"]) {
    assert.deepEqual([...payrollRolesForBusinessType(bt)], [...PAYROLL_ROLES], String(bt));
    assert.deepEqual(
      [...payrollAdminRolesForBusinessType(bt)],
      [...OWNER_ONLY_ROLES],
      String(bt),
    );
  }
  // The base lists themselves never gain the supervisor.
  assert.ok(!PAYROLL_ROLES.includes("supervisor"));
  assert.ok(!OWNER_ONLY_ROLES.includes("supervisor"));
});

test("salary slip at retail: the manager sees anyone's; at a restaurant he does not", () => {
  const me = "11111111-1111-4111-8111-111111111111";
  const other = "22222222-2222-4222-8222-222222222222";
  assert.equal(canViewSalarySlip("supervisor", me, other, "department_store"), true);
  assert.equal(canViewSalarySlip("supervisor", me, other, "retail"), true);
  assert.equal(canViewSalarySlip("supervisor", me, other, "restaurant"), false);
  assert.equal(canViewSalarySlip("supervisor", me, other), false);
  // Own slip stays everyone's, any business type.
  assert.equal(canViewSalarySlip("cashier", me, me, "department_store"), true);
  // Cashiers never see another's slip, retail or not.
  assert.equal(canViewSalarySlip("cashier", me, other, "department_store"), false);
});
