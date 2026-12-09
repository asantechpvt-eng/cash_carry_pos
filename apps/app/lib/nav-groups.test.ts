// Unit tests for the grouped sidebar nav (lib/nav-groups.ts). Run:
// node --test lib/nav-groups.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  NAV_GROUPS,
  NAV_GROUP_BY_HREF,
  groupNavItems,
  navGroupsAreValid,
} from "./nav-groups.ts";

// Every href in AppShell's NAV list (plus the two incoming sibling
// entries, pre-registered for the batch merge). If a future NAV
// entry is added without a group, this list must grow with it —
// an unmapped href still renders (General fallback), but the test
// keeps the map honest.
const ALL_NAV_HREFS = [
  "/",
  "/owner-dashboard",
  "/assistant",
  "/till",
  "/retail/counter",
  "/retail/dashboard",
  "/retail/day-close",
  "/retail/reports",
  "/retail/schemes",
  "/retail/credit",
  "/kds",
  "/waiter",
  "/rider",
  "/delivery",
  "/orders",
  "/self-orders",
  "/reservations",
  "/reports",
  "/customers",
  "/accounting",
  "/expenses",
  "/inventory",
  "/warehouse",
  "/demands",
  "/my-section",
  "/payroll",
  "/staff",
  "/loyalty",
  "/promotions",
  "/feedback",
  "/menu",
  "/retail/products",
  "/retail/prices",
  "/retail/stock",
  "/retail/transfers",
  "/retail/settings",
  "/settings",
  "/my-salary",
  "/my-attendance",
];

test("every nav entry maps to a declared group", () => {
  assert.equal(navGroupsAreValid(), true);
  for (const href of ALL_NAV_HREFS) {
    const group = NAV_GROUP_BY_HREF[href];
    assert.ok(group, `${href} has no group`);
    assert.ok(
      NAV_GROUPS.some((g) => g.id === group),
      `${href} maps to undeclared group ${group}`,
    );
  }
});

test("groups render in the declared order, NAV order kept inside a group", () => {
  const items = [
    { href: "/settings" },
    { href: "/orders" },
    { href: "/till" },
    { href: "/" },
    { href: "/staff" },
    { href: "/payroll" },
  ];
  const grouped = groupNavItems(items);
  assert.deepEqual(
    grouped.map((g) => g.id),
    ["general", "sales", "staff", "setup"],
  );
  assert.deepEqual(
    grouped.find((g) => g.id === "sales")?.items.map((i) => i.href),
    ["/orders", "/till"],
  );
  assert.deepEqual(
    grouped.find((g) => g.id === "staff")?.items.map((i) => i.href),
    ["/staff", "/payroll"],
  );
});

test("empty groups are omitted — a role with few entries sees no bare headers", () => {
  const grouped = groupNavItems([{ href: "/till" }, { href: "/" }]);
  assert.deepEqual(
    grouped.map((g) => g.id),
    ["general", "sales"],
  );
});

test("an unmapped href falls back to General instead of disappearing", () => {
  const grouped = groupNavItems([{ href: "/some-future-page" }]);
  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].id, "general");
  assert.deepEqual(
    grouped[0].items.map((i) => i.href),
    ["/some-future-page"],
  );
});

test("My Salary and My Attendance land in the Staff group", () => {
  assert.equal(NAV_GROUP_BY_HREF["/my-salary"], "staff");
  assert.equal(NAV_GROUP_BY_HREF["/my-attendance"], "staff");
  const grouped = groupNavItems([
    { href: "/self-orders" },
    { href: "/my-salary" },
    { href: "/my-attendance" },
    { href: "/payroll" },
    { href: "/staff" },
  ]);
  assert.deepEqual(
    grouped.find((g) => g.id === "staff")?.items.map((i) => i.href),
    ["/self-orders", "/my-salary", "/my-attendance", "/payroll", "/staff"],
  );
});

test("the retail sidebar groups cleanly: counter, dashboard, settings", () => {
  const grouped = groupNavItems([
    { href: "/" },
    { href: "/retail/counter" },
    { href: "/retail/dashboard" },
    { href: "/retail/products" },
    { href: "/retail/settings" },
  ]);
  assert.deepEqual(
    grouped.map((g) => g.id),
    ["general", "sales", "inventory", "setup"],
  );
});

test("Reports and Schemes land in the Sales group (DoE Train B)", () => {
  assert.equal(NAV_GROUP_BY_HREF["/retail/reports"], "sales");
  assert.equal(NAV_GROUP_BY_HREF["/retail/schemes"], "sales");
  const grouped = groupNavItems([
    { href: "/" },
    { href: "/retail/day-close" },
    { href: "/retail/reports" },
    { href: "/retail/schemes" },
  ]);
  assert.deepEqual(
    grouped.find((g) => g.id === "sales")?.items.map((i) => i.href),
    ["/retail/day-close", "/retail/reports", "/retail/schemes"],
  );
});

test("the two ledgers sit together in Finance, Customer Ledger once (owner Dec 9, 2026)", () => {
  assert.equal(NAV_GROUP_BY_HREF["/retail/ledgers/customers"], "finance");
  assert.equal(NAV_GROUP_BY_HREF["/retail/ledgers/suppliers"], "finance");
  assert.equal(NAV_GROUP_BY_HREF["/retail/credit"], "finance");
  const grouped = groupNavItems([
    { href: "/retail/manual-profits" },
    { href: "/retail/accounts/transactions" },
    { href: "/retail/accounts/heads" },
    { href: "/retail/ledgers/customers" },
    { href: "/retail/ledgers/suppliers" },
  ]);
  assert.deepEqual(
    grouped.map((g) => g.id),
    ["finance"],
  );
});
