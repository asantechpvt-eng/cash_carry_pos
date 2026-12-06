// Generic section grouping for rows that carry no section tag of
// their own (owner order, Oct 21, 2026 — "sb e data jo b jis
// section ka us m e ana chahye, mix kahi b ni"): the Stock tab's
// levels, the usage / in-out cards and the saved-recipes list all
// fold their rows under the section each row BELONGS to, the
// section coming from a caller-supplied lookup (usually the
// ingredient's own section tag). PURE presentation logic, the
// sibling of lib/ingredient-sections.ts (which serves the
// Ingredients tab's stricter full-list semantics) — no fetching,
// no writing, figures untouched: grouping never adds or drops a
// row, so any total over the groups equals the total over the
// input.
//
// Rules (pinned by section-grouping.test.ts):
//   * Groups come out in the sections' own order (sort_order, then
//     name — the server's ORDER BY, re-applied here so the helper
//     is total over any input order).
//   * A row belongs to its section only when the lookup names one
//     of the given sections; null — or a section the list does not
//     contain — lands in the trailing "No section" group, so
//     nothing can hide inside a dead tag.
//   * Rows keep their input order inside a group (callers pre-sort:
//     the usage card's value-descending order survives grouping).
//   * By default only groups holding at least one row appear (a
//     report lists what moved, not the whole kitchen). With
//     `includeEmptySections` every section keeps a group even when
//     empty — the Stock tab's structural view, matching the
//     Ingredients boxes.
//   * The "No section" group appears ONLY when at least one row
//     lands there — there is no gap to flag otherwise.

import type { SectionLite } from "./ingredient-sections.ts";

export interface SectionRowGroup<Row> {
  /** React key / identity: the section id, or "no-section". */
  key: string;
  /** The section id, or null for the trailing unassigned group. */
  sectionId: string | null;
  /** Group title: the section's name, or "No section". */
  name: string;
  /** Rows in this group, input order preserved. */
  rows: Row[];
}

export function groupRowsBySection<Row>(
  rows: readonly Row[],
  sections: readonly SectionLite[],
  sectionIdOf: (row: Row) => string | null,
  opts?: { includeEmptySections?: boolean },
): SectionRowGroup<Row>[] {
  const ordered = [...sections].sort(
    (a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name),
  );
  const known = new Set(ordered.map((s) => s.id));

  const groups: SectionRowGroup<Row>[] = ordered.map((s) => ({
    key: s.id,
    sectionId: s.id,
    name: s.name,
    rows: [],
  }));
  const bySection = new Map(groups.map((g) => [g.sectionId, g]));
  const noSection: SectionRowGroup<Row> = {
    key: "no-section",
    sectionId: null,
    name: "No section",
    rows: [],
  };

  for (const row of rows) {
    const id = sectionIdOf(row);
    const g = (id !== null && known.has(id) ? bySection.get(id) : undefined) ?? noSection;
    g.rows.push(row);
  }

  const kept = opts?.includeEmptySections
    ? groups
    : groups.filter((g) => g.rows.length > 0);
  if (noSection.rows.length > 0) kept.push(noSection);
  return kept;
}
