// Unit tests for the Phase 4 role / permission matrix
// (lib/retail-roles.ts): roles OFF means everyone is allowed; the
// owner is never restricted; no row means allowed; a stored deny
// blocks only that role × module. The replace body rejects owner
// rows, unknown roles/modules and duplicates.
// Run: node --test lib/retail-roles.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildDeniedSet,
  parseRolePermissionsBody,
  RETAIL_MODULE_KEYS,
  RETAIL_MODULES,
  roleModuleAllowed,
} from "./retail-roles-core.ts";

test("roles: roles OFF means everyone is allowed, even with denies stored", () => {
  const denied = buildDeniedSet([{ role: "cashier", module: "stock", allowed: false }]);
  assert.equal(
    roleModuleAllowed({ rolesEnabled: false, role: "cashier", module: "stock", denied }),
    true,
  );
});

test("roles: the owner is never restricted, even with roles ON", () => {
  const denied = buildDeniedSet([{ role: "owner", module: "stock", allowed: false }]);
  assert.equal(
    roleModuleAllowed({ rolesEnabled: true, role: "owner", module: "stock", denied }),
    true,
  );
});

test("roles: a stored deny blocks only that role × module; no row means allowed", () => {
  const denied = buildDeniedSet([
    { role: "cashier", module: "stock", allowed: false },
    { role: "cashier", module: "settings", allowed: true },
  ]);
  assert.equal(
    roleModuleAllowed({ rolesEnabled: true, role: "cashier", module: "stock", denied }),
    false,
  );
  assert.equal(
    roleModuleAllowed({ rolesEnabled: true, role: "cashier", module: "settings", denied }),
    true,
  );
  assert.equal(
    roleModuleAllowed({ rolesEnabled: true, role: "cashier", module: "counter", denied }),
    true,
  );
  assert.equal(
    roleModuleAllowed({ rolesEnabled: true, role: "stock_keeper", module: "stock", denied }),
    true,
  );
});

test("roles: unknown or missing role fails open (existing gates still apply)", () => {
  const denied = buildDeniedSet([{ role: "cashier", module: "stock", allowed: false }]);
  assert.equal(
    roleModuleAllowed({ rolesEnabled: true, role: null, module: "stock", denied }),
    true,
  );
  assert.equal(
    roleModuleAllowed({ rolesEnabled: true, role: "waiter", module: "stock", denied }),
    true,
  );
});

test("roles: every module key is unique and has a label and href", () => {
  const keys = new Set(RETAIL_MODULE_KEYS);
  assert.equal(keys.size, RETAIL_MODULE_KEYS.length);
  for (const m of RETAIL_MODULES) {
    assert.ok(m.label.length > 0);
    assert.ok(m.href.startsWith("/retail/") || m.href.startsWith("/bakery/"));
  }
});

test("roles: the replace body rejects owner rows, unknown roles/modules and duplicates", () => {
  const ok = parseRolePermissionsBody({
    permissions: [{ role: "cashier", module: "stock", allowed: false }],
  });
  assert.ok(!("error" in ok));
  assert.equal(
    (parseRolePermissionsBody({ permissions: [{ role: "owner", module: "stock", allowed: false }] }) as { error: string }).error,
    "Row 1: the owner always has full access and cannot be restricted",
  );
  assert.equal(
    (parseRolePermissionsBody({ permissions: [{ role: "boss", module: "stock", allowed: false }] }) as { error: string }).error,
    "Row 1: role must be a retail role",
  );
  assert.equal(
    (parseRolePermissionsBody({ permissions: [{ role: "cashier", module: "vault", allowed: false }] }) as { error: string }).error,
    "Row 1: module is not a known retail module",
  );
  assert.equal(
    (parseRolePermissionsBody({
      permissions: [
        { role: "cashier", module: "stock", allowed: false },
        { role: "cashier", module: "stock", allowed: true },
      ],
    }) as { error: string }).error,
    "Row 2: duplicate row for the same role and module",
  );
});
