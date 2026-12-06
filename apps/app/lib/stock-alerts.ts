// Section-scoped low-stock alerts (Train 40, G5) — pure grouping.
//
// The low-stock sweep (lib/notification-sweeps.ts) fans the tenant-wide
// low_stock / stock_out summary to owner + supervisor + purchaser.
// Section staff act on their own section's stock, so each section with
// low/out ingredients ALSO gets its own summary, addressed only to the
// users assigned to that section. This module is the pure part: given
// the sweep's low-stock rows and an ingredient → section map, group the
// rows per section, split out-of-stock vs running-low exactly as the
// tenant-wide summary splits them (stock_qty <= 0 is "out").
//
// Ingredients with no section appear in NO group — they are covered by
// the tenant-wide summary (owner/supervisor/purchaser) only.
// Recipient selection and dedupe live in the sweep: recipients already
// holding owner/supervisor/purchaser are excluded there (they receive
// the tenant-wide summary), and the dedupe subject carries the trading
// day + section id, so no ingredient re-alerts anyone inside the
// sweep's existing once-per-day window.

export interface LowStockRowLike {
  ingredient_id: string;
  name: string;
  /** Ledger quantity; numeric strings from pg are accepted. */
  stock_qty: number | string;
}

export interface IngredientSection {
  sectionId: string;
  sectionName: string;
}

export interface SectionStockGroup extends IngredientSection {
  /** Fully out of stock (stock_qty <= 0), first-seen order. */
  out: LowStockRowLike[];
  /** At/below reorder but not out (stock_qty > 0), first-seen order. */
  low: LowStockRowLike[];
}

/** Group low-stock rows by their ingredient's section. Rows whose
 *  ingredient has no section (or an inactive one — the caller's map
 *  only carries active sections) are skipped. Group order follows the
 *  first row seen for each section. */
export function groupSectionStockAlerts(
  rows: readonly LowStockRowLike[],
  sectionOf: ReadonlyMap<string, IngredientSection>,
): SectionStockGroup[] {
  const groups = new Map<string, SectionStockGroup>();
  for (const row of rows) {
    const section = sectionOf.get(row.ingredient_id);
    if (!section) continue;
    let group = groups.get(section.sectionId);
    if (!group) {
      group = { ...section, out: [], low: [] };
      groups.set(section.sectionId, group);
    }
    if (Number(row.stock_qty) <= 0) group.out.push(row);
    else group.low.push(row);
  }
  return [...groups.values()];
}

/** The dedupe subject for a section alert: same once-per-trading-day
 *  window as the tenant-wide summary (`day`), scoped per section so
 *  one section's alert never suppresses another's. */
export function sectionAlertDedupeSubject(day: string, sectionId: string): string {
  return `${day}:section:${sectionId}`;
}
