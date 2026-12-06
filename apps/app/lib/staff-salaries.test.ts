// @ts-nocheck — executed by Node's type-stripping test runner (same
// style as lib/payroll.test.ts). Run with:
//   node --test lib/staff-salaries.test.ts
//
// The Accounting Dashboard's Staff Salaries section: totals are sums
// of canonical rows (employee_profiles salaries + FIFO advance
// balances), and staff who left / were deactivated drop out of the
// running-cost picture entirely.
import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeStaffSalaries } from "./staff-salaries.ts";

const EMPLOYEES = [
  { user_id: "u1", full_name: "Ali Owner", staff_code: "O001", role_name: "owner", monthly_salary_paisa: 0, employment_status: "active", user_active: true },
  { user_id: "u2", full_name: "Bilal Cashier", staff_code: "C001", role_name: "cashier", monthly_salary_paisa: 4_500_000, employment_status: "active", user_active: true },
  { user_id: "u3", full_name: "Waqas Waiter", staff_code: "W001", role_name: "waiter", monthly_salary_paisa: "3800000", employment_status: "active", user_active: true },
  { user_id: "u4", full_name: "Left Guy", staff_code: "W002", role_name: "waiter", monthly_salary_paisa: 3_000_000, employment_status: "left", user_active: true },
  { user_id: "u5", full_name: "Off Login", staff_code: "K001", role_name: "kitchen", monthly_salary_paisa: 5_000_000, employment_status: "active", user_active: false },
  { user_id: "u6", full_name: "No Profile", staff_code: "A001", role_name: "accountant", monthly_salary_paisa: null, employment_status: "active", user_active: true },
];

test("totals sum ACTIVE staff only; left/deactivated excluded", () => {
  const out = summarizeStaffSalaries(
    EMPLOYEES,
    new Map([["u2", 250_000], ["u3", 0], ["u4", 999_999]]),
  );
  assert.deepEqual(out.employees.map((e) => e.user_id), ["u1", "u2", "u3", "u6"]);
  // 0 + 4,500,000 + 3,800,000 (string coerced) + 0 (no profile)
  assert.equal(out.total_monthly_salary_paisa, 8_300_000);
  // u4's outstanding advance is NOT in the running total — he left.
  assert.equal(out.advances_outstanding_paisa, 250_000);
});

test("rows carry the per-staff advance balance for the table", () => {
  const out = summarizeStaffSalaries(EMPLOYEES, new Map([["u3", 125_050]]));
  const waqas = out.employees.find((e) => e.user_id === "u3");
  assert.equal(waqas.advances_outstanding_paisa, 125_050);
  assert.equal(waqas.monthly_salary_paisa, 3_800_000);
  assert.equal(waqas.staff_code, "W001");
});

test("empty staff list sums to zero", () => {
  const out = summarizeStaffSalaries([], new Map());
  assert.deepEqual(out, {
    employees: [],
    total_monthly_salary_paisa: 0,
    advances_outstanding_paisa: 0,
    total_rider_fees_paisa: 0,
    bonus_period: "",
    total_bonus_paisa: 0,
    total_self_order_dues_paisa: 0,
    owner_khata_outstanding_paisa: 0,
  });
});

// Self-order dues (outstandingSelfOrderPaisa balances) ride the row
// next to advances — same active-only discipline — and the owner's
// khata passes through as its own line, never a staff total.
test("self-order dues ride the row; owner khata stays its own line", () => {
  const out = summarizeStaffSalaries(
    EMPLOYEES,
    new Map(),
    new Map(),
    new Map(),
    "",
    new Map([["u2", 185_000], ["u4", 500_000], ["u3", 0]]),
    11_600,
  );
  assert.equal(out.employees.find((e) => e.user_id === "u2")?.self_order_dues_paisa, 185_000);
  // u4 left: his dues drop out of the total like his advance does.
  assert.equal(out.total_self_order_dues_paisa, 185_000);
  assert.equal(out.owner_khata_outstanding_paisa, 11_600);
  // The khata is the owner's own due — staff totals never absorb it.
  assert.equal(out.total_monthly_salary_paisa, 8_300_000);
  assert.equal(out.advances_outstanding_paisa, 0);
});

// Bonuses are month records (payroll_adjustments kind='bonus'): the
// row carries the staff member's bonus total for the salary month in
// view, riders included, and the total never enters the salary bill.
test("bonuses ride the row for the salary month, riders included", () => {
  const staff = [
    ...EMPLOYEES,
    { user_id: "u7", full_name: "Raza Rider", staff_code: "R001", role_name: "rider", monthly_salary_paisa: null, employment_status: "active", user_active: true },
  ];
  const out = summarizeStaffSalaries(
    staff,
    new Map(),
    new Map(),
    new Map([["u3", 200_000], ["u7", 75_000]]),
    "2026-10",
  );
  assert.equal(out.bonus_period, "2026-10");
  assert.equal(out.employees.find((e) => e.user_id === "u3")?.bonus_paisa, 200_000);
  assert.equal(out.employees.find((e) => e.user_id === "u7")?.bonus_paisa, 75_000);
  assert.equal(out.total_bonus_paisa, 275_000);
  assert.equal(out.total_monthly_salary_paisa, 8_300_000); // unchanged by bonuses
});

// Riders are full staff members: a rider's row carries the period's
// delivery fees (rider_settlements) NEXT TO salary + advances, and a
// fees-only rider (no monthly salary) still renders a full picture.
test("rider fees ride the row; fees-only rider keeps salary 0", () => {
  const staff = [
    ...EMPLOYEES,
    { user_id: "u7", full_name: "Raza Rider", staff_code: "R001", role_name: "rider", monthly_salary_paisa: null, employment_status: "active", user_active: true },
    { user_id: "u8", full_name: "Salaried Rider", staff_code: "R002", role_name: "rider", monthly_salary_paisa: 3_500_000, employment_status: "active", user_active: true },
  ];
  const out = summarizeStaffSalaries(
    staff,
    new Map([["u7", 50_000]]),
    new Map([["u7", 182_500], ["u8", 240_000], ["u2", 999]]),
  );
  const raza = out.employees.find((e) => e.user_id === "u7");
  assert.equal(raza.monthly_salary_paisa, 0); // fees-only: no salary set
  assert.equal(raza.rider_fees_earned_paisa, 182_500);
  assert.equal(raza.advances_outstanding_paisa, 50_000);
  const salaried = out.employees.find((e) => e.user_id === "u8");
  assert.equal(salaried.monthly_salary_paisa, 3_500_000);
  assert.equal(salaried.rider_fees_earned_paisa, 240_000);
  // Fees total covers the listed riders only, and fees NEVER enter
  // the salary bill: bill = 8,300,000 + 3,500,000 (u8's salary only).
  assert.equal(out.total_rider_fees_paisa, 182_500 + 240_000 + 999);
  assert.equal(out.total_monthly_salary_paisa, 11_800_000);
});

test("no fees map → every row zero fees", () => {
  const out = summarizeStaffSalaries(EMPLOYEES, new Map());
  assert.ok(out.employees.every((e) => e.rider_fees_earned_paisa === 0));
  assert.equal(out.total_rider_fees_paisa, 0);
});
