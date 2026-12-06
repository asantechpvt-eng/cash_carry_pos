/* Section scope for stock counts (Train 43 / G12).
 *
 * A count is either scoped to one kitchen section (section_id set) or
 * an all-sections count (section_id null — the pre-080 behaviour).
 * The one-open-count rule protects a single invariant: NO ingredient
 * is ever inside two open counts (two counts posting variance against
 * the same shelf figure is the double-correction failure the rule
 * exists to prevent). Because an ingredient belongs to at most one
 * section, two counts scoped to DIFFERENT sections hold disjoint
 * ingredient sets and may be open at once (the Sunday-night case:
 * Tandoor and BBQ counting the same evening). An all-sections count
 * overlaps every possible line, so it conflicts with ANY open count,
 * and any open count conflicts with a new all-sections count.
 *
 * This pure predicate is the cross-scope half of the rule; the
 * same-scope half is the unique index in migration 080. The server
 * (lib/inventory.ts findOpenCountConflict) feeds it the branch's open
 * counts and refuses the open when it fires. */

export interface OpenCountScope {
  id: string;
  section_id: string | null;
}

/** The open count that blocks opening a new count of the given scope
 *  on the same branch, or null when the open may proceed. */
export function findScopeConflict(
  openCounts: readonly OpenCountScope[],
  newSectionId: string | null,
): OpenCountScope | null {
  for (const open of openCounts) {
    if (newSectionId === null) return open; // all-sections overlaps everything
    if (open.section_id === null) return open; // an open all-sections count covers this section
    if (open.section_id === newSectionId) return open; // same section already counting
  }
  return null;
}

/** Plain-English reason for a conflict, shared by every open path so
 *  the Inventory, Warehouse and My Section surfaces phrase the same
 *  refusal the same way. */
export function scopeConflictMessage(
  conflict: OpenCountScope,
  newSectionId: string | null,
  sectionNameOf: (sectionId: string) => string | null,
): string {
  if (newSectionId === null) {
    return conflict.section_id === null
      ? "An all-sections stock count is already open for this branch"
      : "A section stock count is already open for this branch — close it before opening an all-sections count";
  }
  if (conflict.section_id === null) {
    return "An all-sections stock count is already open for this branch — close it before opening a section count";
  }
  const name = sectionNameOf(conflict.section_id);
  return name
    ? `A stock count for ${name} is already open for this branch`
    : "A stock count for this section is already open for this branch";
}
