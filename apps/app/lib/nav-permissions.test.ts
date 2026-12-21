// Counter sidebar screens (owner Dec 19, 2026): Counter 1 login
// showed Retail Dashboard, Total Profit, Day Close, Sales,
// Supplier, Products, Stock, Purchase — admin access. Counter ko
// bas wohi jo owner allow kare: default counter ticks open till
// work only; every admin screen needs its own owner tick.
import { test } from "node:test";
import assert from "node:assert/strict";
import { navEntryTicked } from "./nav-permissions.ts";
import {
  effectivePermissions,
  presetPermissionsForRole,
} from "./retail-permissions-core.ts";

const ADMIN_SCREENS = [
  "/retail/dashboard",
  // owner-day-close: nav tick is day_close (counter holds it for
  // Shift Close); AppShell hard-blocks cashier/counter there.
  "/retail/counter-history",
  "/retail/reports",
  "/retail/sales",
  "/retail/top-selling",
  "/retail/manual-profits",
  "/retail/accounts/transactions",
  "/retail/h-office",
  "/retail/products",
  "/retail/categories",
  "/retail/prices",
  "/retail/branch-prices",
  "/retail/stock",
  "/retail/purchases",
  "/retail/purchase-returns",
  "/retail/transfers",
  "/retail/settings",
  "/retail/users",
  "/retail/roles",
  "/retail/branches",
  "/retail/departments",
  "/retail/schemes",
  "/payroll",
];

test("default counter: till work open, every admin screen closed", () => {
  for (const ticks of [effectivePermissions("counter", []), presetPermissionsForRole("counter")]) {
    assert.ok(navEntryTicked("/retail/counter", ticks), "till open");
    assert.ok(navEntryTicked("/retail/day-close", ticks), "own Shift Close open");
    for (const href of ADMIN_SCREENS) {
      assert.equal(navEntryTicked(href, ticks), false, `${href} closed for default counter`);
    }
  }
});

test("till action ticks never open admin screens", () => {
  // Pay supplier from till, type a rate, void own bill, bank
  // select, Head Office till button — actions, not screens.
  const actions = ["sell", "supplier_payment", "price_change", "void_bill", "banks_manage", "expenses", "stock_view", "labels"];
  for (const href of ["/retail/prices", "/retail/sales", "/retail/settings", "/retail/h-office", "/retail/products", "/retail/purchases"]) {
    assert.equal(navEntryTicked(href, actions), false, `${href} closed on action ticks`);
  }
});

test("owner tick opens exactly that screen", () => {
  const base = effectivePermissions("counter", []);
  assert.ok(navEntryTicked("/retail/dashboard", [...base, "reports_view"]));
  assert.ok(navEntryTicked("/retail/stock", [...base, "stock_view"]));
  assert.ok(navEntryTicked("/retail/purchases", [...base, "purchase"]));
  assert.ok(navEntryTicked("/retail/suppliers", [...base, "purchase"]));
  assert.ok(navEntryTicked("/retail/products", [...base, "products_manage"]));
  // Profit stays ceiling-locked for counter even if ticked.
  const ticked = effectivePermissions("counter", [
    { permission: "profit_view", allowed: true },
    { permission: "reports_view", allowed: true },
  ]);
  assert.ok(!ticked.includes("profit_view"));
});

test("fail-closed pins: stale role claim, null ticks, till canDo", async () => {
  const { readFileSync } = await import("node:fs");
  const api = readFileSync(new URL("./api.ts", import.meta.url), "utf8");
  assert.ok(api.includes("return await resolveUserRole(session.tenantId, session.userId)"));
  assert.ok(!api.includes("if (session.role) return session.role;"));
  const perms = readFileSync(new URL("./retail-permissions.ts", import.meta.url), "utf8");
  assert.ok(perms.includes("if (!role || !isRetailMatrixRole(role)) return [];"));
  const counter = readFileSync(new URL("../app/retail/counter/CounterApp.tsx", import.meta.url), "utf8");
  assert.ok(counter.includes("myPermissions !== null && myPermissions.includes(key)"));
});

test("counter five money screens open by default, untick bands (Dec 21)", () => {
  const five = ["/retail/expenses", "/retail/customers", "/retail/credit", "/retail/suppliers", "/retail/ledgers/suppliers"];
  for (const ticks of [effectivePermissions("counter", []), presetPermissionsForRole("counter")]) {
    for (const href of five) assert.ok(navEntryTicked(href, ticks), `${href} open for counter`);
  }
  const base = presetPermissionsForRole("counter");
  const noSupplier = base.filter((k) => k !== "supplier_payment");
  assert.equal(navEntryTicked("/retail/suppliers", noSupplier), false);
  assert.equal(navEntryTicked("/retail/ledgers/suppliers", noSupplier), false);
  const noExpenses = base.filter((k) => k !== "expenses");
  assert.equal(navEntryTicked("/retail/expenses", noExpenses), false);
  assert.equal(navEntryTicked("/retail/expenses", ["export_data"]), false);
  const noCustomer = base.filter((k) => k !== "customers_manage");
  assert.equal(navEntryTicked("/retail/customers", noCustomer), false);
});
