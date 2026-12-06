/**
 * Recipe editor seams — the pure mapping between a STORED recipe (as
 * GET /api/inventory/recipes returns it) and the Recipe editor's state,
 * plus the scope identity the server upserts on.
 *
 * Dependency-free like lib/inventory-custom.ts (type-only imports are
 * erased), so the plain node test runner imports it directly.
 *
 * The one fact this module exists to protect: a recipe's cost is NEVER
 * stored. Every figure — the Saved recipes list, the editor's live
 * total, sale-time COGS — is derived from the ingredients' CURRENT
 * rates at the moment it is read, so changing an ingredient's rate
 * (lib/inventory-custom.ts rateToBaseMilliPaisa) recalculates every
 * recipe that uses it with no recipe edit at all. Rates are the
 * ingredients' exact milli-paisa rates (070) — 49.5 paisa/g costs as
 * 49.5 paisa/g, not as the 50 the pre-070 rounding made of it.
 */
import {
  recipeCostPaisa,
  recipeLineCostMilliPaisa,
  type CustomDetail,
} from "./inventory-custom.ts";
import {
  baseQtyToEntered,
  enteredQtyToBase,
  prefillQtyMode,
  switcherIngredient,
  trimQty,
  type QtyMode,
  type UnitEntryIngredient,
} from "./unit-entry.ts";
import type { RecipeRow } from "./client.ts";

/** One editor line: an inventory ingredient, or an "Other" line — a
 * free-text component with its own unit and optional cost (054). Other
 * lines count into the recipe cost but never deduct stock. All values
 * are the raw input strings, exactly as the form holds them.
 * `qtyMode` (ingredient lines) is the unit-entry side the qty string
 * is typed in (unit-choice rule, Oct 22, 2026): absent means the qty
 * is in base units — the pre-toggle meaning, kept so every existing
 * construction reads exactly as before. An "Other" line needs no
 * mode: its own unit word IS the side (see otherLineQtyMode). */
export type EditorLine =
  | { kind: "ingredient"; ingredientId: string; qty: string; qtyMode?: QtyMode }
  | { kind: "other"; name: string; qty: string; unit: string; costRupees: string };

/** The unit-entry side an "Other" line's free-text unit sits on, when
 *  the unit names a weighed / measured unit ("g" / "kg", "ml" / "L" —
 *  preset spellings included); null for anything else ("spoon",
 *  "tin", "serving") — those quantities carry no g↔kg conversion,
 *  so their lines get no toggle (owner scope-add, Oct 22, 2026). */
export function otherLineQtyMode(unit: string): QtyMode | null {
  const u = unit.trim().toLowerCase();
  if (u === "kg" || u === "l") return "entry";
  if (u === "g" || u === "ml") return "base";
  return null;
}

/** The switcher view of an "Other" line's unit family, or null when
 *  the unit carries no conversion (otherLineQtyMode is null). */
export function otherLineSwitcher(unit: string): UnitEntryIngredient | null {
  if (otherLineQtyMode(unit) === null) return null;
  return switcherIngredient({ unit: unit.trim().toLowerCase() });
}

/** The all-zeros UUID the recipes unique index COALESCEs a NULL
 * variant_id to (008: uq_recipes_item_variant). */
export const RECIPE_BASE_VARIANT_KEY = "00000000-0000-0000-0000-000000000000";

/** Upsert identity for one recipe: two saves with the same key UPDATE
 * the same stored recipe (the PUT route's ON CONFLICT target); a
 * different item or a different scope (base vs a variant) is a
 * different key and therefore a different recipe. variantId "" and
 * null both mean the base recipe. */
export function recipeScopeKey(itemId: string, variantId: string | null): string {
  return `${itemId}|${variantId ? variantId : RECIPE_BASE_VARIANT_KEY}`;
}

/** The stored recipe for one item + scope, or undefined when that
 * scope has none yet (the editor then starts blank and its save
 * CREATES; when this finds one, the save UPDATES it in place). */
export function findRecipeForScope(
  recipes: readonly RecipeRow[],
  itemId: string,
  variantId: string,
): RecipeRow | undefined {
  return recipes.find(
    (r) => r.menu_item_id === itemId && (r.variant_id ?? "") === variantId,
  );
}

/** Stored recipe → editor lines, faithfully: ingredient lines with
 * their per-serving quantities, Other lines with name / qty / unit /
 * typed cost (paisa → the Rs string the form edits). A missing or
 * line-less recipe yields one blank ingredient line — the editor's
 * starting state for a recipe that does not exist yet. */
export function editorLinesFromRecipe(
  recipe: RecipeRow | undefined,
  fallbackIngredientId: string,
): EditorLine[] {
  if (!recipe || recipe.lines.length === 0) {
    return [{ kind: "ingredient", ingredientId: fallbackIngredientId, qty: "" }];
  }
  return recipe.lines.map((l): EditorLine => {
    if (l.kind === "other") {
      return {
        kind: "other",
        name: l.custom_name ?? "",
        qty: String(l.qty_per_unit),
        unit: l.custom_unit ?? "",
        costRupees: String((l.custom_cost_paisa ?? 0) / 100),
      };
    }
    /* Ingredient lines open on the cleaner side (unit-choice rule):
     * a stored amount of one human unit or more reads in kg / L
     * (1800 g opens as "1.8" on the kg side), below that in base
     * units. Display/entry only — the stored figure is untouched,
     * and the base side is the qtyMode-absent default, so a base-side
     * line maps to exactly the shape it always had. */
    const sw = switcherIngredient({ unit: l.unit ?? "pcs" });
    const mode = prefillQtyMode(l.qty_per_unit, sw);
    return mode === "base"
      ? {
          kind: "ingredient",
          ingredientId: l.ingredient_id ?? "",
          qty: String(l.qty_per_unit),
        }
      : {
          kind: "ingredient",
          ingredientId: l.ingredient_id ?? "",
          qty: trimQty(baseQtyToEntered(l.qty_per_unit, mode, sw)),
          qtyMode: mode,
        };
  });
}

/** Stored recipe → the editor's custom detail rows (054). */
export function editorDetailsFromRecipe(recipe: RecipeRow | undefined): CustomDetail[] {
  return recipe?.custom_details ?? [];
}

/** One stored quantity scaled by a copy factor (Train 42, gap
 *  G14), rounded to the storage precision — quantities carry at
 *  most 3 decimals everywhere in inventory, so a scaled line is
 *  rounded half-up to 3dp: 333 g × 0.5 lands exactly on 166.5 g;
 *  100 g × 0.333 lands on 33.3 g. The rounding is the ONLY liberty
 *  the copy takes: ×1 returns every quantity untouched. */
export function scaleQtyPerUnit(qty: number, factor: number): number {
  return Math.round(qty * factor * 1000) / 1000;
}

/** Copy a stored recipe's lines into the editor (Train 42, gap
 *  G14): every line — ingredient and "Other" alike — with its
 *  quantity scaled by `factor` (an Other line's per-unit cost is
 *  NOT scaled: it prices one unit, and the line's total follows
 *  its quantity, exactly as a hand-typed line would). The copy is
 *  then mapped through the same stored→editor conversion a saved
 *  recipe gets, so a copied line opens on the same unit side and
 *  in the same shape as if it had been loaded from its own dish.
 *
 *  A line whose scaled quantity rounds to 0 cannot exist in a
 *  recipe (quantities are > 0) — it is dropped and NAMED in
 *  `droppedZero`, so the editor can say so out loud instead of
 *  the line vanishing silently. Nothing is written anywhere by
 *  copying: the lines land in the open editor for review, and
 *  only the editor's own Save persists them (design: "never a
 *  silent write"). */
export function copiedEditorLines(
  source: RecipeRow,
  factor: number,
  fallbackIngredientId: string,
): { lines: EditorLine[]; droppedZero: string[] } {
  const droppedZero: string[] = [];
  const scaled = source.lines.flatMap((l) => {
    const q = scaleQtyPerUnit(l.qty_per_unit, factor);
    if (q <= 0) {
      droppedZero.push(
        l.kind === "other" ? (l.custom_name ?? "Other item") : (l.ingredient_name ?? "An ingredient"),
      );
      return [];
    }
    return [{ ...l, qty_per_unit: q }];
  });
  return {
    lines: editorLinesFromRecipe({ ...source, lines: scaled }, fallbackIngredientId),
    droppedZero,
  };
}

/** Live cost of ONE editor line in paisa, from a rate lookup of the
 * ingredients' CURRENT standing rates in MILLI-paisa (070):
 * ingredient lines at qty × the ingredient's exact rate right now
 * (so a rate edited a minute ago is already the figure shown), Other
 * lines at their typed cost. An empty/invalid amount contributes 0
 * — the form validates on save. */
export function editorLineCostPaisa(
  line: EditorLine,
  costMilliByIngredientId: ReadonlyMap<string, number>,
  switcherByIngredientId?: ReadonlyMap<string, UnitEntryIngredient>,
): number {
  const qty = Number(line.qty);
  if (!Number.isFinite(qty) || qty <= 0) return 0;
  if (line.kind === "ingredient") {
    const milli = costMilliByIngredientId.get(line.ingredientId);
    if (milli === undefined) return 0;
    /* The cost is computed from the BASE quantity, so the figure is
     * identical whichever side of the toggle the amount was typed
     * on: 0.1 kg and 100 g cost the same to the paisa. */
    const sw = line.qtyMode ? switcherByIngredientId?.get(line.ingredientId) : undefined;
    const qtyBase = sw && line.qtyMode ? enteredQtyToBase(qty, line.qtyMode, sw) : qty;
    return recipeLineCostMilliPaisa(qtyBase, milli);
  }
  const rs = Number(line.costRupees);
  return Number.isFinite(rs) && rs > 0 ? Math.round(qty * rs * 100) : 0;
}

/** The editor's live "Recipe cost per serving" — the same derivation
 * the saved list shows, recomputed on every keystroke. */
export function editorCostPaisa(
  lines: readonly EditorLine[],
  costMilliByIngredientId: ReadonlyMap<string, number>,
  switcherByIngredientId?: ReadonlyMap<string, UnitEntryIngredient>,
): number {
  return lines.reduce((a, l) => a + editorLineCostPaisa(l, costMilliByIngredientId, switcherByIngredientId), 0);
}

/** The cost-relevant shape of a stored recipe line (RecipeLineRow in
 * lib/client.ts satisfies it structurally). */
export interface StoredCostLine {
  kind?: string;
  qty_per_unit: number;
  /** Ingredient lines: the ingredient's standing cost per base unit
   *  — since 070 only the rounded shadow of the exact rate below. */
  cost_per_unit_paisa?: number | null;
  /** Ingredient lines: the ingredient's exact standing rate in
   *  milli-paisa per base unit (070) — the cost truth when present. */
  cost_rate_milli_paisa?: number | null;
  /** Other lines: the typed cost per custom unit (null = free). */
  custom_cost_paisa?: number | null;
}

/** The per-serving cost presented for a STORED recipe (the Saved
 * recipes list figure): derived at read time from the lines as the
 * API returns them — each ingredient line carries the ingredient's
 * current exact milli-paisa rate (joined live by the recipes list
 * query), each Other line its typed cost. This is the exact
 * computation the recipes route's present() runs; nothing about it
 * is persisted. */
export function storedRecipeCostPaisa(lines: readonly StoredCostLine[]): number {
  return recipeCostPaisa(
    lines.map((l) => ({
      kind: (l.kind === "other" ? "other" : "ingredient") as "ingredient" | "other",
      qty_per_unit: l.qty_per_unit,
      cost_per_unit_paisa:
        l.kind === "other" ? (l.custom_cost_paisa ?? null) : (l.cost_per_unit_paisa ?? null),
      cost_rate_milli_paisa:
        l.kind === "other" ? null : (l.cost_rate_milli_paisa ?? null),
    })),
  );
}
