// Retail shell navigation (Xona full-parity, Nov 2026) — the
// route -> chrome-mode decision for the retail suite, in one
// tested place. AppShell consumes exactly these helpers; no other
// file decides whether a retail-family page keeps its sidebar.
//
// Xona behaviour (verified live, 9 Nov 2026): the Dashboard keeps
// the full sidebar; EVERY other retail page hides the sidebar
// entirely. Our collapse stays as-is (persistent via localStorage,
// lib/sidebar.ts — superior to Xona's non-persistent collapse;
// not changed here).
//
// BACK ARROW — two different controls, two different rules:
//
// (a) PageHeader back (owner order, 8 Dec 2026): "is trha hr tab
// m yrr prev page m jany ka icon ho" — every tab carries a labeled
// "← {Parent}" pill that NAVIGATES to the parent page via direct
// link (never router.back(), so a directly-opened URL still
// works). The pill's href/label come from the screen itself
// (e.g. Movement History -> /retail/stock "Stock").
// (b) The COUNTER's back arrow (owner rules, 9 Nov 2026 ~20:23
// and 22 Nov 2026) keeps the OLD behaviour and is the ONLY
// toggle left: it reopens the sidebar IN PLACE on the counter —
// same page, no navigation, no route change — because navigating
// away from the counter would lose the in-progress bill. It is a
// TOGGLE (first click opens, next closes). AppShell owns the
// per-page override: it shows the sidebar when it hears
// RETAIL_TOGGLE_SIDEBAR_EVENT, and resets the override on every
// navigation — so a retail-family page still hides its sidebar
// on entry, exactly as before.
// The Nov 9 rejection was of Xona's back arrow as a HARD LINK to
// the retail Dashboard — PageHeader back is NOT that: each tab
// links to its own parent (Stock, Products, Expenses, Dashboard
// ...), never always-Dashboard.
//
// RETAIL FAMILY (owner rule, 10 Nov 2026 ~04:12, from his own
// live bakery-demo screen): the bakery sidebar must behave
// EXACTLY like the retail sidebar — no difference. Bakery routes
// live under /bakery/* (karkhana, raw-materials, production,
// recipes, advance-orders), so every rule in this file covers
// them exactly like /retail/* routes. The bakery Dashboard is
// the shared /retail/dashboard, which keeps its sidebar.
// Department-store tenants need nothing extra here: their extra
// pages are /retail/* (departments, branches) and already match.
//
// Scope: retail-family routes only. Restaurant/Desi/platform
// routes never match (isRetailFullWidthRoute is false for them),
// and the customer display (/retail/counter/display) is
// deliberately excluded — it is a second-monitor surface, left
// alone.

/** The retail Dashboard — the route that keeps the sidebar. */
export const RETAIL_DASHBOARD_HREF = "/retail/dashboard";

/** The customer display — chromeless already in intent, untouched. */
export const RETAIL_CUSTOMER_DISPLAY_HREF = "/retail/counter/display";

/**
 * Event a retail back arrow dispatches when clicked. AppShell
 * listens for it and toggles the sidebar in place (no navigation):
 * it opens the sidebar on a sidebar-less retail-family page and
 * closes it back to hidden on the next click. The name is pinned
 * by test — a rename must update AppShell.
 */
export const RETAIL_TOGGLE_SIDEBAR_EVENT = "asan:retail-toggle-sidebar";

/**
 * Fire RETAIL_TOGGLE_SIDEBAR_EVENT. Called ONLY by the counter's
 * back arrow (CounterApp) — PageHeader back navigates instead
 * (owner order, 8 Dec 2026). Performs no navigation and
 * touches no route state — the AppShell override does the work.
 * Safe to call outside a browser (no-op without window).
 */
export function toggleRetailSidebar(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new window.CustomEvent(RETAIL_TOGGLE_SIDEBAR_EVENT));
}

/**
 * Is this a retail-family route that renders WITHOUT the
 * sidebar (full-width content, back arrow on top)? True for
 * every /retail/* route except the Dashboard (which keeps the
 * sidebar) and the customer display (left alone), and for
 * every /bakery/* route (karkhana, raw-materials, production,
 * recipes, advance-orders — the bakery Dashboard is the shared
 * /retail/dashboard, already excluded). False for every other
 * route, so restaurant/Desi navigation is untouched.
 * This is the ON-ENTRY rule only: once the user opens the
 * sidebar with the back arrow, the AppShell override (not this
 * helper) keeps it visible until the next navigation.
 */
export function isRetailFullWidthRoute(pathname: string): boolean {
  if (pathname.startsWith("/bakery/")) {
    return true;
  }
  if (pathname === "/retail" || !pathname.startsWith("/retail/")) {
    return false;
  }
  if (
    pathname === RETAIL_DASHBOARD_HREF ||
    pathname.startsWith(`${RETAIL_DASHBOARD_HREF}/`)
  ) {
    return false;
  }
  if (pathname === RETAIL_CUSTOMER_DISPLAY_HREF) {
    return false;
  }
  return true;
}
