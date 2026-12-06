// Bakery recipes / BOM — pure rules (148, Phase B/D4, spec §4.2).
// No DB, no server imports, so the unit suite can pin them directly.
//
//   * A recipe makes ONE finished product (is_sellable = true) from
//     raw materials (is_sellable = false). The sellable checks live
//     in the store (they need the products table); the parsers here
//     only validate shape.
//   * Cost preview = SUM ingredient qty x current FEFO batch cost,
//     shown on the recipe page, never stored as a price. Optional
//     lines are costed in the preview too — they are never
//     stock-deducted, but their cost is real (the restaurant "Other
//     lines" COGS rule, 054/055).
//   * Quantities are numeric(14,3): at most 3 decimal places.

import { isUuid } from "./api.ts";
import { isValidQty, roundQty } from "./retail-sale.ts";

export interface RecipeLineInput {
  ingredientProductId: string;
  qtyPerYield: number;
  unit: string;
  isOptional: boolean;
}

export interface RecipeInput {
  name: string;
  finishedProductId: string;
  yieldQty: number;
  yieldUnit: string;
  notes: string | null;
  isActive: boolean;
  /** Karigar minutes for one yield (0 = not tracked). */
  labourMinutes: number;
  /** Box / bag cost for one yield, integer paisa (0 = none). */
  packagingCostPaisa: number;
  lines: RecipeLineInput[];
  /** The department (section) this recipe lives in (169). Undefined
   * = the store defaults it from the finished product's own
   * department; null = no department (the legacy godown path, open
   * to every production role). */
  departmentId?: string | null;
}

export type ParsedRecipeBody =
  | { recipe: RecipeInput }
  | { error: string };

function reqString(value: unknown, max = 200): string | null {
  if (typeof value !== "string") return null;
  const s = value.trim();
  return s.length > 0 && s.length <= max ? s : null;
}

function optString(value: unknown, max = 2000): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return undefined;
  const s = value.trim();
  return s.length <= max ? s || null : undefined;
}

function parseLines(value: unknown): RecipeLineInput[] | string {
  if (!Array.isArray(value) || value.length === 0) {
    return "A recipe needs at least one ingredient line";
  }
  const seen = new Set<string>();
  const lines: RecipeLineInput[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") return "Each recipe line must be an object";
    const row = raw as Record<string, unknown>;
    const ingredientId =
      typeof row.ingredientProductId === "string"
        ? row.ingredientProductId
        : typeof row.ingredient_product_id === "string"
          ? row.ingredient_product_id
          : null;
    if (!ingredientId || !isUuid(ingredientId)) {
      return "Each recipe line needs a valid ingredient product";
    }
    if (seen.has(ingredientId)) {
      return "A recipe lists each ingredient only once";
    }
    seen.add(ingredientId);
    if (!isValidQty(row.qtyPerYield) && !isValidQty(row.qty_per_yield)) {
      return "Each recipe line needs a quantity greater than zero";
    }
    const qty = (row.qtyPerYield ?? row.qty_per_yield) as number;
    const unit =
      typeof row.unit === "string" ? row.unit.trim().slice(0, 20) : "";
    const isOptional =
      row.isOptional === true || row.is_optional === true;
    lines.push({ ingredientProductId: ingredientId, qtyPerYield: qty, unit, isOptional });
  }
  return lines;
}

/** Parse a recipe create body (both camelCase and snake_case keys). */
export function parseRecipeBody(body: Record<string, unknown>): ParsedRecipeBody {
  const name = reqString(body.name);
  if (!name) return { error: "Recipe name is required" };
  const finishedId =
    typeof body.finishedProductId === "string"
      ? body.finishedProductId
      : typeof body.finished_product_id === "string"
        ? body.finished_product_id
        : null;
  if (!finishedId || !isUuid(finishedId)) {
    return { error: "A recipe needs a valid finished product" };
  }
  const yieldQty = body.yieldQty ?? body.yield_qty;
  if (!isValidQty(yieldQty)) {
    return { error: "Yield quantity must be greater than zero" };
  }
  const yieldUnit =
    typeof body.yieldUnit === "string"
      ? body.yieldUnit.trim().slice(0, 20) || "piece"
      : typeof body.yield_unit === "string"
        ? body.yield_unit.trim().slice(0, 20) || "piece"
        : "piece";
  const notes = optString(body.notes);
  if (notes === undefined) return { error: "Notes must be text" };
  const labourMinutes = body.labourMinutes ?? body.labour_minutes ?? 0;
  if (
    typeof labourMinutes !== "number" ||
    !Number.isFinite(labourMinutes) ||
    labourMinutes < 0 ||
    Math.round(labourMinutes * 1000) !== labourMinutes * 1000
  ) {
    return { error: "labourMinutes must be minutes, 0 or more, with at most 3 decimal places" };
  }
  const packagingCostPaisa =
    body.packagingCostPaisa ?? body.packaging_cost_paisa ?? 0;
  if (
    typeof packagingCostPaisa !== "number" ||
    !Number.isInteger(packagingCostPaisa) ||
    packagingCostPaisa < 0
  ) {
    return { error: "packagingCostPaisa must be a whole number of paisa, 0 or more" };
  }
  const lines = parseLines(body.lines);
  if (typeof lines === "string") return { error: lines };
  // Department (169): a valid id, or null for "no department".
  // Absent = the store defaults it from the finished product.
  // NOTE: no ?? here — an explicit null must stay null (clear the
  // department); ?? would turn it into undefined and the store
  // would default it back from the finished product.
  let departmentId: string | null | undefined;
  const rawDept =
    body.departmentId !== undefined ? body.departmentId : body.department_id;
  if (rawDept !== undefined) {
    if (rawDept === null) departmentId = null;
    else if (typeof rawDept === "string" && isUuid(rawDept)) departmentId = rawDept;
    else return { error: "Department must be a valid department or empty" };
  }
  return {
    recipe: {
      name,
      finishedProductId: finishedId,
      yieldQty: yieldQty as number,
      yieldUnit,
      notes,
      isActive: body.isActive !== false && body.is_active !== false,
      labourMinutes,
      packagingCostPaisa,
      lines,
      departmentId,
    },
  };
}

export interface RecipePatch {
  name?: string;
  yieldQty?: number;
  yieldUnit?: string;
  notes?: string | null;
  isActive?: boolean;
  lines?: RecipeLineInput[];
  /** Karigar minutes for one yield (true cost, P1). */
  labourMinutes?: number;
  /** Box / bag cost for one yield, integer paisa (true cost, P1). */
  packagingCostPaisa?: number;
  /** The department (section) this recipe lives in (169). Null =
   * no department (the legacy godown path, open to every
   * production role). */
  departmentId?: string | null;
}

export type ParsedRecipePatch = { patch: RecipePatch } | { error: string };

/** Parse a recipe PATCH body — every field optional, lines replace whole. */
export function parseRecipePatch(body: Record<string, unknown>): ParsedRecipePatch {
  const patch: RecipePatch = {};
  if (body.name !== undefined) {
    const name = reqString(body.name);
    if (!name) return { error: "Recipe name is required" };
    patch.name = name;
  }
  if (body.yieldQty !== undefined || body.yield_qty !== undefined) {
    const yieldQty = body.yieldQty ?? body.yield_qty;
    if (!isValidQty(yieldQty)) {
      return { error: "Yield quantity must be greater than zero" };
    }
    patch.yieldQty = yieldQty as number;
  }
  if (body.yieldUnit !== undefined || body.yield_unit !== undefined) {
    const unit =
      typeof (body.yieldUnit ?? body.yield_unit) === "string"
        ? ((body.yieldUnit ?? body.yield_unit) as string).trim().slice(0, 20)
        : "";
    if (!unit) return { error: "Yield unit is required" };
    patch.yieldUnit = unit;
  }
  if (body.notes !== undefined) {
    const notes = optString(body.notes);
    if (notes === undefined) return { error: "Notes must be text" };
    patch.notes = notes;
  }
  if (body.isActive !== undefined || body.is_active !== undefined) {
    const v = body.isActive ?? body.is_active;
    if (typeof v !== "boolean") return { error: "isActive must be true or false" };
    patch.isActive = v;
  }
  if (body.lines !== undefined) {
    const lines = parseLines(body.lines);
    if (typeof lines === "string") return { error: lines };
    patch.lines = lines;
  }
  if (body.labourMinutes !== undefined || body.labour_minutes !== undefined) {
    const v = body.labourMinutes ?? body.labour_minutes;
    if (
      typeof v !== "number" ||
      !Number.isFinite(v) ||
      v < 0 ||
      Math.round(v * 1000) !== v * 1000
    ) {
      return { error: "labourMinutes must be minutes, 0 or more, with at most 3 decimal places" };
    }
    patch.labourMinutes = v;
  }
  if (
    body.packagingCostPaisa !== undefined ||
    body.packaging_cost_paisa !== undefined
  ) {
    const v = body.packagingCostPaisa ?? body.packaging_cost_paisa;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0) {
      return { error: "packagingCostPaisa must be a whole number of paisa, 0 or more" };
    }
    patch.packagingCostPaisa = v;
  }
  if (body.departmentId !== undefined || body.department_id !== undefined) {
    // NOTE: no ?? here — an explicit null must stay null (clear
    // the department).
    const v =
      body.departmentId !== undefined ? body.departmentId : body.department_id;
    if (v === null) patch.departmentId = null;
    else if (typeof v === "string" && isUuid(v)) patch.departmentId = v;
    else return { error: "Department must be a valid department or empty" };
  }
  return { patch };
}

// ---------------------------------------------------------------------------
// Cost preview + scaling
// ---------------------------------------------------------------------------

export interface CostedRecipeLine extends RecipeLineInput {
  /** Current FEFO batch cost per base unit, integer paisa (null = unknown). */
  costPaisa: number | null;
  /** This line's cost for one yield, integer paisa (null when cost unknown). */
  lineCostPaisa: number | null;
}

export interface RecipeCostPreview {
  /** SUM qty x cost over every line (optional lines included). */
  totalCostPaisa: number | null;
  /** Cost of one finished unit at this yield, integer paisa. */
  perUnitCostPaisa: number | null;
  lines: CostedRecipeLine[];
}

/**
 * Recipe cost preview: SUM ingredient qty x current FEFO batch cost.
 * A line whose cost is unknown contributes nothing and makes the
 * totals null (never a silent zero) — the page says the cost is
 * unknown instead of showing a wrong number.
 */
export function recipeCostPreview(
  lines: readonly RecipeLineInput[],
  costs: ReadonlyMap<string, number | null>,
  yieldQty: number,
): RecipeCostPreview {
  let total = 0;
  let known = true;
  const costed: CostedRecipeLine[] = lines.map((line) => {
    const cost = costs.get(line.ingredientProductId) ?? null;
    const lineCost = cost === null ? null : Math.round(line.qtyPerYield * cost);
    if (lineCost === null) known = false;
    else total += lineCost;
    return { ...line, costPaisa: cost, lineCostPaisa: lineCost };
  });
  return {
    totalCostPaisa: known ? total : null,
    perUnitCostPaisa:
      known && yieldQty > 0 ? Math.round(total / yieldQty) : null,
    lines: costed,
  };
}

/** How much of one ingredient a planned quantity needs: qty_per_yield x planned / yield. */
export function scaleLineQty(
  qtyPerYield: number,
  plannedQty: number,
  yieldQty: number,
): number {
  if (yieldQty <= 0) return 0;
  return roundQty((qtyPerYield * plannedQty) / yieldQty);
}

// ---------------------------------------------------------------------------
// Recipe scaling + true cost (164, Bakery P1, research A10/A14)
// ---------------------------------------------------------------------------

export interface ScaledRecipeLine extends RecipeLineInput {
  /** The ingredient quantity for the target yield. */
  scaledQty: number;
}

/**
 * Scale a recipe to a target yield: every ingredient recalculates
 * (qty_per_yield × target ÷ yield). The recipe itself never changes
 * — scaling is a view of the same recipe at a different size.
 */
export function scaleRecipeLines(
  lines: readonly RecipeLineInput[],
  targetQty: number,
  yieldQty: number,
): ScaledRecipeLine[] {
  return lines.map((line) => ({
    ...line,
    scaledQty: scaleLineQty(line.qtyPerYield, targetQty, yieldQty),
  }));
}

export interface TrueCostInput {
  /** Ingredient cost for one yield, integer paisa (FEFO preview). */
  ingredientCostPaisa: number | null;
  /** Karigar minutes for one yield. */
  labourMinutes: number;
  /** Karigar rate, integer paisa per hour (tenant setting). */
  labourRatePaisaPerHour: number;
  /** Box / bag cost for one yield, integer paisa. */
  packagingCostPaisa: number;
  /** Overhead as a percent of (ingredients + labour + packaging). */
  overheadPercent: number;
  /** The yield these costs make. */
  yieldQty: number;
}

export interface TrueCost {
  ingredientCostPaisa: number | null;
  labourCostPaisa: number;
  packagingCostPaisa: number;
  overheadCostPaisa: number;
  /** Total true cost for one yield (null when the ingredient cost
   *  is unknown — never a silent zero). */
  totalCostPaisa: number | null;
  /** True cost of one finished unit (null when unknown). */
  perUnitCostPaisa: number | null;
}

/**
 * True cost: ingredients + karigar time + packaging + overhead.
 * The ingredient cost is the only unknown-able part — when it is
 * null the totals are null too, so the page says the cost is unknown
 * instead of showing a wrong number. Labour scales with the yield
 * (minutes are per yield); overhead is a percent of the subtotal.
 */
export function trueRecipeCost(input: TrueCostInput): TrueCost {
  const labourCostPaisa = Math.round(
    (input.labourMinutes / 60) * input.labourRatePaisaPerHour,
  );
  const subtotal =
    (input.ingredientCostPaisa ?? 0) +
    labourCostPaisa +
    input.packagingCostPaisa;
  const overheadCostPaisa = Math.round(
    (subtotal * input.overheadPercent) / 100,
  );
  const totalCostPaisa =
    input.ingredientCostPaisa === null
      ? null
      : subtotal + overheadCostPaisa;
  return {
    ingredientCostPaisa: input.ingredientCostPaisa,
    labourCostPaisa,
    packagingCostPaisa: input.packagingCostPaisa,
    overheadCostPaisa,
    totalCostPaisa,
    perUnitCostPaisa:
      totalCostPaisa === null || input.yieldQty <= 0
        ? null
        : Math.round(totalCostPaisa / input.yieldQty),
  };
}

/** The non-optional lines' requirements for a planned quantity (the stock check). */
export function requiredIngredients(
  lines: readonly RecipeLineInput[],
  plannedQty: number,
  yieldQty: number,
): { ingredientProductId: string; requiredQty: number }[] {
  return lines
    .filter((l) => !l.isOptional)
    .map((l) => ({
      ingredientProductId: l.ingredientProductId,
      requiredQty: scaleLineQty(l.qtyPerYield, plannedQty, yieldQty),
    }))
    .filter((r) => r.requiredQty > 0);
}
