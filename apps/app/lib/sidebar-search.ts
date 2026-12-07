// Sidebar Find (owner order, 10 Nov 2026 ~04:19: "sidebar mn find
// ki b field ho") — the search box at the top of the sidebar
// filters the sidebar's own items by name as the user types
// ("kark" shows Karkhana, "stock" shows Stock) and Enter jumps
// to the first match. Pure functions, tested here; AppShell
// wires them to the input. The filter runs on whatever items
// are visible for the signed-in tenant, so it behaves
// identically for retail, bakery, department-store, restaurant
// and Desi tenants — no per-type difference, no gating.
//
// Inner tabs (owner order, 7 Dec 2026: "is m andr wali tabs b
// ayn search m") ride the same filter: AppShell appends the
// inner entries (lib/sidebar-inner-entries.ts) to the list ONLY
// while a query is typed, so the sidebar itself never changes.
// An inner entry carries `keywords` (codes, synonyms) alongside
// its label, so "c-11" finds Sales by Salesperson and "khata"
// finds the ledgers; top-level items carry no keywords and match
// label-only exactly as before.
export type SidebarSearchItem = {
  href: string;
  label: string;
  /** Extra search words — inner entries only; matched like labels. */
  keywords?: string;
};

/** Trim + lowercase a query — matching is case-insensitive and ignores surrounding spaces. */
export function normalizeSidebarQuery(query: string): string {
  return query.trim().toLowerCase();
}

/**
 * Filter nav items by label (case-insensitive substring) — or
 * by keywords, where an inner entry carries them. An empty query
 * returns every item in its original order (NAV order preserved
 * — no reordering, no surprises). Matching is label-only for
 * top-level items, exactly as before: the label is what the user
 * sees, so the list never shows an item whose name does not
 * match. Keywords only extend inner entries, whose labels alone
 * would miss their codes and synonyms ("c-11", "khata").
 */
export function filterSidebarItems<T extends SidebarSearchItem>(
  items: readonly T[],
  query: string,
): T[] {
  const q = normalizeSidebarQuery(query);
  if (q === "") return [...items];
  return items.filter(
    (item) =>
      item.label.toLowerCase().includes(q) ||
      (item.keywords ?? "").toLowerCase().includes(q),
  );
}

/** First match in NAV order, or null when nothing matches. Enter navigates here. */
export function firstSidebarMatch<T extends SidebarSearchItem>(
  items: readonly T[],
  query: string,
): T | null {
  return filterSidebarItems(items, query)[0] ?? null;
}
