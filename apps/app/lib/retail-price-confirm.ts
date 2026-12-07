// Price-change confirmation helpers (owner Dec 7, 2026) — a cost
// or marked price in Stock never changes silently: the user first
// sees old → new, the difference per unit, and what the change
// does to the stock on hand, and only then confirms.
//
// Pure functions on purpose: the BatchEditPopup cost confirm and
// the MarkdownApp marked-price confirm both read from here, and
// the pins live in retail-price-confirm.test.ts.

/** Cost change on a batch: per-unit delta and the revalue of the
 *  whole pile on hand at the new cost. */
export function costChangeSummary(
  oldCostPaisa: number,
  newCostPaisa: number,
  qtyOnHand: number,
): {
  deltaPaisa: number;
  valueDeltaPaisa: number;
  direction: "up" | "down" | "same";
} {
  const deltaPaisa = newCostPaisa - oldCostPaisa;
  return {
    deltaPaisa,
    valueDeltaPaisa: deltaPaisa * qtyOnHand,
    direction: deltaPaisa > 0 ? "up" : deltaPaisa < 0 ? "down" : "same",
  };
}

/** Marked price after a markdown percent — the same rounding the
 *  counter uses (round to the paisa). */
export function markedPricePaisa(retailPricePaisa: number, percent: number | null): number {
  return Math.round((retailPricePaisa * (100 - (percent ?? 0))) / 100);
}

/** Markdown change on a batch: marked price before and after. */
export function markdownChangeSummary(
  retailPricePaisa: number,
  oldPercent: number | null,
  newPercent: number | null,
): {
  oldMarkedPaisa: number;
  newMarkedPaisa: number;
  deltaPaisa: number;
  direction: "up" | "down" | "same";
} {
  const oldMarkedPaisa = markedPricePaisa(retailPricePaisa, oldPercent);
  const newMarkedPaisa = markedPricePaisa(retailPricePaisa, newPercent);
  const deltaPaisa = newMarkedPaisa - oldMarkedPaisa;
  return {
    oldMarkedPaisa,
    newMarkedPaisa,
    deltaPaisa,
    direction: deltaPaisa > 0 ? "up" : deltaPaisa < 0 ? "down" : "same",
  };
}
