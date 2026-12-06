// Section boxes for the Inventory → Ingredients list (owner order,
// Oct 21, 2026): the flat ingredient list regrouped into ONE BOX PER
// SECTION so the owner sees his kitchen's structure at a glance —
// which ingredients live in Pakistani, which in BBQ, and which still
// have no home. PURE presentation logic: the tab already loads every
// ingredient (with its section tag) and the branch's stock levels;
// this module only decides the grouping. No fetching, no writing.
//
// Grouping rules (pinned by ingredient-sections.test.ts):
//   * One group per section the API returned, in the sections' own
//     sort order (sort_order, then name — the server's ORDER BY,
//     re-applied here so the helper is total over any input order).
//   * A row belongs to its section only when section_id names one of
//     those sections; a null tag — or a tag pointing at a section the
//     list does not contain (e.g. deactivated) — lands in the final
//     "No section" group, so nothing can hide inside a dead tag.
//   * Section groups are ALWAYS present, even when empty: an owner
//     scanning the page must see Staff Food / Front exist even while
//     nothing is assigned to them yet.
//   * The "No section" group exists ONLY when at least one ingredient
//     (counted over the full list) is unassigned — when nothing lacks
//     a home there is no gap to flag.
//   * `rows` are the caller's VISIBLE rows (the tab's inactive filter
//     already applied), input order preserved. `totalCount` counts
//     the FULL list, so the UI can tell "section is empty" apart from
//     "everything here is inactive and currently hidden".
//   * `valuePaisa` sums the caller's per-row stock value over the
//     VISIBLE rows — the same figure the box displays next to them.

export interface SectionLite {
  id: string;
  name: string;
  sort_order: number;
}

export interface IngredientSectionGroup<Row> {
  /** React key / identity: the section id, or "no-section". */
  key: string;
  /** The section id, or null for the trailing unassigned group. */
  sectionId: string | null;
  /** Box title: the section's name, or "No section". */
  name: string;
  /** Visible rows in this group, input order preserved. */
  rows: Row[];
  /** Ingredients in this group across the FULL list (visible or not). */
  totalCount: number;
  /** Σ stock value (paisa) over the visible rows. */
  valuePaisa: number;
}

type RowLike = { id: string; section_id: string | null };

export function groupIngredientsBySection<Row extends RowLike>(
  visible: readonly Row[],
  all: readonly Row[],
  sections: readonly SectionLite[],
  valueOf: (row: Row) => number,
): IngredientSectionGroup<Row>[] {
  const ordered = [...sections].sort(
    (a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name),
  );
  const known = new Set(ordered.map((s) => s.id));
  const homeOf = (row: Row): string | null =>
    row.section_id !== null && known.has(row.section_id) ? row.section_id : null;

  const groups: IngredientSectionGroup<Row>[] = ordered.map((s) => ({
    key: s.id,
    sectionId: s.id,
    name: s.name,
    rows: [],
    totalCount: 0,
    valuePaisa: 0,
  }));
  const bySection = new Map(groups.map((g) => [g.sectionId, g]));
  const noSection: IngredientSectionGroup<Row> = {
    key: "no-section",
    sectionId: null,
    name: "No section",
    rows: [],
    totalCount: 0,
    valuePaisa: 0,
  };

  for (const row of all) {
    const g = bySection.get(homeOf(row)) ?? noSection;
    g.totalCount += 1;
  }
  for (const row of visible) {
    const g = bySection.get(homeOf(row)) ?? noSection;
    g.rows.push(row);
    g.valuePaisa += valueOf(row);
  }

  if (noSection.totalCount > 0) groups.push(noSection);
  return groups;
}
