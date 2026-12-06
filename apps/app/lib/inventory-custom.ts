/**
 * Customizable ingredients & recipes (054) — the pure validation/cost
 * seam for the tenant-defined fields: ingredient category + purchase
 * unit, repeatable custom detail rows, recipe custom details and
 * "Other" recipe lines.
 *
 * This module is deliberately dependency-free (no DB, no "@/lib/api")
 * so the plain node test runner can import it directly, exactly like
 * lib/stock-status.ts. lib/inventory.ts uses partitionRecipeLines for
 * the sale-time deduction; the API routes use the parsers; the cost
 * helpers feed the recipe editor's live total. The stock ledger never
 * sees any of this data.
 */

/** Unit labels offered for purchase units and "Other" recipe lines.
 *  A preset is a convenience only — any typed label is accepted. */
export const CUSTOM_UNIT_PRESETS = [
  "kg", "g", "L", "ml", "pcs", "dozen", "packet", "tin", "bottle", "box",
] as const;

/** One repeatable custom detail row ({ label, value }), stored as JSON
 *  on the ingredient / recipe row (054). */
export interface CustomDetail {
  label: string;
  value: string;
}

export const MAX_CUSTOM_DETAILS = 10;

/** Validate an untrusted custom-details payload. Returns the cleaned
 *  rows, or null when the shape is wrong. Empty/omitted = []. */
export function parseCustomDetails(value: unknown): CustomDetail[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_CUSTOM_DETAILS) return null;
  const out: CustomDetail[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") return null;
    const r = raw as Record<string, unknown>;
    if (typeof r.label !== "string" || typeof r.value !== "string") return null;
    const label = r.label.trim();
    const val = r.value.trim();
    if (label.length === 0 || label.length > 60) return null;
    if (val.length > 200) return null;
    out.push({ label, value: val });
  }
  return out;
}

/** Per-serving cost of ONE recipe line in integer paisa: qty × the
 *  per-unit cost, rounded the same way movement values are. Used for
 *  ingredient lines (cost = the ingredient's per-base-unit cost) and
 *  "Other" lines alike (cost = the typed per-unit cost, default 0). */
export function recipeLineCostPaisa(qtyPerUnit: number, costPerUnitPaisa: number): number {
  return Math.round(qtyPerUnit * costPerUnitPaisa);
}

/** Per-serving cost of ONE ingredient recipe line from its exact
 *  milli-paisa rate (070): round(qty × milli / 1000). The division
 *  lands the value back in integer paisa with ONE rounding — at
 *  exactly the place recipeLineCostPaisa rounds — so a fractional
 *  rate like 49.5 paisa/g costs a 150 g line at exactly 7,425 paisa,
 *  never the 7,500 the rounded 50 paisa/g rate used to give. */
export function recipeLineCostMilliPaisa(
  qtyPerUnit: number,
  costRateMilliPaisa: number,
): number {
  return Math.round((qtyPerUnit * costRateMilliPaisa) / 1000);
}

/** Signed value in paisa of a stock movement of `qtyDelta` base
 *  units at an exact milli-paisa rate (070): round(|qty| × milli /
 *  1000), signed by the qty. This is the finalize path's pricing
 *  rule — the pay hook aggregates an order's consumption per
 *  ingredient, then values the ONE movement per ingredient with it —
 *  and equally the stock-value and transfer/production rules.
 *  lib/inventory.ts's movementValuePaisaFromMilli IS this function;
 *  it lives in this pure module so the plain node test runner can
 *  pin it (inventory.ts pulls the "@/lib" alias the runner cannot
 *  resolve). */
export function movementValueMilliPaisa(
  qtyDelta: number,
  costRateMilliPaisa: number,
): number {
  const v = Math.round((Math.abs(qtyDelta) * costRateMilliPaisa) / 1000);
  return qtyDelta < 0 ? -v : v;
}

/** Stock-level value for one ingredient at one branch (FAIL-3,
 *  re-audit v2 Pass 2): the paisa value fetchStockLevels reports.
 *
 *  Non-produced stock is valued at the standing rate — one rounding,
 *  the movement rule: round(|qty| × milli / 1000).
 *
 *  Produced stock is valued from the ledger instead: the cumulative
 *  SUM(value_paisa) of its movements. A produced ingredient's
 *  standing milli rate is itself a rounded division (the run's total
 *  input milli spread over the output qty — e.g. 19,600,000 / 300 =
 *  65,333.33… stored as 65,333), so qty × milli re-multiplies that
 *  rounding error by the whole on-hand qty: at 1,800 g it reads
 *  117,599 where the ledger carries exactly 117,600 (6 batches ×
 *  19,600), a 1-paisa drift per 3,000 g on hand. The movement sum is
 *  exact by construction — every production_in carries the batch's
 *  whole input cost, and every consumption is already valued in the
 *  ledger — so the levels value and the movement value agree to the
 *  paisa. Zero qty carries no value: the residual a fully-consumed
 *  produced stock would otherwise show is pure rounding artifact.
 *  Movement accounting, P&L and paid-order figures are untouched —
 *  this only changes how the levels view reads the ledger. */
export function stockLevelValuePaisa(args: {
  qty: number;
  costRateMilliPaisa: number;
  /** Cumulative SUM(value_paisa) of the ingredient's movements at
   *  this branch (the ledger's own valuation of the stock on hand). */
  movementValuePaisaSum: number;
  /** True when the ingredient is the output of a production recipe. */
  isProductionOutput: boolean;
}): number {
  if (args.isProductionOutput) {
    if (args.qty === 0) return 0;
    return args.movementValuePaisaSum;
  }
  return movementValueMilliPaisa(args.qty, args.costRateMilliPaisa);
}

/** One production input line for costing: the quantity the run
 *  consumes (base units, positive) at the ingredient's exact rate. */
export interface ProductionCostingLine {
  need: number;
  milli: number;
}

/** The costing of one production run (audit fix, Oct 2026 — the
 *  §02 LOW). Production used to value its output as
 *  outputQty × round(totalInputCost / outputQty): the unit cost was
 *  rounded to INTEGER paisa first, so a 400 g → 300 g batch at
 *  Rs 49/g carried 19,600 paisa in and only 19,500 out — 100 paisa
 *  of stock value vanished per batch. The fix costs the output the
 *  way the rest of inventory costs everything since 070: from the
 *  exact milli-paisa total, with ONE rounding. The production_in
 *  movement's value is the batch's total input cost carried whole
 *  (== the sum of the production_out movements' values, so the
 *  batch conserves value EXACTLY in the ledger); the unit rate is
 *  kept in milli for the record, and the integer unit_cost_paisa
 *  columns carry its rounded shadow, exactly like every other
 *  movement's stamp. Quantities are untouched. */
export interface ProductionCosting {
  /** Exact total input cost, milli-paisa: Σ round(need × milli). */
  totalInputMilliPaisa: number;
  /** What the production_out movements carry in total, paisa:
   *  Σ of each line's movement value at its exact milli rate. */
  totalInputCostPaisa: number;
  /** Output unit cost in exact milli-paisa: the milli total
   *  spread over the output quantity, rounded once. */
  outputUnitMilliPaisa: number;
  /** round(outputUnitMilliPaisa / 1000) — the integer shadow the
   *  unit_cost_paisa columns have always carried. */
  outputUnitCostPaisa: number;
  /** The production_in movement's value_paisa: totalInputCostPaisa
   *  carried whole, NOT outputQty × the rounded unit cost. */
  outputValuePaisa: number;
}

export function productionOutputCosting(
  lines: ProductionCostingLine[],
  outputQty: number,
): ProductionCosting {
  let totalInputMilliPaisa = 0;
  let totalInputCostPaisa = 0;
  for (const l of lines) {
    totalInputMilliPaisa += Math.round(l.need * l.milli);
    totalInputCostPaisa += Math.abs(movementValueMilliPaisa(-l.need, l.milli));
  }
  const outputUnitMilliPaisa =
    outputQty > 0 ? Math.round(totalInputMilliPaisa / outputQty) : 0;
  return {
    totalInputMilliPaisa,
    totalInputCostPaisa,
    outputUnitMilliPaisa,
    outputUnitCostPaisa: Math.round(outputUnitMilliPaisa / 1000),
    outputValuePaisa: totalInputCostPaisa,
  };
}

/** Standing-rate stamp for a produced ingredient (audit re-check §B8).
 *  A production run costs the output movement exactly, but the output
 *  ingredient's standing rate stayed 0, so the stock-levels view
 *  (fetchStockLevels, which values stock at the standing rate) reported
 *  its on-hand stock at Rs 0 — 900 g of marinated chicken valued Rs 0
 *  instead of Rs 588. This UPDATE stamps the run's exact milli cost as
 *  the standing rate — only when the ingredient has never been costed
 *  (rate 0/NULL), so a manually-set or purchased rate is never
 *  overwritten. Pure seam: returns the query for the caller to run. */
export function productionOutputRateUpdate(
  outputUnitCostPaisa: number,
  outputUnitMilliPaisa: number,
  outputIngredientId: string,
  tenantId: string,
): { text: string; params: unknown[] } {
  return {
    text: `UPDATE ingredients
        SET cost_per_unit_paisa = $1,
            cost_rate_milli_paisa = $2
      WHERE id = $3 AND tenant_id = $4
        AND (cost_rate_milli_paisa IS NULL OR cost_rate_milli_paisa = 0)`,
    params: [
      outputUnitCostPaisa,
      outputUnitMilliPaisa,
      outputIngredientId,
      tenantId,
    ],
  };
}

/** Shape of a recipe line for cost purposes (both kinds). */
export interface RecipeCostLine {
  kind: "ingredient" | "other";
  qty_per_unit: number;
  /** Ingredient lines: the ingredient's cost per base unit.
   *  Other lines: the typed cost per custom unit (null = free). */
  cost_per_unit_paisa: number | null;
  /** Ingredient lines only (070): the ingredient's exact rate in
   *  milli-paisa per base unit. When present it is the cost truth
   *  and cost_per_unit_paisa above is only its rounded shadow. */
  cost_rate_milli_paisa?: number | null;
}

/** The recipe's total cost per ONE serving, in paisa. "Other" lines
 *  count in full — they are real cost (packaging, gas, a bought-in
 *  component); they just never touch the stock ledger. A line that
 *  carries an exact milli-paisa rate is costed from it; a line
 *  without one (an "Other" line, or a pre-070 payload) falls back to
 *  the integer-paisa cost, exactly as before. */
export function recipeCostPaisa(lines: RecipeCostLine[]): number {
  return lines.reduce((a, l) => {
    if (l.kind === "ingredient" && l.cost_rate_milli_paisa != null) {
      return a + recipeLineCostMilliPaisa(l.qty_per_unit, l.cost_rate_milli_paisa);
    }
    return a + recipeLineCostPaisa(l.qty_per_unit, l.cost_per_unit_paisa ?? 0);
  }, 0);
}

/** Convert a quantity entered in purchase units to BASE units via the
 *  ingredient's stored factor (base units per one purchase unit). */
export function purchaseQtyToBase(qty: number, purchaseUnitQty: number): number {
  return Math.round(qty * purchaseUnitQty * 1000) / 1000;
}

/** A recipe line as the deduction hook sees it. Only rows with
 *  kind 'ingredient' AND an ingredient id may ever deduct stock —
 *  "Other" lines are partitioned out here, in one place, so the sale
 *  path cannot reach them by accident. The partition's Other side is
 *  carried for COST ONLY (055): it feeds the per-order Other-COGS
 *  snapshot, never a stock movement. */
export interface RecipeLineRow {
  kind: string;
  ingredient_id: string | null;
  qty_per_unit: number;
  /** "Other" lines only (054): the typed cost per custom unit, in
   *  paisa; null = free. Ingredient rows leave it null. */
  custom_cost_paisa?: number | null;
}

export interface OtherRecipeLine {
  qty_per_unit: number;
  custom_cost_paisa: number | null;
}

export function partitionRecipeLines(rows: RecipeLineRow[]): {
  ingredientLines: { ingredient_id: string; qty_per_unit: number }[];
  otherLines: OtherRecipeLine[];
  hasAnyLines: boolean;
} {
  const ingredientLines: { ingredient_id: string; qty_per_unit: number }[] = [];
  const otherLines: OtherRecipeLine[] = [];
  for (const r of rows) {
    if (r.kind === "ingredient" && r.ingredient_id) {
      ingredientLines.push({ ingredient_id: r.ingredient_id, qty_per_unit: r.qty_per_unit });
    } else if (r.kind === "other") {
      otherLines.push({
        qty_per_unit: r.qty_per_unit,
        custom_cost_paisa: r.custom_cost_paisa ?? null,
      });
    }
  }
  return { ingredientLines, otherLines, hasAnyLines: rows.length > 0 };
}

/** The "Other" portion of ONE serving's cost, in integer paisa — the
 *  per-line rounding is recipeLineCostPaisa's, the same rounding the
 *  recipe's displayed cost uses, so the Other COGS snapshotted at sale
 *  time (x servings sold) always reconciles to the displayed figure. */
export function otherLinesCostPaisa(lines: OtherRecipeLine[]): number {
  return lines.reduce(
    (a, l) => a + recipeLineCostPaisa(l.qty_per_unit, l.custom_cost_paisa ?? 0),
    0,
  );
}

/* ---------------- ingredient rates (daily price changes) ----------------
 * The rate lives on the INGREDIENT — never on a recipe. Since 070 it
 * is stored EXACTLY, as milli-paisa per BASE unit (thousandths of a
 * paisa: ingredients.cost_rate_milli_paisa, BIGINT): the owner thinks
 * and types in the unit he BUYS in (Rs per kg, or Rs per purchase
 * pack — Train 9's purchase unit), and the save conversion is
 *   milli = round(Rs × 100 × 1000 / base-units-per-buys-in-unit)
 * — the ONLY rounding in the rate system, and at milli precision it
 * is exact for any rate with up to 3 decimal places per base unit:
 * Rs 495/kg → 49,500 (49.5 paisa/g, exact — the pre-070 integer-paisa
 * column rounded this to 50 and silently costed chicken at
 * Rs 500/kg), Rs 1,275/kg → 127,500, Rs 8,500 per 16,000 g tin →
 * 53,125. Everything downstream — recipe cost per serving, stock
 * value, sale-time COGS — derives from the milli rate with integer
 * math and one final rounding per line/movement (qty × milli / 1000),
 * so a rate change recalculates every recipe that uses the ingredient
 * with no other edit, and the UI displays the TRUE effective rate
 * back: 495 stays 495.
 *
 * The pre-070 column cost_per_unit_paisa remains as a compatibility
 * shadow: every write keeps it at round(milli / 1000), so a reader
 * that has not migrated yet sees at most the old ≤½-paisa rounding,
 * never a stale rate. */

/** Rs per buys-in unit → the stored exact rate: milli-paisa per
 *  base unit (070). */
export function rateToBaseMilliPaisa(
  rupeesPerBuysInUnit: number,
  baseUnitsPerBuysInUnit: number,
): number {
  return Math.round((rupeesPerBuysInUnit * 100 * 1000) / baseUnitsPerBuysInUnit);
}

/** The stored milli-paisa per base unit → the effective Rs per
 *  buys-in unit (what the list and editors display back — the TRUE
 *  rate: 49,500 milli over 1,000 g reads back as exactly Rs 495). */
export function baseMilliPaisaToRateRupees(
  costRateMilliPaisa: number,
  baseUnitsPerBuysInUnit: number,
): number {
  return (costRateMilliPaisa * baseUnitsPerBuysInUnit) / 100000;
}

/** The milli rate → its legacy integer-paisa shadow,
 *  round(milli / 1000) — the value every write keeps in
 *  cost_per_unit_paisa for unmigrated readers. */
export function milliPaisaToBasePaisa(costRateMilliPaisa: number): number {
  return Math.round(costRateMilliPaisa / 1000);
}

/** A legacy integer-paisa rate → milli-paisa (× 1000, exact) — the
 *  070 backfill rule, and the fallback when only the old column is
 *  known. */
export function basePaisaToMilliPaisa(costPerUnitPaisa: number): number {
  return costPerUnitPaisa * 1000;
}

/** Display label for an exact rate per ONE base unit: "Rs 0.495",
 *  "Rs 0.5", "Rs 60" — up to 6 decimals (a milli rate over a large
 *  pack can need 5: Rs 8,500 / 16,000 g = Rs 0.53125), trailing zeros
 *  trimmed. Display only; storage and math never go through it. */
export function baseMilliRateLabel(costRateMilliPaisa: number): string {
  const rs = costRateMilliPaisa / 100000;
  const s = Number.isInteger(rs)
    ? String(rs)
    : rs.toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
  return `Rs ${s}`;
}

/** The HUMAN unit a rate is spoken in (owner, Oct 21, 2026: "chicken
 *  1kg 490 ka h — mjy ingredients m 1kg ka kya rate h or kasy update
 *  kru"): nobody prices chicken per gram. Weight reads per kg,
 *  volume per litre, pieces per piece. `baseUnits` is how many base
 *  units one human unit holds — the same conversion factor shape
 *  rateToBaseMilliPaisa / baseMilliPaisaToRateRupees already take, so
 *  490 typed per kg lands on exactly 49,000 milli-paisa per g and
 *  0.49 typed per g lands on exactly the same. Display and entry
 *  only; storage stays milli-paisa per base unit, untouched. */
export function humanRateUnit(baseUnit: string): { label: string; baseUnits: number } {
  if (baseUnit === "g") return { label: "kg", baseUnits: 1000 };
  if (baseUnit === "ml") return { label: "L", baseUnits: 1000 };
  return { label: "pc", baseUnits: 1 };
}

/** The stored exact rate spoken in human units: Rs per kg / L / pc.
 *  57,000 milli-paisa per g (57 paisa/g) → 570 (Rs per kg). */
export function humanRateRupees(
  costRateMilliPaisa: number,
  baseUnit: string,
): number {
  return baseMilliPaisaToRateRupees(
    costRateMilliPaisa,
    humanRateUnit(baseUnit).baseUnits,
  );
}

/** Display label for a rate in human units: "Rs 570 / kg",
 *  "Rs 495.5 / kg", "Rs 2,500 / L" — up to 2 decimals, trailing
 *  zeros trimmed (the figure is derived from the exact milli rate;
 *  rounding here is display-only and never writes back). Thousands
 *  stay ungrouped so the label always matches the number the owner
 *  would type back into the rate box. */
export function humanRateLabel(
  costRateMilliPaisa: number,
  baseUnit: string,
): string {
  const { label } = humanRateUnit(baseUnit);
  const rs = humanRateRupees(costRateMilliPaisa, baseUnit);
  const rounded = Math.round(rs * 100) / 100;
  const s = Number.isInteger(rounded)
    ? String(rounded)
    : rounded.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
  return `Rs ${s} / ${label}`;
}

/** Convert a typed rate value between the two ways it can be SPOKEN
 *  (per human unit ↔ per base unit) when an entry toggle flips: the
 *  NUMBER changes, what it MEANS does not — 490 per kg becomes 0.49
 *  per g, and both store the same milli rate. Rounded to 6 dp, the
 *  same rounding the row editors have always applied. */
export function convertRateInputValue(
  value: number,
  fromBaseUnits: number,
  toBaseUnits: number,
): number {
  return Math.round(((value * toBaseUnits) / fromBaseUnits) * 1_000_000) / 1_000_000;
}

/** The inline rate editor's confirmation (owner, Oct 21, 2026): the
 *  message must SAY the new rate now applies everywhere, because
 *  propagation is the half of a rate change he could not see. */
export function rateUpdatedMessage(
  costRateMilliPaisa: number,
  baseUnit: string,
): string {
  return `Rate updated to ${humanRateLabel(costRateMilliPaisa, baseUnit)} — all recipes now use this rate.`;
}

/** Rs per buys-in unit → the LEGACY integer paisa per base unit
 *  (pre-070 rounding, kept for the shadow column's tests and any
 *  unmigrated caller: it is milliPaisaToBasePaisa of the exact rate
 *  up to double rounding — Rs 495/kg → 50). */
export function rateToBasePaisa(
  rupeesPerBuysInUnit: number,
  baseUnitsPerBuysInUnit: number,
): number {
  return Math.round((rupeesPerBuysInUnit * 100) / baseUnitsPerBuysInUnit);
}

/** The legacy stored paisa per base unit → Rs per buys-in unit. */
export function basePaisaToRateRupees(
  costPerBasePaisa: number,
  baseUnitsPerBuysInUnit: number,
): number {
  return (costPerBasePaisa * baseUnitsPerBuysInUnit) / 100;
}

/** Quantity rule identical to lib/inventory.ts parseQty's: a finite
 *  number (or numeric string) above 0 with at most 3 decimals. */
function qtyValue(value: unknown): number | null {
  const v =
    typeof value === "number" ? value
    : typeof value === "string" && value.trim() !== "" ? Number(value)
    : NaN;
  if (!Number.isFinite(v) || v <= 0) return null;
  if (Math.abs(v * 1000 - Math.round(v * 1000)) > 1e-6) return null;
  return v;
}

/** The customizable fields of an ingredient (054), shared by the
 *  create + edit routes: category, purchase unit (label + base-unit
 *  factor — both or neither) and the repeatable custom detail rows.
 *  Returns column-keyed cleaned values (absent key = leave untouched,
 *  so an edit can change one field without resending the rest), or an
 *  error message. */
export function parseCustomFields(
  body: Record<string, unknown>,
): { out: Record<string, unknown> } | { error: string } {
  const out: Record<string, unknown> = {};
  if (body.category !== undefined) {
    if (body.category === null || body.category === "") {
      out.category = null;
    } else if (typeof body.category === "string" && body.category.trim().length <= 60) {
      out.category = body.category.trim();
    } else {
      return { error: "category must be a string of at most 60 characters" };
    }
  }
  const hasLabel = body.purchaseUnitLabel !== undefined;
  const hasQty = body.purchaseUnitQty !== undefined;
  if (hasLabel !== hasQty) {
    return { error: "purchaseUnitLabel and purchaseUnitQty must be sent together" };
  }
  if (hasLabel) {
    if (body.purchaseUnitLabel === null && body.purchaseUnitQty === null) {
      out.purchase_unit_label = null;
      out.purchase_unit_qty = null;
    } else if (
      typeof body.purchaseUnitLabel === "string" &&
      body.purchaseUnitLabel.trim().length > 0 &&
      body.purchaseUnitLabel.trim().length <= 40
    ) {
      const qty = qtyValue(body.purchaseUnitQty);
      if (qty === null) {
        return { error: "purchaseUnitQty must be above 0 (base units per one purchase unit, up to 3 decimals)" };
      }
      out.purchase_unit_label = body.purchaseUnitLabel.trim();
      out.purchase_unit_qty = qty;
    } else {
      return { error: "purchaseUnitLabel must be a string of at most 40 characters" };
    }
  }
  if (body.customDetails !== undefined) {
    const details = parseCustomDetails(body.customDetails);
    if (details === null) {
      return { error: "customDetails must be an array of up to 10 { label, value } rows (label 1–60 chars, value up to 200)" };
    }
    out.custom_details = JSON.stringify(details);
  }
  return { out };
}
