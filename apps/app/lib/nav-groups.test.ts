// Unit tests for the grouped sidebar nav (lib/nav-groups.ts). Run:
// node --test lib/nav-groups.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  accordionRetailNavGroupState,
  NAV_GROUPS,
  NAV_GROUP_BY_HREF,
  BAKERY_NAV_GROUPS,
  RETAIL_NAV_GROUPS,
  RETAIL_NAV_GROUP_BY_HREF,
  groupBakeryNavItems,
  groupNavItems,
  groupRetailNavItems,
  navGroupsAreValid,
  parseRetailNavGroupState,
  retailNavGroupForHref,
  retailNavGroupOpen,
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
    { href: "/retail/ledgers/customers" },
    { href: "/retail/ledgers/suppliers" },
  ]);
  assert.deepEqual(
    grouped.map((g) => g.id),
    ["finance"],
  );
});

// Retail 13-group menu (owner order 16 Dec 2026): roz ka kaam upar,
// naam wohi, duplicate nahi. Every retail-visible sidebar href.
const RETAIL_VISIBLE_HREFS = [
  "/",
  "/retail/counter",
  "/retail/dashboard",
  "/retail/day-close",
  "/retail/counter-history",
  "/retail/owner-day-close",
  "/retail/reports",
  "/retail/schemes",
  "/retail/expenses",
  "/retail/sales",
  "/retail/top-selling",
  "/retail/manual-profits",
  "/retail/accounts/transactions",
  "/retail/customers",
  "/retail/credit",
  "/retail/suppliers",
  "/retail/ledgers/suppliers",
  "/retail/h-office",
  "/my-salary",
  "/my-attendance",
  "/my-requests",
  "/payroll",
  "/retail/products",
  "/retail/departments",
  "/retail/branches",
  "/retail/categories",
  "/retail/prices",
  "/retail/branch-prices",
  "/retail/stock",
  "/retail/purchases",
  "/retail/purchase-returns",
  "/retail/transfers",
  "/retail/settings",
  "/retail/users",
];

test("retail menu: exactly 13 groups, Counter first, plain names, distinct icons", () => {
  assert.equal(RETAIL_NAV_GROUPS.length, 13);
  assert.deepEqual(
    RETAIL_NAV_GROUPS.map((g) => g.label),
    [
      "Counter", "Dashboard", "Sales", "Customer", "Supplier",
      "Products", "Stock", "Purchase", "Finance", "Reports",
      "Staff", "Shop Setup", "Help",
    ],
  );
  assert.equal(new Set(RETAIL_NAV_GROUPS.map((g) => g.id)).size, 13);
  // Owner Dec 16: no "Daily Work" label, professional saaf icons —
  // every group carries its OWN icon (no duplicates).
  assert.ok(!RETAIL_NAV_GROUPS.some((g) => /daily work/i.test(g.label)));
  assert.equal(new Set(RETAIL_NAV_GROUPS.map((g) => g.icon)).size, 13);
});

test("retail menu: every visible item in exactly one group, none dropped, no duplicates", () => {
  const grouped = groupRetailNavItems(
    RETAIL_VISIBLE_HREFS.map((href) => ({ href })),
  );
  const flat = grouped.flatMap((g) => g.items.map((i) => i.href));
  assert.equal(flat.length, RETAIL_VISIBLE_HREFS.length);
  assert.equal(new Set(flat).size, flat.length);
  assert.deepEqual(new Set(flat), new Set(RETAIL_VISIBLE_HREFS));
  for (const href of RETAIL_VISIBLE_HREFS) {
    assert.ok(RETAIL_NAV_GROUP_BY_HREF[href], `${href} unmapped`);
  }
});

test("retail menu: Counter holds Sale And Return + both closes, upar", () => {
  const grouped = groupRetailNavItems(
    RETAIL_VISIBLE_HREFS.map((href) => ({ href })),
  );
  assert.equal(grouped[0].id, "daily");
  assert.deepEqual(
    grouped[0].items.map((i) => i.href),
    ["/retail/counter", "/retail/day-close", "/retail/counter-history", "/retail/owner-day-close"],
  );
  assert.equal(retailNavGroupForHref("/retail/credit"), "customer");
  assert.equal(retailNavGroupForHref("/retail/ledgers/suppliers"), "supplier");
  assert.equal(retailNavGroupForHref("/retail/reports?report=audit"), "reports");
  assert.equal(retailNavGroupForHref("/assistant"), "help");
  assert.equal(retailNavGroupForHref("/some-future-page"), "dashboard");
});

test("retail menu: ALL groups closed by default, stored choice wins", () => {
  // Owner Dec 16: "Menu groups default close click submenu neeche"
  // — no group opens until its header is clicked (or the active
  // page's group auto-opens away from home/dashboard).
  for (const id of ["daily", "dashboard", "sales", "reports", "setup"] as const) {
    assert.equal(retailNavGroupOpen({}, id), false, id);
  }
  assert.equal(retailNavGroupOpen({ reports: true }, "reports"), true);
  assert.equal(retailNavGroupOpen({ daily: false }, "daily"), false);
  assert.deepEqual(parseRetailNavGroupState('{"daily":false,"junk":true,"sales":"x"}'), {
    daily: false,
  });
  assert.deepEqual(parseRetailNavGroupState("not json"), {});
  assert.deepEqual(parseRetailNavGroupState(null), {});
});

test("retail menu accordion: dusra open, pichla close (owner Dec 22)", () => {
  // Opening Supplier while Customer is open closes Customer.
  assert.deepEqual(accordionRetailNavGroupState("supplier", false), {
    supplier: true,
  });
  // Closing the open group leaves all closed.
  assert.deepEqual(accordionRetailNavGroupState("supplier", true), {});
  // Stored multi-open state from before the fix loads as one open.
  assert.deepEqual(
    parseRetailNavGroupState('{"customer":true,"supplier":true,"products":true}'),
    { customer: true },
  );
});

test("bakery menu: retail groups same-to-same plus one Production group (Dec 22, 2026)", () => {
  assert.deepEqual(
    BAKERY_NAV_GROUPS.map((g) => g.label),
    [
      "Counter", "Dashboard", "Sales", "Customer", "Supplier",
      "Products", "Stock", "Production", "Purchase", "Finance",
      "Reports", "Staff", "Shop Setup", "Help",
    ],
  );
  const bakeryHrefs = [
    "/bakery/karkhana", "/bakery/raw-materials", "/bakery/production",
    "/bakery/recipes", "/bakery/sections", "/bakery/demands",
    "/bakery/my-section", "/bakery/bake-plan", "/bakery/cakes",
    "/bakery/advance-orders", "/bakery/deliveries", "/bakery/leftovers",
    "/bakery/performance", "/bakery/settings",
  ];
  const grouped = groupBakeryNavItems(
    [
      { href: "/retail/customers" },
      { href: "/retail/credit" },
      { href: "/retail/suppliers" },
      { href: "/retail/ledgers/suppliers" },
      ...bakeryHrefs.map((href) => ({ href })),
    ],
  );
  const byId = new Map(grouped.map((g) => [g.id, g.items.map((i) => i.href)]));
  assert.deepEqual(byId.get("customer"), ["/retail/customers", "/retail/credit"]);
  assert.deepEqual(byId.get("supplier"), [
    "/retail/suppliers",
    "/retail/ledgers/suppliers",
  ]);
  assert.deepEqual(byId.get("production"), bakeryHrefs);
  const flat = grouped.flatMap((g) => g.items.map((i) => i.href));
  assert.equal(new Set(flat).size, flat.length, "no duplicate entries");
});
