// Pure presentation helpers for the Orders → History list (M6):
// the at-a-glance items summary and the "Handled by" label. Kept
// dependency-free so the history route, its CSV export and the
// client table all render the SAME words from the same inputs.

export interface HistoryLinePreview {
  /** Display name — the variant is already composed into it. */
  name: string;
  qty: number;
}

/** How many lines the History summary shows before "+N more". */
export const HISTORY_ITEMS_PREVIEW = 3;

/** The detail view's line label: "Zinger Burger (Large)" — the
 *  variant rides in parentheses exactly as OrderDetailView prints
 *  it, so the list and the detail never disagree about a name. */
export function composeLineName(
  name: string,
  variantName: string | null | undefined,
): string {
  return variantName ? `${name} (${variantName})` : name;
}

/** "Chicken Karahi ×1, Naan ×4, Mint Margarita ×2 +2 more".
 *  Names are carried WHOLE — never cut mid-word; when the order
 *  has more lines than the preview holds, the tail is a count,
 *  not an ellipsis. An order with no (non-voided) lines yields
 *  the empty string — the caller renders its own placeholder. */
export function formatItemsSummary(
  lines: HistoryLinePreview[],
  totalLineCount: number,
): string {
  const preview = lines.slice(0, HISTORY_ITEMS_PREVIEW);
  if (preview.length === 0) return "";
  const shown = preview.map((l) => `${l.name} ×${l.qty}`).join(", ");
  const hidden = Math.max(0, totalLineCount - preview.length);
  return hidden > 0 ? `${shown} +${hidden} more` : shown;
}

/** The History "Handled by" label: the display name of the user
 *  who CREATED (rang) the order — the person who made the bill.
 *  For a waiter order later paid by a cashier this stays the
 *  waiter: creation attribution is never overwritten (the detail
 *  view shows the same person as "Created by"). Orders whose
 *  creator cannot be resolved — online orders, a since-removed
 *  user — show a truthful dash, never an invented name. */
export function handledByLabel(createdByName: string | null | undefined): string {
  const name = (createdByName ?? "").trim();
  return name.length > 0 ? name : "—";
}
