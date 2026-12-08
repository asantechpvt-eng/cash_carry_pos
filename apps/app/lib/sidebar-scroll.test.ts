// Unit tests for the sidebar nav scroll restore + the labeled
// PageHeader back (lib/sidebar-scroll.ts, owner orders 8 Dec 2026):
// (1) back karne par sidebar wohi jagah mile jahan khade thay —
// the nav remounts when it hides/shows, so scrollTop must be
// saved (session-scoped) and restored, with the active item
// scrolled into view; (2) har tab par back icon + text label ho —
// icon-only back was missed ("back jny ka option e ni h").
// Run: node --test lib/sidebar-scroll.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BACK_RETURN_KEY,
  clampSidebarNavScroll,
  clearBackReturn,
  isElementVisibleInScrollParent,
  matchNavHref,
  readBackReturn,
  readPageScroll,
  readSidebarNavScroll,
  rememberBackReturn,
  SIDEBAR_NAV_SCROLL_KEY,
  writePageScroll,
  writeSidebarNavScroll,
} from "./sidebar-scroll.ts";

// --- fake sessionStorage behind a fake window ---
function installFakeWindow() {
  const store = new Map<string, string>();
  (globalThis as unknown as { window: unknown }).window = {
    sessionStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    },
  };
  return store;
}

test("write then read round-trips the saved scrollTop", () => {
  installFakeWindow();
  writeSidebarNavScroll(342);
  assert.equal(readSidebarNavScroll(), 342);
});

test("zero/negative/NaN clears the saved position (fresh top)", () => {
  const store = installFakeWindow();
  writeSidebarNavScroll(200);
  writeSidebarNavScroll(0);
  assert.equal(store.has(SIDEBAR_NAV_SCROLL_KEY), false);
  assert.equal(readSidebarNavScroll(), 0);
  writeSidebarNavScroll(-5);
  assert.equal(readSidebarNavScroll(), 0);
  writeSidebarNavScroll(Number.NaN);
  assert.equal(readSidebarNavScroll(), 0);
});

test("junk in storage reads as 0, never throws", () => {
  const store = installFakeWindow();
  store.set(SIDEBAR_NAV_SCROLL_KEY, "not-a-number");
  assert.equal(readSidebarNavScroll(), 0);
  store.set(SIDEBAR_NAV_SCROLL_KEY, "123.9");
  assert.equal(readSidebarNavScroll(), 123);
});

test("helpers never throw without a window (SSR)", () => {
  delete (globalThis as unknown as { window?: unknown }).window;
  assert.equal(readSidebarNavScroll(), 0);
  writeSidebarNavScroll(100);
  assert.equal(readSidebarNavScroll(), 0);
});

test("clamp keeps the saved value inside the container", () => {
  assert.equal(clampSidebarNavScroll(342, 2000, 600), 342);
  assert.equal(clampSidebarNavScroll(5000, 2000, 600), 1400);
  assert.equal(clampSidebarNavScroll(0, 2000, 600), 0);
  assert.equal(clampSidebarNavScroll(-3, 2000, 600), 0);
  assert.equal(clampSidebarNavScroll(50, 400, 600), 0);
});

test("active-item visibility check matches the viewport", () => {
  const nav = { top: 100, bottom: 700 };
  assert.equal(
    isElementVisibleInScrollParent({ top: 200, bottom: 240 }, nav),
    true,
  );
  assert.equal(
    isElementVisibleInScrollParent({ top: 50, bottom: 120 }, nav),
    false,
  );
  assert.equal(
    isElementVisibleInScrollParent({ top: 680, bottom: 720 }, nav),
    false,
  );
  assert.equal(
    isElementVisibleInScrollParent({ top: 100, bottom: 700 }, nav),
    true,
  );
});

// --- back-return place (owner Dec 8 ~19:52, Prices screenshot) ---
test("back-return round-trips the tab being left", () => {
  installFakeWindow();
  rememberBackReturn("/retail/prices", "/retail/dashboard");
  const back = readBackReturn();
  assert.equal(back?.from, "/retail/prices");
  assert.equal(back?.to, "/retail/dashboard");
  clearBackReturn();
  assert.equal(readBackReturn(), null);
});

test("back-return ignores same-page, empty and stale records", () => {
  const store = installFakeWindow();
  rememberBackReturn("/retail/prices", "/retail/prices");
  assert.equal(readBackReturn(), null);
  rememberBackReturn("", "/retail/dashboard");
  assert.equal(readBackReturn(), null);
  store.set(
    BACK_RETURN_KEY,
    JSON.stringify({
      from: "/retail/prices",
      to: "/retail/dashboard",
      at: Date.now() - 60_000,
    }),
  );
  assert.equal(readBackReturn(), null, "stale back-return must not land");
  store.set(BACK_RETURN_KEY, "junk{");
  assert.equal(readBackReturn(), null);
});

test("matchNavHref: exact wins, else longest prefix, / is exact-only", () => {
  const hrefs = [
    "/",
    "/retail/dashboard",
    "/retail/stock",
    "/retail/credit",
    "/retail/credit/reminders",
    "/retail/prices",
  ];
  assert.equal(matchNavHref("/retail/prices", hrefs), "/retail/prices");
  assert.equal(
    matchNavHref("/retail/credit/reminders", hrefs),
    "/retail/credit/reminders",
  );
  assert.equal(matchNavHref("/retail/stock/movement", hrefs), "/retail/stock");
  assert.equal(matchNavHref("/retail/credit/abc", hrefs), "/retail/credit");
  assert.equal(matchNavHref("/", hrefs), "/");
  assert.equal(matchNavHref("/retail/unknown", hrefs), null);
  assert.equal(matchNavHref("", hrefs), null);
});

test("page scroll round-trips per route and clears on zero", () => {
  installFakeWindow();
  writePageScroll("/retail/dashboard", 640);
  assert.equal(readPageScroll("/retail/dashboard"), 640);
  assert.equal(readPageScroll("/retail/stock"), 0);
  writePageScroll("/retail/dashboard", 0);
  assert.equal(readPageScroll("/retail/dashboard"), 0);
});

// --- source pins: the wiring must exist where the fix lives ---
const root = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(root, rel), "utf8");
const ui = read("../app/components/ui.tsx");
const appShell = read("../app/components/AppShell.tsx");

test("PageHeader banner back is labeled, not icon-only", () => {
  // The tone (banner) branch used to render a bare "←" in a 40px
  // circle/square; it must now render the parent label as text.
  assert.ok(
    ui.includes("<span>{back.label}</span>"),
    "tone + plain PageHeader back must render the parent label as text",
  );
  assert.ok(
    !ui.includes('h-10 w-10 rounded-full border border-white/35'),
    "icon-only dark back button must be gone",
  );
  assert.ok(
    !ui.includes('h-[45px] w-10 rounded-lg border border-line'),
    "icon-only light back button must be gone",
  );
  // Navigation behaviour (owner order, 8 Dec 2026 — supersedes
  // the Nov 9/22 toggle for PageHeader): the banner back must
  // NAVIGATE to the parent page via direct link, never toggle
  // the sidebar in place. The toggle lives only on the counter's
  // own back arrow (CounterApp).
  assert.ok(
    ui.includes("<Link") && ui.includes("href={back.href}"),
    "PageHeader back must render a Link to the parent page",
  );
  assert.ok(
    !ui.includes("onClick={toggleRetailSidebar}"),
    "PageHeader back must not toggle the sidebar",
  );
  assert.ok(
    !ui.includes("backOpensSidebar"),
    "PageHeader must not consult the removed backOpensSidebar helper",
  );
});

test("AppShell saves + restores the sidebar nav scroll", () => {
  assert.ok(
    appShell.includes("navScrollRef"),
    "sidebar nav must carry a ref for scroll save/restore",
  );
  assert.ok(
    appShell.includes("readSidebarNavScroll()"),
    "AppShell must restore the saved nav scrollTop",
  );
  assert.ok(
    appShell.includes("writeSidebarNavScroll("),
    "AppShell must save the nav scrollTop on scroll",
  );
  assert.ok(
    appShell.includes('data-active="true"'),
    "active nav item must be marked so it can be scrolled into view",
  );
  assert.ok(
    appShell.includes('scrollIntoView({ block: "nearest" })'),
    "active nav item must scroll into view when outside the viewport",
  );
  // Rules of Hooks (React #310, Oct 25 2026): the restore hooks
  // must sit ABOVE the bare early return — a hook below it broke
  // the first load after login+PIN.
  const appShellLines = appShell.split("\n");
  const bareIdx = appShellLines.findIndex((l) =>
    l.includes("if (bare) return <>{children}</>;"),
  );
  const refIdx = appShellLines.findIndex((l) =>
    l.includes("const navScrollRef = useRef"),
  );
  assert.notEqual(bareIdx, -1, "bare early return not found in AppShell.tsx");
  assert.notEqual(refIdx, -1, "navScrollRef not found in AppShell.tsx");
  assert.ok(
    refIdx < bareIdx,
    "sidebar scroll hooks must sit above the bare early return",
  );
});

test("back pill records came-from; landing shows that tab highlighted", () => {
  // Owner Dec 8 ~19:52: back from Prices landed at the dashboard
  // start with scroll hunting. The pill must record the tab being
  // left (both PageHeader branches) and AppShell must land with
  // that tab visible + highlighted, content scroll restored.
  assert.ok(
    ui.includes("rememberBackReturn(pathname, back.href)"),
    "PageHeader back must record the tab being left",
  );
  assert.equal(
    ui.split("onClick={onBackClick}").length - 1,
    2,
    "both PageHeader back branches must record the back-return",
  );
  assert.ok(
    appShell.includes("readBackReturn()"),
    "AppShell must consume the back-return record on landing",
  );
  assert.ok(
    appShell.includes("matchNavHref(cameFrom, hrefs)"),
    "AppShell must resolve the came-from tab to its sidebar item",
  );
  assert.ok(
    appShell.includes('data-last-visited={lastVisited ? "true" : undefined}'),
    "came-from sidebar item must carry the last-visited highlight",
  );
  assert.ok(
    appShell.includes("readPageScroll(pathname)"),
    "back landing must restore the page content scroll",
  );
  assert.ok(
    appShell.includes('if (navQuery !== "") return;'),
    "Find-filtered nav scrolling must not overwrite the saved place",
  );
});
