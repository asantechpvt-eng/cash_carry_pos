// Search filter for the Current Stock board (owner order, Oct 22,
// 2026 — the board had no search, so finding one ingredient among
// 100+ meant scrolling every section box). PURE presentation
// logic, the sibling of lib/section-grouping.ts: the board hands
// in the groups it already renders (plus, for section-less
// tenants, the flat row list) and gets back what stays visible.
// No fetching, no writing, figures untouched — filtering never
// changes a row, so every total over the visible groups is the
// total over those rows, and clearing the query returns the
// board to exactly the groups it was given.
//
// Rules (pinned by stock-search.test.ts):
//   * The query is trimmed and case-folded; blank = not searching
//     (the input groups come back with identity preserved).
//   * A row matches when its NAME contains the query.
//   * A group whose SECTION NAME contains the query keeps ALL of
//     its rows — searching a section's name shows that section.
//     Such a group is kept even when it holds no rows yet (the
//     board shows empty sections too; its name did match).
//   * Any other group keeps only its name-matching rows, and a
//     group left with no rows and no name match disappears.
//   * totalMatches counts the rows left visible — the board's
//     "N matching" note (its summary strip keeps the FULL stock
//     figures; this count never replaces them).

import type { SectionRowGroup } from "./section-grouping.ts";

/** Trim + case-fold a typed query. "" means "not searching". */
export function normalizeStockQuery(raw: string): string {
  return raw.trim().toLowerCase();
}

/** Does one row's name match an already-normalized query? */
export function stockNameMatches(name: string, normalizedQuery: string): boolean {
  return normalizedQuery !== "" && name.toLowerCase().includes(normalizedQuery);
}

export interface StockGroupFilter<Row> {
  /** The groups to render (identity-preserved when not searching). */
  groups: SectionRowGroup<Row>[];
  /** Rows left visible across the kept groups. */
  totalMatches: number;
  /** True when a non-blank query is doing the filtering. */
  searching: boolean;
}

export function filterStockGroups<Row extends { name: string }>(
  groups: readonly SectionRowGroup<Row>[],
  rawQuery: string,
): StockGroupFilter<Row> {
  const q = normalizeStockQuery(rawQuery);
  if (q === "") {
    return {
      groups: groups as SectionRowGroup<Row>[],
      totalMatches: groups.reduce((n, g) => n + g.rows.length, 0),
      searching: false,
    };
  }
  const kept: SectionRowGroup<Row>[] = [];
  let totalMatches = 0;
  for (const g of groups) {
    if (g.name.toLowerCase().includes(q)) {
      kept.push(g);
      totalMatches += g.rows.length;
      continue;
    }
    const rows = g.rows.filter((r) => stockNameMatches(r.name, q));
    if (rows.length > 0) {
      kept.push({ ...g, rows });
      totalMatches += rows.length;
    }
  }
  return { groups: kept, totalMatches, searching: true };
}

/** The flat-list twin (section-less tenants render one table):
 *  name-matching rows only, input order preserved. */
export function filterStockRows<Row extends { name: string }>(
  rows: readonly Row[],
  rawQuery: string,
): Row[] {
  const q = normalizeStockQuery(rawQuery);
  if (q === "") return rows as Row[];
  return rows.filter((r) => stockNameMatches(r.name, q));
}
