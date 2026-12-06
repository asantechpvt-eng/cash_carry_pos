/**
 * Ingredient merge (Train 42, gap G9) — the pure half: the combine
 * arithmetic applied when two catalogue lines for the SAME parent
 * (one recipe / demand / purchase order / production recipe) name
 * the two ingredients being merged. After a merge the parent can
 * hold only ONE line for the keeper (every line table is UNIQUE on
 * parent + ingredient), so a loser line whose parent already has a
 * keeper line folds into it. These functions decide exactly how —
 * they run server-side inside the merge transaction and are unit
 * tested here, dependency-free like lib/ingredient-picker.ts.
 *
 * The rules, and why:
 *  - Quantities ADD. A dish that used 100 g of "Soya Sauce" and
 *    50 g of "Soya Souce" uses 150 g of the keeper now — anything
 *    else would silently change what the dish costs and consumes.
 *  - A demand line's received qty adds the same way, NULL-aware:
 *    NULL means "nothing received yet", so NULL + NULL stays NULL
 *    and NULL + 5 is 5 — never 0, which would claim a receive
 *    happened when none did.
 *  - A demand line's approved (final) qty (078) mirrors the same
 *    NULL-aware add over each line's EFFECTIVE final
 *    (COALESCE(qty_approved, qty_requested)): a demand adjusted
 *    before the merge must stay adjusted at the summed figure.
 *  - A PO line's unit cost becomes the quantity-weighted average
 *    of the two lines, so the order's total value survives the
 *    combine to the paisa (modulo one rounding of the average
 *    itself). Costs are bigint paisa — the math is BigInt-exact.
 *  - Urgency keeps the MORE urgent of the two (a "finished" flag
 *    must never be diluted by a merge).
 */

export const qty3 = (n: number): number => Math.round(n * 1000) / 1000;

/** Two quantities for the same parent + keeper, added (≤3dp). */
export function combineQty(a: number, b: number): number {
  return qty3(a + b);
}

/** NULL-aware add for a demand line's received quantity. */
export function combineReceivedQty(
  keeper: number | null,
  loser: number | null,
): number | null {
  if (keeper === null && loser === null) return null;
  return qty3((keeper ?? 0) + (loser ?? 0));
}

/** The combined qty_approved for two demand lines: NULL when
 *  neither line was ever adjusted (the final is then the combined
 *  qty_requested, by the 078 COALESCE rule); otherwise the sum of
 *  the two lines' effective finals. */
export function combineApprovedQty(
  keeper: { qty_requested: number; qty_approved: number | null },
  loser: { qty_requested: number; qty_approved: number | null },
): number | null {
  if (keeper.qty_approved === null && loser.qty_approved === null) return null;
  return qty3(
    (keeper.qty_approved ?? keeper.qty_requested) +
      (loser.qty_approved ?? loser.qty_requested),
  );
}

const URGENCY_RANK: Record<string, number> = {
  normal: 0,
  running_low: 1,
  finished: 2,
};

/** The more urgent of two demand-line urgencies. */
export function combineUrgency(a: string, b: string): string {
  return (URGENCY_RANK[a] ?? 0) >= (URGENCY_RANK[b] ?? 0) ? a : b;
}

/** Quantity-weighted average unit cost (bigint paisa) for two PO
 *  lines of qty (≤3dp) at unit costs — the combined line's cost,
 *  rounded half-up to the nearest paisa. Total value is preserved:
 *  qtyK·costK + qtyL·costL ≈ (qtyK+qtyL)·avg within one paisa of
 *  rounding on the average. */
export function combinePoUnitCost(
  qtyKeeper: number,
  costKeeper: bigint,
  qtyLoser: number,
  costLoser: bigint,
): bigint {
  const qk = BigInt(Math.round(qtyKeeper * 1000));
  const ql = BigInt(Math.round(qtyLoser * 1000));
  const total = qk * costKeeper + ql * costLoser;
  const denom = qk + ql;
  if (denom <= BigInt(0)) return costKeeper;
  // Half-up rounding on the (always non-negative) quotient.
  return (BigInt(2) * total + denom) / (BigInt(2) * denom);
}

/** What a merge will move — the preview the owner confirms, and
 *  (with the same shape) the summary the merge returns. Counts are
 *  ROW counts; *_combined counts the loser rows whose parent
 *  already had a keeper line (they fold in, quantities added). */
export interface MergePreview {
  loser: { id: string; name: string; unit: string; base_unit: string };
  keeper: { id: string; name: string; unit: string; base_unit: string };
  recipe_lines: number;
  recipes_affected: number;
  recipe_lines_combined: number;
  demand_lines: number;
  open_demands: number;
  demand_lines_combined: number;
  po_lines: number;
  po_lines_combined: number;
  production_recipe_lines: number;
  production_lines_combined: number;
  production_outputs: number;
  stock_to_move: { branch_id: string; branch_name: string; qty: number }[];
}
