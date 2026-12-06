// Sidebar Find (owner order, 10 Nov 2026 ~04:19: "sidebar mn find
// ki b field ho") — the search box at the top of the sidebar
// filters the sidebar's own items by name as the user types
// ("kark" shows Karkhana, "stock" shows Stock) and Enter jumps
// to the first match. Pure functions, tested here; AppShell
// wires them to the input. The filter runs on whatever items
// are visible for the signed-in tenant, so it behaves
// identically for retail, bakery, department-store, restaurant
// and Desi tenants — no per-type difference, no gating.
export type SidebarSearchItem = { href: string; label: string };

/** Trim + lowercase a query — matching is case-insensitive and ignores surrounding spaces. */
export function normalizeSidebarQuery(query: string): string {
  return query.trim().toLowerCase();
}

/**
 * Filter nav items by label (case-insensitive substring). An
 * empty query returns every item in its original order (NAV
 * order preserved — no reordering, no surprises). Matching is
 * label-only on purpose: the label is what the user sees, so
 * the list never shows an item whose name does not match.
 */
export function filterSidebarItems<T extends SidebarSearchItem>(
  items: readonly T[],
  query: string,
): T[] {
  const q = normalizeSidebarQuery(query);
  if (q === "") return [...items];
  return items.filter((item) => item.label.toLowerCase().includes(q));
}

/** First match in NAV order, or null when nothing matches. Enter navigates here. */
export function firstSidebarMatch<T extends SidebarSearchItem>(
  items: readonly T[],
  query: string,
): T | null {
  return filterSidebarItems(items, query)[0] ?? null;
}
