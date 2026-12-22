// Unit tests for the canonical staff role list + the limited-role
// nav allowlists (lib/staff-roles.ts). Run:
// node --test lib/staff-roles.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  STAFF_ROLES,
  STAFF_ROLE_LABELS,
  RESTAURANT_ONLY_STAFF_ROLES,
  isStaffRole,
  navAllowedForRole,
  staffRolesForBusinessType,
} from "./staff-roles.ts";

test("the canonical list carries the purchaser (071) alongside the established roles", () => {
  assert.deepEqual([...STAFF_ROLES], [
    "owner",
    "supervisor",
    "cashier",
    "kitchen",
    "waiter",
    "rider",
    "purchaser",
    "section_staff",
    "accountant",
    "karigar",
    // Phase 4 (168): retail-family roles — salesman + stock keeper.
    "salesman",
    "stock_keeper",
    // Owner Dec 15: counter replaces cashier for retail tenants.
    "counter",
  ]);
  assert.equal(isStaffRole("purchaser"), true);
  assert.equal(isStaffRole("salesman"), true);
  assert.equal(isStaffRole("stock_keeper"), true);
  assert.equal(isStaffRole("wizard"), false);
});

test("every canonical role has a display label", () => {
  for (const role of STAFF_ROLES) {
    assert.equal(typeof STAFF_ROLE_LABELS[role], "string", role);
    assert.notEqual(STAFF_ROLE_LABELS[role], "", role);
  }
  assert.equal(STAFF_ROLE_LABELS.purchaser, "Purchaser");
});

test("the canonical list carries section_staff (076) with its label", () => {
  assert.equal(isStaffRole("section_staff"), true);
  assert.equal(STAFF_ROLE_LABELS.section_staff, "Section Staff");
});

test("the canonical list carries karigar (148/149, Phase B/D4) with its label", () => {
  assert.equal(isStaffRole("karigar"), true);
  assert.equal(STAFF_ROLE_LABELS.karigar, "Baker"); // English label, key unchanged (Dec 22, 2026)
});

test("retail-family tenants are never offered the restaurant-floor roles (owner Dec 5, 2026)", () => {
  // The KDS board ("kitchen") and waiter table service ("waiter")
  // do not exist in the retail engine — a retail / bakery /
  // department_store tenant's role pickers exclude both, while
  // every other canonical role stays.
  assert.deepEqual([...RESTAURANT_ONLY_STAFF_ROLES], ["kitchen", "waiter"]);
  for (const bt of ["retail", "bakery", "department_store"]) {
    const roles = staffRolesForBusinessType(bt);
    assert.equal(roles.includes("kitchen"), false, bt);
    assert.equal(roles.includes("waiter"), false, bt);
    assert.equal(roles.length, STAFF_ROLES.length - 3, bt); // kitchen, waiter, cashier
    for (const kept of ["owner", "supervisor", "counter", "rider", "purchaser", "section_staff", "accountant", "karigar", "salesman", "stock_keeper"]) {
      assert.equal(roles.includes(kept as never), true, `${bt} ${kept}`);
    }
  }
});

test("restaurant, desi and unknown business types keep the full role list", () => {
  for (const bt of ["restaurant", "desi_restaurant", null, undefined, "bogus", 42]) {
    assert.deepEqual([...staffRolesForBusinessType(bt)], STAFF_ROLES.filter((r) => r !== "counter"), String(bt));
  }
});

test("nav allowlist: the karigar sees ONLY the karkhana", () => {
  for (const href of [
    "/",
    "/bakery/karkhana",
    "/bakery/raw-materials",
    "/bakery/production",
    "/bakery/recipes",
    "/my-salary",
    "/my-attendance",
    "/my-requests",
    "/account",
  ]) {
    assert.equal(navAllowedForRole("karigar", href), true, href);
  }
  for (const href of [
    "/till",
    "/retail/counter",
    "/retail/stock",
    "/retail/transfers",
    "/accounting",
    "/owner-dashboard",
    "/settings",
    "/some-future-module",
  ]) {
    assert.equal(navAllowedForRole("karigar", href), false, href);
  }
});

/* --------------------- nav allowlist (071) ------------------------ */

test("nav allowlist: the purchaser sees ONLY his scoped sidebar", () => {
  // "/warehouse" joined the list with Train 36A (the store room is
  // the purchaser's floor); everything else stays as scoped in 071.
  for (const href of ["/", "/demands", "/warehouse", "/my-section", "/my-salary", "/my-attendance", "/my-requests", "/account"]) {
    assert.equal(navAllowedForRole("purchaser", href), true, href);
  }
  for (const href of [
    "/till",
    "/orders",
    "/inventory",
    "/reports",
    "/staff",
    "/settings",
    "/accounting",
    "/owner-dashboard",
    "/payroll",
    "/menu",
    "/customers",
    "/kds",
    "/waiter",
    // A module added tomorrow must stay hidden too (fail closed).
    "/some-future-module",
  ]) {
    assert.equal(navAllowedForRole("purchaser", href), false, href);
  }
});

test("nav allowlist: section_staff sees ONLY Home, My Section and Account", () => {
  // His whole world is his section (076): NOT the Demands book
  // (that is the managers'/purchaser's surface — his demands live
  // inside My Section), NOT the Warehouse, nothing else.
  for (const href of ["/", "/my-section", "/my-salary", "/my-attendance", "/my-requests", "/account"]) {
    assert.equal(navAllowedForRole("section_staff", href), true, href);
  }
  for (const href of [
    "/demands",
    "/warehouse",
    "/till",
    "/orders",
    "/inventory",
    "/reports",
    "/staff",
    "/settings",
    "/kds",
    "/waiter",
    "/payroll",
    // A module added tomorrow must stay hidden too (fail closed).
    "/some-future-module",
  ]) {
    assert.equal(navAllowedForRole("section_staff", href), false, href);
  }
});

test("nav allowlist: the waiter sees ONLY his floor (audit M-4)", () => {
  // His surface, his own self orders, My Section when he is
  // section-assigned (the shell's section gate decides rendering),
  // Home (which lands him on /waiter) and the account plumbing.
  for (const href of ["/", "/waiter", "/self-orders", "/my-section", "/my-salary", "/my-attendance", "/my-requests", "/account"]) {
    assert.equal(navAllowedForRole("waiter", href), true, href);
  }
  // The pre-fix bloat the audit named — none of it is offered now.
  for (const href of [
    "/till",
    "/orders",
    "/customers",
    "/menu",
    "/assistant",
    "/rider",
    "/reservations",
    "/delivery",
    "/kds",
    "/demands",
    "/inventory",
    "/reports",
    "/staff",
    // A module added tomorrow must stay hidden too (fail closed).
    "/some-future-module",
  ]) {
    assert.equal(navAllowedForRole("waiter", href), false, href);
  }
});

test("nav allowlist: the kitchen sees ONLY the board (audit M-4)", () => {
  for (const href of ["/", "/kds", "/my-section", "/my-salary", "/my-attendance", "/my-requests", "/account"]) {
    assert.equal(navAllowedForRole("kitchen", href), true, href);
  }
  for (const href of [
    "/till",
    "/orders",
    "/customers",
    "/menu",
    "/assistant",
    "/rider",
    "/waiter",
    "/self-orders",
    "/reservations",
    "/demands",
    "/inventory",
    "/reports",
    // A module added tomorrow must stay hidden too (fail closed).
    "/some-future-module",
  ]) {
    assert.equal(navAllowedForRole("kitchen", href), false, href);
  }
});

test("nav allowlist: the rider sees ONLY his deliveries (audit fix, Oct 2026 — Full Audit v2 HIGH-4)", () => {
  for (const href of ["/", "/rider", "/my-salary", "/my-attendance", "/my-requests", "/account"]) {
    assert.equal(navAllowedForRole("rider", href), true, href);
  }
  for (const href of [
    "/till",
    "/kds",
    "/waiter",
    "/orders",
    "/self-orders",
    "/reservations",
    "/customers",
    "/menu",
    "/assistant",
    "/demands",
    "/inventory",
    "/reports",
    // A module added tomorrow must stay hidden too (fail closed).
    "/some-future-module",
  ]) {
    assert.equal(navAllowedForRole("rider", href), false, href);
  }
});

test("nav allowlist: the accountant sees ONLY the books (audit fix, Oct 2026 — Full Audit v2 #16)", () => {
  for (const href of [
    "/",
    "/owner-dashboard",
    "/accounting",
    "/expenses",
    "/payroll",
    "/demands",
    // My Requests (staff-parity, Oct 25 2026): the accountant is
    // staff too — he files his own leave/advance here; his decide
    // queues stay in Staff / Payroll & HR.
    "/my-requests",
    "/account",
  ]) {
    assert.equal(navAllowedForRole("accountant", href), true, href);
  }
  for (const href of [
    "/till",
    "/kds",
    "/waiter",
    "/rider",
    "/orders",
    "/customers",
    "/menu",
    "/assistant",
    "/settings",
    "/staff",
    "/inventory",
    "/warehouse",
    "/reports",
    // My Salary is deliberately NOT the accountant's tab — his
    // figures live in Payroll & HR (NAV_ROLES agrees).
    "/my-salary",
    // My Attendance is deliberately NOT the accountant's tab —
    // his attendance views live in Payroll & HR (NAV_ROLES
    // agrees).
    "/my-attendance",
    // A module added tomorrow must stay hidden too (fail closed).
    "/some-future-module",
  ]) {
    assert.equal(navAllowedForRole("accountant", href), false, href);
  }
});

test("nav allowlist: roles without an allowlist are unscoping (ordinary gates decide)", () => {
  for (const role of ["owner", "supervisor", "cashier"]) {
    for (const href of ["/", "/till", "/inventory", "/some-future-module"]) {
      assert.equal(navAllowedForRole(role, href), true, `${role} ${href}`);
    }
  }
});

test("nav allowlist: an unknown or missing role never scopes anyone out by itself", () => {
  assert.equal(navAllowedForRole(null, "/till"), true);
  assert.equal(navAllowedForRole(undefined, "/till"), true);
  assert.equal(navAllowedForRole("wizard", "/till"), true);
  // DB role names are lower-cased, but matching is case-insensitive.
  assert.equal(navAllowedForRole("Purchaser", "/demands"), true);
  assert.equal(navAllowedForRole("Purchaser", "/till"), false);
});

test("staff-parity: all three self-service tabs ride together in every scoped allowlist", () => {
  // The three staff tabs (My Salary, My Attendance, My Requests)
  // arrived on three separate branches; a merge that keeps only
  // one branch's list silently drops the other two tabs for the
  // role. This test pins the combined result: every scoped role
  // carries all three, and the accountant files his own requests
  // here too (his salary/attendance views stay in Payroll & HR).
  for (const role of ["purchaser", "section_staff", "waiter", "kitchen", "rider"]) {
    for (const href of ["/my-salary", "/my-attendance", "/my-requests"]) {
      assert.equal(navAllowedForRole(role, href), true, `${role} ${href}`);
    }
  }
  assert.equal(navAllowedForRole("accountant", "/my-requests"), true);
  assert.equal(navAllowedForRole("accountant", "/my-salary"), false);
  assert.equal(navAllowedForRole("accountant", "/my-attendance"), false);
});
