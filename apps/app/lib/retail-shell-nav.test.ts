// Unit tests for the retail-family shell nav decision
// (lib/retail-shell-nav.ts, Xona full-parity Nov 2026): which
// retail and bakery routes hide the sidebar, and what the
// counter's back arrow does.
// Owner order, 9 Dec 2026: every retail-family header back arrow
// is icon-only and toggles the sidebar in place; no Dashboard or
// parent label/link remains. Owner rule,
// 10 Nov 2026 ~04:12: the bakery sidebar behaves EXACTLY like
// the retail sidebar — no difference.
// Run: node --test lib/retail-shell-nav.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  RETAIL_DASHBOARD_HREF,
  RETAIL_TOGGLE_SIDEBAR_EVENT,
  isRetailFullWidthRoute,
  toggleRetailSidebar,
} from "./retail-shell-nav.ts";

// Source pins for the sidebar-arrow rule (owner order, 9 Dec
// 2026): PageHeader's retail mode is the shared icon button.
const root = dirname(fileURLToPath(import.meta.url));
const uiSrc = readFileSync(join(root, "../app/components/ui.tsx"), "utf8");
const shellNavSrc = readFileSync(join(root, "./retail-shell-nav.ts"), "utf8");

// Every retail route that exists today (plus the new Expenses
// pair and the Xona full-parity tabs) — the chrome-mode decision
// is pinned per route, so a future route cannot silently gain or
// lose the sidebar.
const FULL_WIDTH_ROUTES = [
  "/retail/counter",
  "/retail/day-close",
  "/retail/credit",
  "/retail/sales",
  "/retail/top-selling",
  "/retail/ledgers/customers",
  "/retail/customers",
  "/retail/ledgers/suppliers",
  "/retail/suppliers",
  "/retail/products",
  "/retail/categories",
  "/retail/products/import",
  "/retail/prices",
  "/retail/stock",
  "/retail/purchases",
  "/retail/stock/receive",
  "/retail/stock/labels",
  "/retail/stock/purchase-counter",
  "/retail/transfers",
  "/retail/reports",
  "/retail/settings",
  "/retail/schemes",
  "/retail/manual-profits",
  "/retail/expenses",
  "/retail/expenses/add",
];

test("every non-dashboard retail route hides the sidebar on entry", () => {
  for (const route of FULL_WIDTH_ROUTES) {
    assert.equal(isRetailFullWidthRoute(route), true, route);
  }
});

// Bakery routes (owner rule, 10 Nov 2026: the bakery sidebar
// behaves EXACTLY like the retail sidebar — no difference). The
// bakery Dashboard is the shared /retail/dashboard, which keeps
// its sidebar; every /bakery/* page hides it on entry.
const BAKERY_FULL_WIDTH_ROUTES = [
  "/bakery/karkhana",
  "/bakery/raw-materials",
  "/bakery/production",
  "/bakery/recipes",
  "/bakery/advance-orders",
];

test("every bakery route hides the sidebar on entry", () => {
  for (const route of BAKERY_FULL_WIDTH_ROUTES) {
    assert.equal(isRetailFullWidthRoute(route), true, route);
  }
});

test("the bare /bakery path keeps the sidebar (like bare /retail)", () => {
  assert.equal(isRetailFullWidthRoute("/bakery"), false);
});

test("a future bakery route inherits the sidebar-less rule", () => {
  assert.equal(isRetailFullWidthRoute("/bakery/some-new-tab"), true);
});

test("the retail Dashboard keeps the sidebar", () => {
  assert.equal(isRetailFullWidthRoute("/retail/dashboard"), false);
  assert.equal(isRetailFullWidthRoute("/retail/dashboard/"), false);
});

test("the customer display is left alone (not a full-width route)", () => {
  assert.equal(isRetailFullWidthRoute("/retail/counter/display"), false);
});

test("restaurant, Desi and platform routes never hide the sidebar", () => {
  for (const route of [
    "/",
    "/till",
    "/orders",
    "/menu",
    "/expenses",
    "/settings",
    "/retail",
    "/retailer",
  ]) {
    assert.equal(isRetailFullWidthRoute(route), false, route);
  }
});

test("a future retail route inherits the sidebar-less rule", () => {
  assert.equal(isRetailFullWidthRoute("/retail/some-new-tab"), true);
});

test("the toggle-sidebar event name is pinned (AppShell listens for it)", () => {
  assert.equal(RETAIL_TOGGLE_SIDEBAR_EVENT, "asan:retail-toggle-sidebar");
  assert.equal(RETAIL_DASHBOARD_HREF, "/retail/dashboard");
});

test("PageHeader has separate Menu + Back buttons (owner order, 9 Dec 2026 ~15:25)", () => {
  assert.ok(
    uiSrc.includes('back?:') &&
      uiSrc.includes('"sidebar"') &&
      uiSrc.includes("iconOnly?: boolean"),
    "PageHeader must expose sidebar + icon-only inner back modes",
  );
  assert.ok(
    uiSrc.includes("export function MenuButton") &&
      uiSrc.includes("onClick={toggleRetailSidebar}") &&
      uiSrc.includes('aria-label="Menu"') &&
      uiSrc.includes("<span>Menu</span>") &&
      uiSrc.includes("export function BackButton") &&
      uiSrc.includes("<span>Back</span>") &&
      uiSrc.includes("export function MenuBackButtons"),
    "Menu (sidebar only) and Back (previous page only) must be two separate labelled buttons",
  );
  assert.ok(
    !uiSrc.includes("<span>{back.label}</span>") &&
      !uiSrc.includes("href={back.href}"),
    "the old labelled parent pill must be gone from PageHeader",
  );
  assert.ok(
    shellNavSrc.includes("export function toggleRetailSidebar(): void"),
    "toggleRetailSidebar helper must exist for every retail header arrow",
  );
});


test("top-level backs use sidebar mode, inner backs return to parent icon-only; shared surfaces too", () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? walk(path) : [path];
    });
  const files = [
    ...walk(join(root, "../app/retail")),
    ...walk(join(root, "../app/bakery")),
  ].filter((path) => path.endsWith(".tsx"));
  const source = files.map((path) => readFileSync(path, "utf8")).join("\n");
  // Inner pages (owner Dec 9 ~15:03 "inner tab sy back ka option
  // e ni") return to their parent via the icon-only inner back;
  // a labelled parent link is still forbidden everywhere.
  const innerBacks = source.match(/back=\{\{ href: "[^"]+", label: "[^"]+", iconOnly: true \}\}/g) ?? [];
  assert.ok(
    innerBacks.length >= 23,
    `every inner page must carry the icon-only parent back, found ${innerBacks.length}`,
  );
  assert.ok(
    !/back=\{\{ href: "[^"]+", label: "[^"]+" \}\}/.test(source),
    "no retail/bakery PageHeader may keep a labelled parent back link",
  );
  for (const inner of [
    "../app/retail/stock/assembly/AssemblyApp.tsx",
    "../app/retail/stock/movement/MovementApp.tsx",
    "../app/retail/stock/label-templates/StickerTemplatesApp.tsx",
    "../app/retail/products/import/ImportProducts.tsx",
    "../app/retail/expenses/add/AddExpenseApp.tsx",
  ]) {
    assert.ok(
      readFileSync(join(root, inner), "utf8").includes("iconOnly: true"),
      `${inner} is an inner page and must back to its parent`,
    );
  }
  for (const top of [
    "../app/retail/stock/StockApp.tsx",
    "../app/retail/products/ProductsCatalog.tsx",
    "../app/retail/prices/PricesApp.tsx",
  ]) {
    assert.ok(
      readFileSync(join(root, top), "utf8").includes('back="sidebar"'),
      `${top} is top-level and must keep the sidebar arrow`,
    );
  }
  assert.ok(
    !source.includes("← Dashboard") && !source.includes('label: "Dashboard"'),
    "no Dashboard back label may remain in retail/bakery screens",
  );
  assert.ok(
    (source.match(/back="sidebar"/g) ?? []).length >= 42,
    "top-level retail/bakery header backs must use sidebar mode",
  );
  for (const rel of [
    "../app/payroll/PayrollApp.tsx",
    "../app/account/page.tsx",
    "../app/components/AdminNav.tsx",
    "../app/retail/reports/ReportsApp.tsx",
  ]) {
    assert.ok(
      /SidebarBackButton|MenuBackButtons/.test(readFileSync(join(root, rel), "utf8")),
      `${rel} must carry the shared Menu + Back pair for retail-family tenants`,
    );
  }
});

test("the counter back arrow does not change the route and toggles the sidebar", () => {
  // Owner order, 9 Dec 2026 applies the same toggle to every
  // retail-family header arrow: toggleRetailSidebar must fire exactly one event
  // and touch nothing else — in particular it must NOT navigate.
  const dispatched: { type: string }[] = [];
  const location = { href: "https://staging.asantech.local/retail/counter" };
  class FakeCustomEvent {
    type: string;
    constructor(type: string) {
      this.type = type;
    }
  }
  const fakeWindow = {
    location,
    CustomEvent: FakeCustomEvent,
    dispatchEvent: (event: { type: string }) => {
      dispatched.push(event);
      return true;
    },
  };
  const previousWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = fakeWindow;
  try {
    toggleRetailSidebar();
  } finally {
    if (previousWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = previousWindow;
    }
  }
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0]?.type, RETAIL_TOGGLE_SIDEBAR_EVENT);
  assert.equal(
    location.href,
    "https://staging.asantech.local/retail/counter",
    "the route must not change when the back arrow is clicked",
  );
});

test("toggleRetailSidebar is a no-op without a window (SSR-safe)", () => {
  const previousWindow = (globalThis as { window?: unknown }).window;
  delete (globalThis as { window?: unknown }).window;
  try {
    assert.doesNotThrow(() => toggleRetailSidebar());
  } finally {
    if (previousWindow !== undefined) {
      (globalThis as { window?: unknown }).window = previousWindow;
    }
  }
});
