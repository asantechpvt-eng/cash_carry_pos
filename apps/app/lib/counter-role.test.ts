// Owner Dec 15: counters hi cashier hain — Cashier role removed,
// Counter replaces it. Role lists/matrix offer counter, never
// cashier; legacy cashier rows read as counter; counter ticks =
// old cashier ticks exact.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  RETAIL_MATRIX_ROLES,
  RETAIL_MATRIX_ROLE_LABELS,
  normalizeRetailRole,
  isRetailMatrixRole,
  retailMatrixRolesForBusinessType,
  buildDeniedSet,
  roleModuleAllowed,
} from "./retail-roles-core.ts";
import { staffRolesForBusinessType } from "./staff-roles.ts";
import {
  presetPermissionsForRole,
  effectivePermissions,
  roleCanHoldPermission,
} from "./retail-permissions-core.ts";

test("counter role: lists offer Counter, never Cashier", () => {
  assert.ok(RETAIL_MATRIX_ROLES.includes("counter" as never));
  assert.ok(!(RETAIL_MATRIX_ROLES as readonly string[]).includes("cashier"));
  assert.equal(RETAIL_MATRIX_ROLE_LABELS.counter, "Counter");
  assert.ok(!retailMatrixRolesForBusinessType("retail").includes("cashier" as never));
  const staff = staffRolesForBusinessType("retail");
  assert.ok(staff.includes("counter"));
  assert.ok(!staff.includes("cashier"));
  assert.ok(!staffRolesForBusinessType("restaurant").includes("counter"));
});

test("counter role: legacy cashier reads as counter, ticks exact", () => {
  assert.equal(normalizeRetailRole("cashier"), "counter");
  assert.deepEqual(presetPermissionsForRole("counter"), presetPermissionsForRole("cashier"));
  assert.deepEqual(effectivePermissions("counter", []), effectivePermissions("cashier", []));
  assert.equal(roleCanHoldPermission("counter", "expenses"), true);
  const denied = buildDeniedSet([{ role: "cashier", module: "stock", allowed: false }]);
  assert.equal(roleModuleAllowed({ rolesEnabled: true, role: "counter", module: "stock", denied }), false);
});

test("counter gate: session cashier value normalizes into matrix", () => {
  assert.equal(isRetailMatrixRole(normalizeRetailRole("cashier")), true);
  assert.equal(isRetailMatrixRole("cashier"), false);
});
