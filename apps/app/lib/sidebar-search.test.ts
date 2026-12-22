// Unit tests for the sidebar Find (lib/sidebar-search.ts,
// owner order 10 Nov 2026 ~04:19: "sidebar mn find ki b field
// ho"). Run: node --test lib/sidebar-search.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  dedupeSidebarItems,
  filterSidebarItems,
  firstSidebarMatch,
  normalizeSidebarQuery,
} from "./sidebar-search.ts";

// A slice of real sidebar labels, in NAV order — retail + bakery.
const ITEMS = [
  { href: "/retail/dashboard", label: "Dashboard" },
  { href: "/retail/counter", label: "Sale Counter" },
  { href: "/bakery/karkhana", label: "Production" },
  { href: "/bakery/raw-materials", label: "Raw Materials" },
  { href: "/bakery/production", label: "Production Orders" },
  { href: "/bakery/recipes", label: "Recipes" },
  { href: "/retail/stock", label: "Stock" },
  { href: "/retail/products", label: "Products" },
];

test("empty query returns every item in NAV order", () => {
  assert.deepEqual(filterSidebarItems(ITEMS, ""), ITEMS);
  assert.deepEqual(filterSidebarItems(ITEMS, "   "), ITEMS);
});

test("typing filters the list by label", () => {
  assert.deepEqual(filterSidebarItems(ITEMS, "production"), [
    { href: "/bakery/karkhana", label: "Production" },
    { href: "/bakery/production", label: "Production Orders" },
  ]);
  assert.deepEqual(filterSidebarItems(ITEMS, "stock"), [
    { href: "/retail/stock", label: "Stock" },
  ]);
  // Substring, not just prefix: "tion" matches Production.
  assert.deepEqual(filterSidebarItems(ITEMS, "tion"), [
    { href: "/bakery/karkhana", label: "Production" },
    { href: "/bakery/production", label: "Production Orders" },
  ]);
});

test("matching is case-insensitive and ignores surrounding spaces", () => {
  assert.deepEqual(filterSidebarItems(ITEMS, "PRODUCTION"), [
    { href: "/bakery/karkhana", label: "Production" },
    { href: "/bakery/production", label: "Production Orders" },
  ]);
  assert.deepEqual(filterSidebarItems(ITEMS, "  stock  "), [
    { href: "/retail/stock", label: "Stock" },
  ]);
  assert.equal(normalizeSidebarQuery("  Prod "), "prod");
});

test("no match returns an empty list", () => {
  assert.deepEqual(filterSidebarItems(ITEMS, "zzzz"), []);
  assert.deepEqual(filterSidebarItems(ITEMS, "productionn"), []);
});

test("clearing the query restores the full list", () => {
  const filtered = filterSidebarItems(ITEMS, "production");
  assert.equal(filtered.length, 2);
  assert.deepEqual(filterSidebarItems(ITEMS, ""), ITEMS);
});

test("Enter navigates to the first match in NAV order", () => {
  assert.deepEqual(firstSidebarMatch(ITEMS, "production"), {
    href: "/bakery/karkhana",
    label: "Production",
  });
  // "pro" matches two labels — the first in NAV order wins
  // (Production comes before Products).
  assert.deepEqual(firstSidebarMatch(ITEMS, "pro"), {
    href: "/bakery/karkhana",
    label: "Production",
  });
  assert.equal(firstSidebarMatch(ITEMS, "zzzz"), null);
  assert.equal(firstSidebarMatch(ITEMS, ""), ITEMS[0]);
});

test("Find shows one hit per page; keywords entry wins (owner Dec 9, 2026 perfect, no duplicate)", () => {
  const items = [
    { href: "/retail/accounts/transactions", label: "Account Transactions" },
    { href: "/retail/accounts/heads", label: "Account Heads" },
    {
      href: "/retail/accounts/transactions",
      label: "Account Transactions",
      keywords: "accounts journal voucher",
    },
    {
      href: "/retail/accounts/heads",
      label: "Account Heads",
      keywords: "accounts chart of accounts",
    },
  ];
  const deduped = dedupeSidebarItems(items);
  assert.equal(deduped.length, 2);
  assert.equal(filterSidebarItems(deduped, "journal").length, 1);
  assert.equal(filterSidebarItems(deduped, "account").length, 2);
});

test("AppShell wires the search box (source markers)", () => {
  // The search box sits in the desktop sidebar, above the nav:
  // typed query filters the visible items, Enter jumps to the
  // first match, the query clears on navigation. String
  // assertions are the honest check here (same style as
  // lib/retail-xona-scale.test.ts) — there is no DOM harness.
  const read = (rel: string) =>
    readFileSync(new URL(rel, import.meta.url), "utf8");
  const shell = read("../app/components/AppShell.tsx");
  const css = read("../app/globals.css");
  assert.ok(shell.includes('aria-label="Find in menu"'));
  assert.ok(shell.includes('placeholder="Find…"'));
  assert.ok(shell.includes("filterSidebarItems(searchableNavItems, navQuery)"));
  assert.ok(shell.includes("groupNavItems(searchedNavItems)"));
  assert.ok(
    shell.includes(
      "firstSidebarMatch(searchableNavItems, navQuery)",
    ),
  );
  assert.ok(shell.includes("router.push(first.href)"));
  assert.ok(shell.includes("No matching menu item."));
  // The box hides in the collapsed icon rail, like the labels.
  assert.ok(
    css.includes('html[data-sidebar="collapsed"] .shell-navsearch'),
  );
});
