// Supplier order helpers — the conversions between what the owner
// types in the Suppliers tab order builder (quantities in display or
// purchase units, prices in Rs) and what the purchase-order API
// stores (base units, integer paisa per base unit — migration 017).
//
// These are the SAME conversions the Purchase Orders tab's create
// form performs, factored out pure so the two flows can never drift:
// a supplier order IS a purchase order (POST /api/inventory/
// purchase-orders), created from the supplier's own items list, and
// its on-screen totals are computed with the server's own formula
// (presentPo in lib/inventory-extras.ts: per line
// round(qty_ordered x unit_cost_paisa), summed) so the builder total,
// the saved PO total and the printed document always agree to the
// paisa.
import { baseMilliPaisaToRateRupees, rateToBasePaisa } from "./inventory-custom.ts";
import type { QtyMode } from "./unit-entry.ts";

/** Base units per display unit — the same rule as lib/inventory.ts's
 *  unitFactor, kept local like lib/ingredient-usage.ts does: this
 *  module stays pure and node-testable (lib/inventory.ts is
 *  server-coupled and cannot be imported by the test runner). */
function unitFactor(unit: string): number {
  return unit === "kg" || unit === "l" ? 1000 : 1;
}

/** The ingredient fields the supplier flow reads. IngredientRow
 *  (lib/client.ts) satisfies this shape. */
export interface SupplierOrderIngredient {
  id: string;
  name: string;
  unit: string;
  /** Exact standing rate: milli-paisa per base unit (070). */
  cost_rate_milli_paisa: number;
  purchase_unit_label: string | null;
  purchase_unit_qty: number | null;
}

/** One builder line, exactly as held by the form: quantity and price
 *  are the owner's raw typed strings; countIn says what the pair is
 *  counted in — the purchase unit ("pack"), the display unit
 *  ("entry") or the base unit itself ("base") — the unit-choice
 *  rule (owner, Oct 22, 2026): a stock quantity may be typed in the
 *  human unit OR the base unit; the conversion is the system's job. */
export interface SupplierOrderLineDraft {
  ingredientId: string;
  qty: string;
  costRs: string;
  countIn: QtyMode;
}

/** A line in the API's storage shape (POST /api/inventory/
 *  purchase-orders): base units + paisa per base unit. */
export interface SupplierOrderLineParsed {
  ingredientId: string;
  qtyBase: number;
  unitCostPaisa: number;
}

/** How many base units one counted unit of this line holds: the
 *  purchase pack when counting in packs (and a pack exists), 1 when
 *  counting in the base unit itself, else the display unit's factor
 *  (kg / l = 1000, g / ml / pcs = 1). */
export function countedBaseUnits(
  ing: SupplierOrderIngredient,
  countIn: QtyMode,
): number {
  if (countIn === "base") return 1;
  const packQty = countIn === "pack" ? Number(ing.purchase_unit_qty ?? 0) : 0;
  return packQty > 0 ? packQty : unitFactor(ing.unit);
}

/** A rate as a plain input string: integers stay whole, decimals
 *  keep up to 6 places with trailing zeros trimmed — the same
 *  trimming baseMilliRateLabel uses, without the "Rs" prefix. */
export function rateInputString(rupees: number): string {
  if (!Number.isFinite(rupees) || rupees <= 0) return "";
  if (Number.isInteger(rupees)) return String(rupees);
  return rupees
    .toFixed(6)
    .replace(/0+$/, "")
    .replace(/\.$/, "");
}

/** The standing-rate prefill for a builder line: the ingredient's
 *  exact rate expressed per counted unit (per pack when counting in
 *  packs, else per display unit). "" when the ingredient has no rate
 *  yet — the owner types the agreed price. */
export function standingRatePrefill(
  ing: SupplierOrderIngredient,
  countIn: QtyMode,
): string {
  const rs = baseMilliPaisaToRateRupees(
    ing.cost_rate_milli_paisa,
    countedBaseUnits(ing, countIn),
  );
  return rateInputString(rs);
}

/** Builder line → stored line, with the Purchase Orders tab's exact
 *  rounding: quantity lands on whole milli-base-units
 *  (round(q x base x 1000) / 1000); the price becomes integer paisa
 *  per base unit via rateToBasePaisa (round(rs x 100 / base)).
 *  Returns null when the typed pair is not a valid order line
 *  (quantity must be above 0; the price must be TYPED — an untouched
 *  empty price box is not a Rs 0 line, though an explicit 0 is a
 *  valid free line, exactly as the PO API accepts unitCostPaisa 0)
 *  — the caller words the error, like the PO form does. */
export function parseSupplierOrderLine(
  ing: SupplierOrderIngredient,
  draft: SupplierOrderLineDraft,
): SupplierOrderLineParsed | null {
  if (draft.qty.trim() === "" || draft.costRs.trim() === "") return null;
  const q = Number(draft.qty);
  const rs = Number(draft.costRs);
  if (!Number.isFinite(q) || q <= 0) return null;
  if (!Number.isFinite(rs) || rs < 0) return null;
  const base = countedBaseUnits(ing, draft.countIn);
  return {
    ingredientId: ing.id,
    qtyBase: Math.round(q * base * 1000) / 1000,
    unitCostPaisa: rateToBasePaisa(rs, base),
  };
}

/** One line's money, the server's way (presentPo): round the STORED
 *  pair — never the typed strings — so a preview can only ever show
 *  what the saved order will show. */
export function supplierOrderLineAmountPaisa(line: SupplierOrderLineParsed): number {
  return Math.round(line.qtyBase * line.unitCostPaisa);
}

/** The order's grand total: the sum of the per-line rounded amounts,
 *  identical to presentPo's total_ordered_paisa. */
export function supplierOrderTotalPaisa(lines: SupplierOrderLineParsed[]): number {
  return lines.reduce((a, l) => a + supplierOrderLineAmountPaisa(l), 0);
}

/** A saved PO line back in counted terms, for the printed document:
 *  how many packs (or display units) the stored base quantity is,
 *  and the price per counted unit in paisa. Counting in packs only
 *  when the stored quantity divides the pack exactly — a document
 *  handed to a supplier must never show a fractional pack that was
 *  not ordered; anything else reads in display units. */
export function countedDisplay(
  ing: SupplierOrderIngredient,
  qtyBase: number,
  unitCostPaisa: number,
): { qty: number; countedInPack: boolean; pricePaisaPerCounted: number } {
  const packQty = Number(ing.purchase_unit_qty ?? 0);
  if (packQty > 0) {
    const packs = qtyBase / packQty;
    if (Math.abs(packs - Math.round(packs)) < 1e-9) {
      return {
        qty: Math.round(packs),
        countedInPack: true,
        pricePaisaPerCounted: Math.round(unitCostPaisa * packQty),
      };
    }
  }
  const f = unitFactor(ing.unit);
  return {
    qty: Math.round((qtyBase / f) * 1000) / 1000,
    countedInPack: false,
    pricePaisaPerCounted: Math.round(unitCostPaisa * f),
  };
}
