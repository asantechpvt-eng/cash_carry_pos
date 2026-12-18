// Unit tests for the sidebar Find inner tabs
// (lib/sidebar-inner-entries.ts, owner order 7 Dec 2026 ~22:10:
// "is m andr wali tabs b ayn search m"). Run:
// node --test lib/sidebar-inner-entries.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import {
  buildSidebarInnerEntries,
  MOVEMENT_TABS,
  PAYROLL_TABS,
  RETAIL_SETTINGS_SECTIONS,
  STOCK_TABS,
  STOCK_VIEWS,
  payrollTabsForRole,
} from "./sidebar-inner-entries.ts";
import { filterSidebarItems } from "./sidebar-search.ts";
import { groupNavItems } from "./nav-groups.ts";

const ALL_VISIBLE = () => true;
const NONE_VISIBLE = () => false;

test("payroll tabs follow the PayrollApp role rule", () => {
  // Owner: all nine. Retail supervisor (manager): all nine.
  assert.equal(payrollTabsForRole("owner", "retail").length, 9);
  assert.equal(payrollTabsForRole("supervisor", "retail").length, 9);
  // A restaurant supervisor is NOT the retail manager: no tabs.
  assert.deepEqual(payrollTabsForRole("supervisor", "restaurant"), []);
  // Accountant: the six accounting tabs only — no attendance
  // admin, no month register, no leave decisions.
  assert.deepEqual(
    payrollTabsForRole("accountant", "retail").map((t) => t.id),
    ["employees", "adjustments", "advances", "commission", "sheets", "settings"],
  );
  // Cashier / waiter / anyone else: no payroll tab at all.
  assert.deepEqual(payrollTabsForRole("cashier", "retail"), []);
  assert.deepEqual(payrollTabsForRole(null, "retail"), []);
});

test("payroll tab labels match the PayrollApp screen exactly", () => {
  const payroll = readFileSync(
    new URL("../app/payroll/PayrollApp.tsx", import.meta.url),
    "utf8",
  );
  for (const tab of PAYROLL_TABS) {
    assert.ok(
      payroll.includes(`"${tab.label}"`),
      `PayrollApp must show the label ${tab.label}`,
    );
  }
});

test("owner search sees every inner surface", () => {
  const entries = buildSidebarInnerEntries({
    role: "owner",
    businessType: "retail",
    parentVisible: ALL_VISIBLE,
  });
  const hrefs = entries.map((e) => e.href);
  // Payroll tabs deep-link with ?tab=.
  assert.ok(hrefs.includes("/payroll?tab=attendance"));
  assert.ok(hrefs.includes("/payroll?tab=settings"));
  assert.equal(
    entries.filter((e) => e.parentHref === "/payroll").length,
    9,
  );
  // Reports deep-link with ?report= (the hub's own deep link).
  assert.ok(hrefs.includes("/retail/reports?report=sales-by-day"));
  assert.ok(hrefs.includes("/retail/reports?report=consolidated"));
  assert.ok(hrefs.includes("/retail/reports?report=cashier-exceptions"));
  // Stock sub-views are plain routes.
  for (const view of STOCK_VIEWS) assert.ok(hrefs.includes(view.href));
  // Settings sections deep-link with ?section=.
  assert.ok(hrefs.includes("/retail/settings?section=banks"));
  assert.ok(hrefs.includes("/retail/settings?section=tax-fbr"));
  assert.equal(
    entries.filter((e) => e.parentHref === "/retail/settings").length,
    RETAIL_SETTINGS_SECTIONS.length,
  );
  // Top Selling slow tab.
  assert.ok(hrefs.includes("/retail/top-selling?tab=slow"));
});

test("a hidden parent hides its inner entries", () => {
  const entries = buildSidebarInnerEntries({
    role: "owner",
    businessType: "retail",
    parentVisible: (href) => href !== "/payroll",
  });
  assert.equal(entries.filter((e) => e.parentHref === "/payroll").length, 0);
  assert.ok(entries.some((e) => e.parentHref === "/retail/reports"));
  assert.deepEqual(
    buildSidebarInnerEntries({
      role: "owner",
      businessType: "retail",
      parentVisible: NONE_VISIBLE,
    }),
    [],
  );
});

test("cashier search never shows owner-only tabs", () => {
  const entries = buildSidebarInnerEntries({
    role: "cashier",
    businessType: "retail",
    parentVisible: ALL_VISIBLE,
  });
  const hrefs = entries.map((e) => e.href);
  // No payroll tab, no settings section, no stock view, no
  // manager-only report — the cashier never sees them on screen.
  assert.equal(entries.filter((e) => e.parentHref === "/payroll").length, 0);
  assert.equal(
    entries.filter((e) => e.parentHref === "/retail/settings").length,
    0,
  );
  assert.equal(
    entries.filter((e) => e.parentHref === "/retail/stock").length,
    0,
  );
  assert.ok(!hrefs.includes("/retail/reports?report=sales-by-day"));
  assert.ok(!hrefs.includes("/retail/top-selling?tab=slow"));
  // The ONE report his API answers — customer ledgers — is there.
  assert.ok(hrefs.includes("/retail/reports?report=customer-ledgers"));
});

test("Find shows only ticked reports (counter/accountant, one tick)", () => {
  for (const role of ["counter", "cashier", "accountant", "supervisor"]) {
    const entries = buildSidebarInnerEntries({
      role,
      businessType: "retail",
      parentVisible: ALL_VISIBLE,
      permissions: ["report:sales-by-day"],
    });
    assert.deepEqual(
      entries
        .filter((e) => e.parentHref === "/retail/reports")
        .map((e) => e.href),
      ["/retail/reports?report=sales-by-day"],
      role,
    );
  }
  // No report tick = no report title in Find at all.
  const none = buildSidebarInnerEntries({
    role: "counter",
    businessType: "retail",
    parentVisible: ALL_VISIBLE,
    permissions: new Set(["sell"]),
  });
  assert.equal(
    none.filter((e) => e.parentHref === "/retail/reports").length,
    0,
  );
  // Owner always sees every report, ticks or not.
  const owner = buildSidebarInnerEntries({
    role: "owner",
    businessType: "retail",
    parentVisible: ALL_VISIBLE,
    permissions: [],
  });
  assert.ok(
    owner.some((e) => e.href === "/retail/reports?report=sales-by-day"),
  );
  // Ticks not loaded yet: accountant keeps legacy all-reports,
  // counter only Customer Ledger (never the whole catalog).
  const acct = buildSidebarInnerEntries({
    role: "accountant",
    businessType: "retail",
    parentVisible: ALL_VISIBLE,
  });
  assert.ok(
    acct.some((e) => e.href === "/retail/reports?report=sales-by-day"),
  );
  const counter = buildSidebarInnerEntries({
    role: "counter",
    businessType: "retail",
    parentVisible: ALL_VISIBLE,
  });
  assert.deepEqual(
    counter
      .filter((e) => e.parentHref === "/retail/reports")
      .map((e) => e.href),
    ["/retail/reports?report=customer-ledgers"],
  );
});

test("accountant search shows his six payroll tabs, nothing else new", () => {
  const entries = buildSidebarInnerEntries({
    role: "accountant",
    businessType: "retail",
    parentVisible: ALL_VISIBLE,
  });
  assert.deepEqual(
    entries
      .filter((e) => e.parentHref === "/payroll")
      .map((e) => e.href),
    [
      "/payroll?tab=employees",
      "/payroll?tab=adjustments",
      "/payroll?tab=advances",
      "/payroll?tab=commission",
      "/payroll?tab=sheets",
      "/payroll?tab=settings",
    ],
  );
});

test("keyword search finds inner entries by code and synonym", () => {
  const entries = buildSidebarInnerEntries({
    role: "owner",
    businessType: "retail",
    parentVisible: ALL_VISIBLE,
  });
  // "c-11" is the salesperson report's code, not its label.
  assert.deepEqual(
    filterSidebarItems(entries, "c-11").map((e) => e.href),
    ["/retail/reports?report=salesperson-sales"],
  );
  // "credit" is the customer ledgers' synonym (owner Dec 12, 2026
  // Roman Urdu sweep — "khata" was removed from the keywords).
  assert.ok(
    filterSidebarItems(entries, "credit").some(
      (e) => e.href === "/retail/reports?report=customer-ledgers",
    ),
  );
  // Label substring still works: "attendance" finds the tab.
  assert.deepEqual(
    filterSidebarItems(entries, "attendance").map((e) => e.href),
    ["/payroll?tab=attendance"],
  );
  // "movement" finds Movement History under Stock (first hit)
  // and its kind tabs behind it.
  const movementHits = filterSidebarItems(entries, "movement").map(
    (e) => e.href,
  );
  assert.equal(movementHits[0], "/retail/stock/movement");
  assert.ok(movementHits.includes("/retail/stock/movement?tab=purchase_return"));
  // Current-live inner tabs (Dec 8): Stock tabs, Compare Rates,
  // Color Scheme section, branch-transfers report.
  const hrefs = entries.map((e) => e.href);
  assert.ok(hrefs.includes("/retail/stock?tab=audit"));
  assert.ok(hrefs.includes("/retail/stock?tab=transfers"));
  assert.ok(hrefs.includes("/retail/stock/rate-compare"));
  assert.ok(hrefs.includes("/retail/settings?section=color-scheme"));
  assert.ok(hrefs.includes("/retail/reports?report=branch-transfers"));
  assert.ok(hrefs.includes("/retail/reports?report=price-change-history"));
  assert.equal(
    entries.filter((e) => e.parentHref === "/retail/stock").length,
    STOCK_VIEWS.length + STOCK_TABS.length + MOVEMENT_TABS.length,
  );
});

test("inner hits group with their parent", () => {
  assert.deepEqual(
    groupNavItems([
      { href: "/payroll?tab=attendance" },
      { href: "/retail/reports?report=sales-by-day" },
      { href: "/retail/stock/movement" },
      { href: "/retail/settings?section=banks" },
    ]).map((g) => g.id),
    ["sales", "inventory", "staff", "setup"],
  );
});

test("every settings section has its anchor on the settings page", () => {
  const settings = readFileSync(
    new URL(
      "../app/retail/settings/RetailSettingsApp.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  for (const section of RETAIL_SETTINGS_SECTIONS) {
    assert.ok(
      settings.includes(`id="settings-${section.id}"`),
      `settings page must carry the anchor settings-${section.id}`,
    );
  }
  // The deep-link reader is wired: ?section= scrolls the anchor.
  assert.ok(settings.includes('searchParams.get("section")'));
  assert.ok(settings.includes("scrollIntoView"));
});

test("every stock sub-view is a real route", () => {
  for (const view of STOCK_VIEWS) {
    const page = new URL(
      `../app${view.href}/page.tsx`,
      import.meta.url,
    );
    assert.ok(existsSync(page), `${view.href} must be a real route`);
  }
});

test("deep-link readers are wired on the tabbed pages", () => {
  const payroll = readFileSync(
    new URL("../app/payroll/PayrollApp.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(payroll.includes('searchParams.get("tab")'));
  const topSelling = readFileSync(
    new URL(
      "../app/retail/top-selling/TopSellingApp.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.ok(topSelling.includes('searchParams.get("tab")'));
  const stock = readFileSync(
    new URL("../app/retail/stock/StockApp.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(stock.includes('searchParams.get("tab")'));
  // Every Stock tab label is on the Stock screen exactly.
  for (const tab of STOCK_TABS) {
    assert.ok(
      stock.includes(`label: "${tab.label}"`) || stock.includes("label: `" + tab.label),
      `StockApp must show the tab ${tab.label}`,
    );
  }
  const movement = readFileSync(
    new URL(
      "../app/retail/stock/movement/MovementApp.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.ok(movement.includes('searchParams.get("tab")'));
  for (const tab of MOVEMENT_TABS) {
    assert.ok(
      movement.includes(`"${tab.label}"`),
      `MovementApp must show the tab ${tab.label}`,
    );
  }
});

test("AppShell wires the inner entries into Find (source markers)", () => {
  const read = (rel: string) =>
    readFileSync(new URL(rel, import.meta.url), "utf8");
  const shell = read("../app/components/AppShell.tsx");
  assert.ok(shell.includes("buildSidebarInnerEntries"));
  assert.ok(shell.includes("filterSidebarItems(searchableNavItems, navQuery)"));
  assert.ok(shell.includes("firstSidebarMatch(searchableNavItems, navQuery)"));
  // Inner hits show the parent tag beside the label.
  assert.ok(shell.includes("parentShort"));
});

test("Customer once in menu (asal ledger); A-03/A-04 are report names only (owner Dec 11, 2026)", () => {
  const shell = readFileSync(
    new URL("../app/components/AppShell.tsx", import.meta.url),
    "utf8",
  );
  const nav = shell.split("const BARE_PREFIXES")[0];
  assert.equal(
    (nav.match(/label: "Customer"/g) ?? []).length,
    1,
    "exactly one Customer sidebar entry",
  );
  assert.equal(
    (nav.match(/label: "Supplier"/g) ?? []).length,
    1,
    "exactly one Supplier sidebar entry",
  );
  // Dec 15, 2026: Customer / Customer Ledger are two clearly named
  // entries (client could not find either) — Customer Ledger is the
  // asal ledger where payment is recorded, listed exactly once.
  assert.equal(
    (nav.match(/label: "Customer Ledger"/g) ?? []).length,
    1,
    "exactly one Customer Ledger sidebar entry",
  );
  assert.ok(
    nav.includes('{ href: "/retail/credit", label: "Customer Ledger"'),
    "the Customer Ledger entry is the asal ledger where payment is recorded",
  );
  assert.ok(
    !nav.includes('{ href: "/retail/ledgers/customers", label:'),
    "the A-03 report page has no menu entry",
  );
  const hub = readFileSync(
    new URL("./retail-reports-hub.ts", import.meta.url),
    "utf8",
  );
  assert.ok(hub.includes('title: "Customer Ledger (A-03)"'));
  assert.ok(hub.includes('title: "Supplier Ledger (A-04)"'));
});
