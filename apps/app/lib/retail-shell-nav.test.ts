// Unit tests for the retail-family shell nav decision
// (lib/retail-shell-nav.ts, Xona full-parity Nov 2026): which
// retail and bakery routes hide the sidebar, and what the
// counter's back arrow does.
// Owner order, 8 Dec 2026: PageHeader back NAVIGATES to the
// parent page via direct link (the Nov 9 in-place toggle now
// applies ONLY to the counter's own back arrow — navigating away
// from the counter would lose the in-progress bill). Owner rule,
// 10 Nov 2026 ~04:12: the bakery sidebar behaves EXACTLY like
// the retail sidebar — no difference.
// Run: node --test lib/retail-shell-nav.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  RETAIL_DASHBOARD_HREF,
  RETAIL_TOGGLE_SIDEBAR_EVENT,
  isRetailFullWidthRoute,
  toggleRetailSidebar,
} from "./retail-shell-nav.ts";

// Source pins for the navigation rule (owner order, 8 Dec 2026):
// PageHeader back links to its parent; the toggle helper stays
// for the counter only.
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

test("PageHeader back navigates to the parent page (owner order, 8 Dec 2026)", () => {
  // The Nov 9 in-place toggle now applies ONLY to the counter's
  // own back arrow. PageHeader renders a direct Link to its
  // parent href — pinned here by source: no toggle call, no
  // backOpensSidebar helper (deleted with the old rule).
  assert.ok(
    uiSrc.includes("href={back.href}"),
    "PageHeader back must link to the parent href",
  );
  assert.ok(
    !uiSrc.includes("toggleRetailSidebar"),
    "PageHeader must not toggle the sidebar",
  );
  assert.ok(
    !shellNavSrc.includes("backOpensSidebar"),
    "backOpensSidebar helper must be gone (old toggle rule removed)",
  );
  assert.ok(
    shellNavSrc.includes("export function toggleRetailSidebar(): void"),
    "toggleRetailSidebar helper must still exist for the counter",
  );
});

test("the counter back arrow does not change the route and toggles the sidebar", () => {
  // Owner rules 9 + 22 Nov 2026, scoped to the counter only
  // (owner order, 8 Dec 2026 moved PageHeader back to
  // navigation): toggleRetailSidebar must fire exactly one event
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
