// No-bakery sweep tests (owner order, Dec 7 2026: "cash and carry pr
// bakery ka kuch ni show krvana or na e setting m kuch ... cash and
// carry pr sirf cash carry ka e ho") — the business-type module /
// role sets a retail tenant may see, and the direct-URL nav rule
// behind the page guards (lib/guard.ts). Pure functions only; the
// guards themselves redirect (not unit-testable here) and the pages
// are pinned by their marker greps in the deploy scripts.
//
// Run: npm test (apps/app/package.json) — this file needs
// test-loader.mjs like the other lib tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BAKERY_MODULE_KEYS,
  DEPARTMENT_MODULE_KEYS,
  RETAIL_MATRIX_ROLES,
  RETAIL_MODULES,
  isRetailMatrixRoleAllowedForBusinessType,
  retailMatrixRolesForBusinessType,
  retailModulesForBusinessType,
} from "./retail-roles-core.ts";
import {
  isBakeryNavAllowed,
  isDepartmentNavAllowed,
  isRetailNavAllowed,
  navHiddenByBusinessType,
} from "./business-type.ts";

const BAKERY_HREFS = [
  "/bakery/karkhana",
  "/bakery/raw-materials",
  "/bakery/recipes",
  "/bakery/production",
  "/bakery/advance-orders",
  "/bakery/bake-plan",
  "/bakery/cakes",
  "/bakery/deliveries",
  "/bakery/leftovers",
  "/bakery/settings",
  "/bakery/sections",
  "/bakery/demands",
  "/bakery/my-section",
  "/bakery/performance",
] as const;

const keys = (ms: readonly { key: string }[]) => ms.map((m) => m.key);

test("retail modules: no bakery keys, no departments, no branches", () => {
  const got = keys(retailModulesForBusinessType("retail"));
  for (const k of BAKERY_MODULE_KEYS) assert.ok(!got.includes(k), k);
  for (const k of DEPARTMENT_MODULE_KEYS) assert.ok(!got.includes(k), k);
  // 34 modules total − 9 bakery − 2 department-store = 23 retail.
  assert.equal(got.length, RETAIL_MODULES.length - 11);
  assert.ok(got.includes("counter"));
  assert.ok(got.includes("roles"));
  assert.ok(got.includes("users"));
  assert.ok(got.includes("reports"));
  assert.ok(got.includes("settings"));
});

// Dec 8 2026 branch order supersedes the pin above for a
// multi-branch retail tenant: Branches IS a retail module when
// multi_branch is effectively on (Cash & Carry runs Branch 1 /
// Branch 2). Dec 8 2026 parent decision A does the same for
// Departments: it IS a retail module when the departments
// feature is effectively on (departments are a retail concept,
// not bakery). Bakery keys stay out for retail either way.
test("retail modules with multi_branch: branches in, departments still out", () => {
  const got = keys(
    retailModulesForBusinessType("retail", { multiBranch: true }),
  );
  assert.ok(got.includes("branches"));
  assert.ok(!got.includes("departments"));
  for (const k of BAKERY_MODULE_KEYS) assert.ok(!got.includes(k), k);
  assert.equal(got.length, RETAIL_MODULES.length - 10);
  // Without the flag the same call fails closed (no branches).
  assert.ok(
    !keys(retailModulesForBusinessType("retail", { multiBranch: false })).includes("branches"),
  );
  assert.ok(
    !keys(retailModulesForBusinessType("retail")).includes("branches"),
  );
});

test("retail modules with departments: departments in, branches still out", () => {
  const got = keys(
    retailModulesForBusinessType("retail", { departments: true }),
  );
  assert.ok(got.includes("departments"));
  assert.ok(!got.includes("branches"));
  for (const k of BAKERY_MODULE_KEYS) assert.ok(!got.includes(k), k);
  assert.equal(got.length, RETAIL_MODULES.length - 10);
  // Without the flag the same call fails closed (no departments).
  assert.ok(
    !keys(retailModulesForBusinessType("retail", { departments: false })).includes("departments"),
  );
  assert.ok(
    !keys(retailModulesForBusinessType("retail")).includes("departments"),
  );
  // Both flags together: both modules in (live Cash & Carry).
  const both = keys(
    retailModulesForBusinessType("retail", {
      multiBranch: true,
      departments: true,
    }),
  );
  assert.ok(both.includes("departments"));
  assert.ok(both.includes("branches"));
  assert.equal(both.length, RETAIL_MODULES.length - 9);
});

test("bakery modules: everything except branches (single-shop)", () => {
  const got = keys(retailModulesForBusinessType("bakery"));
  assert.ok(!got.includes("branches"));
  for (const k of BAKERY_MODULE_KEYS) assert.ok(got.includes(k), k);
  assert.ok(got.includes("departments"));
  assert.equal(got.length, RETAIL_MODULES.length - 1);
});

test("department-store modules: departments + branches, no bakery keys", () => {
  const got = keys(retailModulesForBusinessType("department_store"));
  assert.ok(got.includes("departments"));
  assert.ok(got.includes("branches"));
  for (const k of BAKERY_MODULE_KEYS) assert.ok(!got.includes(k), k);
  assert.equal(got.length, RETAIL_MODULES.length - BAKERY_MODULE_KEYS.length);
});

test("unknown / unresolved business type fails closed to the retail set", () => {
  const retail = keys(retailModulesForBusinessType("retail"));
  assert.deepEqual(keys(retailModulesForBusinessType(null)), retail);
  assert.deepEqual(keys(retailModulesForBusinessType(undefined)), retail);
  assert.deepEqual(keys(retailModulesForBusinessType("bogus")), retail);
  assert.deepEqual(keys(retailModulesForBusinessType("restaurant")), retail);
});

test("bakery module keys are exactly the bakery keys in the matrix", () => {
  const all = keys(RETAIL_MODULES);
  for (const k of BAKERY_MODULE_KEYS) assert.ok(all.includes(k), k);
  assert.equal(BAKERY_MODULE_KEYS.length, 9);
  assert.equal(DEPARTMENT_MODULE_KEYS.length, 2);
});

test("karigar role exists only for a bakery tenant", () => {
  assert.ok(!retailMatrixRolesForBusinessType("retail").includes("karigar"));
  assert.ok(
    !retailMatrixRolesForBusinessType("department_store").includes("karigar"),
  );
  assert.ok(retailMatrixRolesForBusinessType("bakery").includes("karigar"));
  assert.equal(
    retailMatrixRolesForBusinessType("bakery").length,
    RETAIL_MATRIX_ROLES.length,
  );
  assert.ok(!retailMatrixRolesForBusinessType(null).includes("karigar"));
  assert.ok(!retailMatrixRolesForBusinessType(undefined).includes("karigar"));
  // Counter replaced Cashier (owner Dec 15): the counter seat is
  // in the retail matrix, cashier is not a retail role any more.
  assert.ok(
    retailMatrixRolesForBusinessType("retail").includes("counter"),
  );
  assert.ok(
    !retailMatrixRolesForBusinessType("retail").includes("cashier"),
  );
});

test("single-role gate: karigar only for bakery, others everywhere", () => {
  assert.equal(isRetailMatrixRoleAllowedForBusinessType("karigar", "bakery"), true);
  assert.equal(isRetailMatrixRoleAllowedForBusinessType("karigar", "retail"), false);
  assert.equal(
    isRetailMatrixRoleAllowedForBusinessType("karigar", "department_store"),
    false,
  );
  assert.equal(isRetailMatrixRoleAllowedForBusinessType("karigar", null), false);
  for (const role of ["owner", "supervisor", "counter", "salesman", "stock_keeper", "accountant", "purchaser"]) {
    assert.equal(
      isRetailMatrixRoleAllowedForBusinessType(role, "retail"),
      true,
      role,
    );
  }
  assert.equal(isRetailMatrixRoleAllowedForBusinessType("waiter", "bakery"), false);
  assert.equal(isRetailMatrixRoleAllowedForBusinessType("", "bakery"), false);
});

test("nav: every /bakery/* href is hidden for retail, visible for bakery", () => {
  for (const href of BAKERY_HREFS) {
    assert.equal(navHiddenByBusinessType(href, "retail"), true, href);
    assert.equal(navHiddenByBusinessType(href, "bakery"), false, href);
    assert.equal(isRetailNavAllowed(href), false, href);
    assert.equal(isBakeryNavAllowed(href), true, href);
  }
});

// Dec 8 2026 branch order supersedes the branches half of this
// pin: /retail/branches joined the RETAIL_NAV_ALLOWLIST (the shell
// gates it behind the multi_branch feature key), so a retail tenant
// is no longer nav-hidden from Branches by business type.
// Dec 8 2026 parent decision A supersedes the departments half:
// /retail/departments is in the RETAIL_NAV_ALLOWLIST too
// (departments are a retail concept, not bakery), so a retail
// tenant is no longer nav-hidden from Departments either. Bakery
// still has no branches (single-shop).
test("nav: departments + branches visible for retail; branches split bakery/dept", () => {
  assert.equal(navHiddenByBusinessType("/retail/departments", "retail"), false);
  assert.equal(navHiddenByBusinessType("/retail/branches", "retail"), false);
  assert.equal(navHiddenByBusinessType("/retail/departments", "bakery"), false);
  assert.equal(navHiddenByBusinessType("/retail/departments", "department_store"), false);
  // Branches reaches a bakery through the retail spread too, so the
  // allowlist alone does NOT hide it there — the hiding is the
  // multi_branch feature key, forced OFF for a bakery (single-shop).
  // navHiddenByBusinessType only answers the allowlist question.
  assert.equal(navHiddenByBusinessType("/retail/branches", "bakery"), false);
  assert.equal(navHiddenByBusinessType("/retail/branches", "department_store"), false);
  assert.equal(isDepartmentNavAllowed("/retail/departments"), true);
  assert.equal(isDepartmentNavAllowed("/retail/branches"), true);
});

test("nav: retail screens stay visible for every retail-family type", () => {
  for (const href of ["/retail/counter", "/retail/dashboard", "/retail/stock", "/retail/reports", "/retail/settings", "/retail/roles", "/retail/users", "/payroll"]) {
    assert.equal(navHiddenByBusinessType(href, "retail"), false, href);
    assert.equal(navHiddenByBusinessType(href, "bakery"), false, href);
    assert.equal(navHiddenByBusinessType(href, "department_store"), false, href);
  }
});
