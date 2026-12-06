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
// BACK ARROW (owner rule, 9 Nov 2026 ~20:23, from his own live
// counter screen): Xona's back arrow was a HARD LINK to the
// retail Dashboard — that behaviour is explicitly REJECTED. On
// every retail-family page except the Dashboard, the back arrow
// (←) reopens the sidebar IN PLACE: same page, no navigation, no
// route change. The sidebar returns to its normal visible state
// (as on the Dashboard); the page content stays where it is.
// The tooltip/label is "Open sidebar". The Dashboard itself is
// unchanged (sidebar already visible there; no back arrow there).
// AppShell owns the per-page override: it shows the sidebar when
// it hears RETAIL_TOGGLE_SIDEBAR_EVENT, and resets the override on
// every navigation — so a retail-family page still hides its
// sidebar on entry, exactly as before.
//
// TOGGLE (owner report Nov 22 — the arrow opened the sidebar once
// and then it would NOT close): the back arrow is a TOGGLE, not a
// one-way open. On a sidebar-less retail-family page it opens the
// sidebar on the first click and closes it back to hidden on the
// next (open → close → open → close, repeatedly). AppShell flips
// its override only on those pages; everywhere else the event is
// a no-op, so a back arrow on a page whose sidebar is already
// normally visible never hides it.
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
 * Fire RETAIL_TOGGLE_SIDEBAR_EVENT. Called by the retail back
 * arrow (PageHeader, CounterApp). Performs no navigation and
 * touches no route state — the AppShell override does the work.
 * Safe to call outside a browser (no-op without window).
 */
export function toggleRetailSidebar(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new window.CustomEvent(RETAIL_TOGGLE_SIDEBAR_EVENT));
}

/**
 * Does a PageHeader `back` link open the sidebar in place
 * instead of navigating? True for every back target under
 * /retail/* and /bakery/* — top-level tabs (Dashboard) and
 * nested parents (Prices, Products, Stock, Expenses, Karkhana)
 * alike: the owner rule covers every retail-family back arrow.
 * False for everything else, so restaurant/Desi headers and
 * the Dashboard's own back link to "/" keep navigating exactly
 * as before.
 */
export function backOpensSidebar(href: string): boolean {
  return href.startsWith("/retail/") || href.startsWith("/bakery/");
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
