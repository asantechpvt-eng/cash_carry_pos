// Ingredient usage view helpers — the Inventory page's "Ingredient
// usage" card renders what GET /api/inventory/cogs already computes
// (cogsReport's by_ingredient breakdown). These helpers only shape
// that existing truth for display: which rows show, in what order,
// and the totals row. No computation of usage happens here — the
// figures are the report's, untouched.
//
// Tie-out invariant: cogsReport's stock_cogs_paisa is the SUM over
// the same movements that by_ingredient groups per ingredient, so
// Σ(by_ingredient.value_paisa) === stock_cogs_paisa, and the Food
// cost card's "Ingredients used cost" is cogs_paisa =
// stock_cogs_paisa + other_cogs_paisa (the non-stock "Other" recipe
// lines of 055). usageTotals therefore sums ALL rows (not just the
// displayed ones) plus other_cogs_paisa, so the card's total value
// always equals the Food cost card's figure for the same period.

/** One row of cogsReport's by_ingredient (structural mirror of the
 *  client type in lib/client.ts — qty_used is in BASE units). */
export interface IngredientUsageRow {
  ingredient_id: string;
  ingredient_name: string;
  unit: string;
  qty_used: number;
  value_paisa: number;
}

function factorOf(unit: string): number {
  return unit === "kg" || unit === "l" ? 1000 : 1;
}
function baseOf(unit: string): string {
  if (unit === "kg" || unit === "g") return "g";
  if (unit === "l" || unit === "ml") return "ml";
  return "pcs";
}

/** Format a base-unit quantity in the ingredient's own unit — the
 *  exact rule the Inventory Stock/Movements surfaces use (their
 *  fmtQty): 1500 with unit kg → "1.5 kg"; 250 with unit g → "250 g";
 *  trailing zeros trimmed. Kept here as the tested pure home of the
 *  rule for this card. */
export function formatUsageQty(qty: number, unit: string): string {
  const f = factorOf(unit);
  const v = f === 1 ? qty : qty / f;
  const s = Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000);
  return `${s} ${f === 1 ? baseOf(unit) : unit}`;
}

/** Rows the card displays: only ingredients actually used in the
 *  period (qty_used > 0 — a fully refunded or untouched ingredient
 *  is not usage), sorted by value descending. The sort is stable:
 *  equal-value rows keep the report's own order. Input is not
 *  mutated. */
export function usageDisplayRows(rows: IngredientUsageRow[]): IngredientUsageRow[] {
  return rows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => row.qty_used > 0)
    .sort((a, b) => b.row.value_paisa - a.row.value_paisa || a.index - b.index)
    .map(({ row }) => row);
}

/** The totals row: how many ingredient lines the card shows, and the
 *  total used value. The value sums EVERY by_ingredient row plus the
 *  non-stock "Other" recipe cost, so it ties exactly to the Food
 *  cost card's "Ingredients used cost" (cogs_paisa) for the period —
 *  even on the rare day a hidden row nets to zero or below. */
export function usageTotals(
  rows: IngredientUsageRow[],
  otherCogsPaisa: number,
): { ingredientLines: number; totalValuePaisa: number } {
  const stockTotal = rows.reduce((sum, r) => sum + r.value_paisa, 0);
  return {
    ingredientLines: usageDisplayRows(rows).length,
    totalValuePaisa: stockTotal + otherCogsPaisa,
  };
}
