// @ts-nocheck
/**
 * Recipe edit/update + ingredient-rate propagation — the pure seams:
 *   - upsert identity: one item + one scope (base or a variant) is ONE
 *     recipe; saving it again updates it, a different scope creates,
 *   - the load mapping: a stored recipe (ingredient lines, "Other"
 *     lines, custom details, variant scope) becomes editor state
 *     faithfully, so Edit can open it and Update can save it back,
 *   - RATE PROPAGATION (the owner's daily reality — chicken Rs 495/kg
 *     today, Rs 600 tomorrow): a recipe's cost is DERIVED from the
 *     ingredients' current rates, never stored, so a rate change
 *     recalculates every recipe using that ingredient by the exact
 *     delta — base and variant recipes alike, increases and decreases,
 *     per-kg rates and per-pack rates.
 *
 * The rate itself (070): a typed rate is stored EXACTLY as
 * milli-paisa per BASE unit (rateToBaseMilliPaisa) — Rs 495/kg is
 * 49,500, and every derivation below it (recipe cost, editor total)
 * is integer math on that rate with one rounding per line. The
 * pre-070 system stored integer paisa (495/kg → 50) and costed
 * chicken at Rs 500/kg; the legacy conversion pair is pinned here
 * only as the shadow column's rule (round(milli / 1000)).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  baseMilliPaisaToRateRupees,
  basePaisaToMilliPaisa,
  basePaisaToRateRupees,
  milliPaisaToBasePaisa,
  rateToBaseMilliPaisa,
  rateToBasePaisa,
  recipeCostPaisa,
} from "./inventory-custom.ts";
import {
  copiedEditorLines,
  editorCostPaisa,
  editorLineCostPaisa,
  editorDetailsFromRecipe,
  editorLinesFromRecipe,
  findRecipeForScope,
  scaleQtyPerUnit,
  otherLineQtyMode,
  recipeScopeKey,
  storedRecipeCostPaisa,
} from "./recipe-editor.ts";
import { switcherIngredient } from "./unit-entry.ts";

const ITEM = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ITEM2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const FULL = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"; // the "Full" variant
const CHICKEN = "11111111-1111-4111-8111-111111111111";
const MUTTON = "22222222-2222-4222-8222-222222222222";
const OIL = "33333333-3333-4333-8333-333333333333";

function storedRecipe(over = {}) {
  return {
    id: "99999999-9999-4999-8999-999999999999",
    menu_item_id: ITEM,
    item_name: "Chicken Karahi",
    variant_id: null,
    variant_name: null,
    custom_details: [],
    lines: [],
    total_cost_paisa: 0,
    ...over,
  };
}
const chickenLine = (costPerUnitPaisa, qty = 150) => ({
  kind: "ingredient",
  ingredient_id: CHICKEN,
  ingredient_name: "Chicken",
  unit: "kg",
  cost_per_unit_paisa: costPerUnitPaisa,
  qty_per_unit: qty,
  custom_name: null,
  custom_unit: null,
  custom_cost_paisa: null,
});

/* ---------------- upsert identity (scope keying) ---------------- */

test("scope key: same item + same scope is the SAME recipe (an update)", () => {
  assert.equal(recipeScopeKey(ITEM, null), recipeScopeKey(ITEM, null));
  assert.equal(recipeScopeKey(ITEM, ""), recipeScopeKey(ITEM, null)); // "" = base too
  assert.equal(recipeScopeKey(ITEM, FULL), recipeScopeKey(ITEM, FULL));
});

test("scope key: a different scope or a different item is a DIFFERENT recipe (a create)", () => {
  assert.notEqual(recipeScopeKey(ITEM, null), recipeScopeKey(ITEM, FULL));
  assert.notEqual(recipeScopeKey(ITEM, FULL), recipeScopeKey(ITEM2, FULL));
  assert.notEqual(recipeScopeKey(ITEM, null), recipeScopeKey(ITEM2, null));
});

test("findRecipeForScope resolves base and variant recipes independently", () => {
  const base = storedRecipe({ id: "base" });
  const full = storedRecipe({ id: "full", variant_id: FULL, variant_name: "Full" });
  const recipes = [base, full];
  assert.equal(findRecipeForScope(recipes, ITEM, "")?.id, "base");
  assert.equal(findRecipeForScope(recipes, ITEM, FULL)?.id, "full");
  assert.equal(findRecipeForScope(recipes, ITEM2, ""), undefined);
  assert.equal(findRecipeForScope(recipes, ITEM, "dddddddd-dddd-4ddd-8ddd-dddddddddddd"), undefined);
});

/* ---------------- load mapping (stored → editor) ---------------- */

test("load mapping: ingredient lines, Other lines and details arrive exactly as stored", () => {
  const recipe = storedRecipe({
    variant_id: FULL,
    variant_name: "Full",
    custom_details: [{ label: "Style", value: "Desi ghee finish" }],
    lines: [
      chickenLine(60, 150),
      {
        kind: "ingredient", ingredient_id: MUTTON, ingredient_name: "Mutton",
        unit: "kg", cost_per_unit_paisa: 260, qty_per_unit: 250,
        custom_name: null, custom_unit: null, custom_cost_paisa: null,
      },
      {
        kind: "other", ingredient_id: null, ingredient_name: undefined,
        unit: undefined, cost_per_unit_paisa: null, qty_per_unit: 1,
        custom_name: "Gas share", custom_unit: "serving", custom_cost_paisa: 250,
      },
    ],
  });
  assert.deepEqual(editorLinesFromRecipe(recipe, CHICKEN), [
    { kind: "ingredient", ingredientId: CHICKEN, qty: "150" },
    { kind: "ingredient", ingredientId: MUTTON, qty: "250" },
    // Other line: the typed cost returns as the Rs string the form edits (250 paisa = "2.5").
    { kind: "other", name: "Gas share", qty: "1", unit: "serving", costRupees: "2.5" },
  ]);
  assert.deepEqual(editorDetailsFromRecipe(recipe), [
    { label: "Style", value: "Desi ghee finish" },
  ]);
});

test("load mapping: a stored amount of 1 kg or more opens on the human side", () => {
  // Owner scope-add (Oct 22, 2026): recipes are thought of as
  // "1 kg 800 g" — a stored 1800 g line opens as 1.8 on the kg
  // side; a 250 g line stays 250 on the gram side, in exactly the
  // shape it always had. The stored figures never move.
  const recipe = storedRecipe({
    lines: [
      { ...chickenLine(50, 1800), unit: "g" },
      { ...chickenLine(50, 250), unit: "g", ingredient_id: MUTTON, ingredient_name: "Mutton" },
    ],
  });
  assert.deepEqual(editorLinesFromRecipe(recipe, CHICKEN), [
    { kind: "ingredient", ingredientId: CHICKEN, qty: "1.8", qtyMode: "entry" },
    { kind: "ingredient", ingredientId: MUTTON, qty: "250" },
  ]);
});

test("editor cost: 0.1 kg typed costs exactly what 100 g typed costs", () => {
  // The T39 regression bar: 100 g of chicken at Rs 495/kg
  // (49,500 milli-paisa) is Rs 49.50 — on EITHER side of the toggle.
  const rates = new Map([[CHICKEN, 49500]]);
  const switchers = new Map([[CHICKEN, switcherIngredient({ unit: "g" })]]);
  const inGrams = editorLineCostPaisa(
    { kind: "ingredient", ingredientId: CHICKEN, qty: "100" }, rates, switchers,
  );
  const inKg = editorLineCostPaisa(
    { kind: "ingredient", ingredientId: CHICKEN, qty: "0.1", qtyMode: "entry" }, rates, switchers,
  );
  assert.equal(inGrams, 4950);
  assert.equal(inKg, 4950);
});

test("Other-line units: weighed / measured units carry a side, free units do not", () => {
  assert.equal(otherLineQtyMode("g"), "base");
  assert.equal(otherLineQtyMode("kg"), "entry");
  assert.equal(otherLineQtyMode("ml"), "base");
  assert.equal(otherLineQtyMode("L"), "entry");
  assert.equal(otherLineQtyMode("serving"), null);
  assert.equal(otherLineQtyMode("tin"), null);
  assert.equal(otherLineQtyMode(""), null);
});

test("load mapping: no recipe for the scope → one blank ingredient line, no details", () => {
  assert.deepEqual(editorLinesFromRecipe(undefined, CHICKEN), [
    { kind: "ingredient", ingredientId: CHICKEN, qty: "" },
  ]);
  assert.deepEqual(editorDetailsFromRecipe(undefined), []);
});

/* ---------------- editor live cost ---------------- */

test("editor cost derives from the rate lookup — change the rate, the total moves", () => {
  const lines = [
    { kind: "ingredient", ingredientId: CHICKEN, qty: "150" },
    { kind: "other", name: "Gas share", qty: "1", unit: "serving", costRupees: "2.5" },
  ];
  // The lookup carries MILLI-paisa rates (070): 50,000 = 50 paisa/g.
  const before = new Map([[CHICKEN, 50000]]);
  const after = new Map([[CHICKEN, 60000]]);
  // 150 g at 50 paisa/g = 7,500 + Other 250 = 7,750; at 60 → 9,000 + 250.
  assert.equal(editorCostPaisa(lines, before), 7750);
  assert.equal(editorCostPaisa(lines, after), 9250);
  // …and at the fractional rate the old system could not hold:
  // 150 g at 49,500 milli (Rs 495/kg) = 7,425 + 250.
  assert.equal(editorCostPaisa(lines, new Map([[CHICKEN, 49500]])), 7675);
  // An ingredient with no known rate and an invalid qty both contribute 0.
  assert.equal(editorCostPaisa([{ kind: "ingredient", ingredientId: MUTTON, qty: "10" }], before), 0);
  assert.equal(editorCostPaisa([{ kind: "ingredient", ingredientId: CHICKEN, qty: "" }], before), 0);
});

/* ---------------- rate conversion (exact since 070) ---------------- */

test("rate conversion: Rs per kg → milli-paisa per gram, exact at save", () => {
  assert.equal(rateToBaseMilliPaisa(600, 1000), 60000); // divides evenly — exact
  assert.equal(rateToBaseMilliPaisa(495, 1000), 49500); // 49.5 paisa/g — held EXACTLY
  assert.equal(rateToBaseMilliPaisa(1275, 1000), 127500); // mutton: 127.5 paisa/g, exact
  assert.equal(rateToBaseMilliPaisa(2600, 1000), 260000);
  assert.equal(rateToBaseMilliPaisa(2400, 1000), 240000);
  // …and the list/editors display the TRUE stored rate back:
  assert.equal(baseMilliPaisaToRateRupees(49500, 1000), 495); // 495 stays 495
  assert.equal(baseMilliPaisaToRateRupees(60000, 1000), 600);
  // The legacy integer-paisa shadow is round(milli / 1000) — the
  // pre-070 stored value, kept only for unmigrated readers:
  assert.equal(milliPaisaToBasePaisa(49500), 50);
  assert.equal(rateToBasePaisa(495, 1000), 50);
  assert.equal(basePaisaToRateRupees(50, 1000), 500); // the old effective rate — gone from the truth path
});

/* ---------------- propagation at the EXACT milli rate (070) ----------------
 * A stored line as the recipes API returns it since 070: BOTH the
 * legacy shadow (round(milli / 1000)) and the exact milli rate. The
 * derivation must cost from the milli rate whenever it is present. */
const rateLine = (milli, qty = 150) => ({
  kind: "ingredient",
  ingredient_id: CHICKEN,
  ingredient_name: "Chicken",
  unit: "kg",
  cost_per_unit_paisa: milliPaisaToBasePaisa(milli),
  cost_rate_milli_paisa: milli,
  qty_per_unit: qty,
  custom_name: null,
  custom_unit: null,
  custom_cost_paisa: null,
});

test("propagation (a): chicken at Rs 495/kg costs a 150 g line at exactly Rs 74.25", () => {
  const milli = rateToBaseMilliPaisa(495, 1000);
  assert.equal(milli, 49500); // 49.5 paisa/g — stored EXACTLY since 070
  assert.equal(storedRecipeCostPaisa([rateLine(milli)]), 7425); // Rs 74.25
  // The pre-070 system could only hold the shadow (50 paisa/g) and
  // costed the same line at Rs 75.00 — pinned here so the precision
  // fix can never silently revert: with no milli rate on the line,
  // the shadow figure is what comes out.
  assert.equal(
    storedRecipeCostPaisa([{ ...rateLine(milli), cost_rate_milli_paisa: null }]),
    7500,
  );
  // Cross-check the raw cost helper: milli wins over the shadow.
  assert.equal(
    recipeCostPaisa([
      { kind: "ingredient", qty_per_unit: 150, cost_per_unit_paisa: 50, cost_rate_milli_paisa: 49500 },
    ]),
    7425,
  );
});

test("propagation (a2): chicken 495 → 600/kg moves the recipe cost by exactly +Rs 15.75", () => {
  const at495 = storedRecipeCostPaisa([rateLine(rateToBaseMilliPaisa(495, 1000))]);
  const at600 = storedRecipeCostPaisa([rateLine(rateToBaseMilliPaisa(600, 1000))]);
  assert.equal(at495, 7425);
  assert.equal(at600, 9000);
  assert.equal(at600 - at495, 1575); // +Rs 15.75 — the owner's figure, exact
});

test("propagation (b): a per-PACK rate is exact end to end — even one that does not divide", () => {
  const oilLine = (milli) => ({
    kind: "ingredient", ingredient_id: OIL, ingredient_name: "Cooking Oil",
    unit: "l", cost_per_unit_paisa: milliPaisaToBasePaisa(milli),
    cost_rate_milli_paisa: milli, qty_per_unit: 30,
    custom_name: null, custom_unit: null, custom_cost_paisa: null,
  });
  // Cooking oil by the tin: 1 tin = 16 kg = 16,000 g.
  assert.equal(rateToBaseMilliPaisa(8000, 16000), 50000); // Rs 8,000/tin → 50 paisa/g
  assert.equal(rateToBaseMilliPaisa(9600, 16000), 60000); // Rs 9,600/tin → 60 paisa/g
  assert.equal(baseMilliPaisaToRateRupees(50000, 16000), 8000); // displays back per tin
  const before = storedRecipeCostPaisa([oilLine(50000)]);
  const after = storedRecipeCostPaisa([oilLine(60000)]);
  assert.equal(before, 1500);
  assert.equal(after, 1800);
  assert.equal(after - before, 300); // Rs 3.00 per serving — exact to the paisa
  // A pack price that does NOT divide into whole paisa per gram:
  // Rs 8,500 / 16,000 g is 53,125 milli EXACTLY (pre-070 the system
  // stored 53 paisa/g and costed every gram 0.125 paisa cheap). The
  // readback is the TRUE Rs 8,500, and a 30 g line rounds ONCE, at
  // the line: round(30 × 53.125) = 1,594.
  assert.equal(rateToBaseMilliPaisa(8500, 16000), 53125);
  assert.equal(baseMilliPaisaToRateRupees(53125, 16000), 8500);
  assert.equal(storedRecipeCostPaisa([oilLine(53125)]), 1594);
  assert.equal(milliPaisaToBasePaisa(53125), 53); // the shadow = the old system's rate
});

test("propagation (c): mutton at Rs 1,275/kg costs a 250 g line at exactly Rs 318.75; a decrease is exact too", () => {
  const muttonLine = (milli) => ({
    kind: "ingredient", ingredient_id: MUTTON, ingredient_name: "Mutton",
    unit: "kg", cost_per_unit_paisa: milliPaisaToBasePaisa(milli),
    cost_rate_milli_paisa: milli, qty_per_unit: 250,
    custom_name: null, custom_unit: null, custom_cost_paisa: null,
  });
  assert.equal(rateToBaseMilliPaisa(1275, 1000), 127500); // 127.5 paisa/g, exact
  assert.equal(storedRecipeCostPaisa([muttonLine(127500)]), 31875); // Rs 318.75
  const at2600 = storedRecipeCostPaisa([muttonLine(rateToBaseMilliPaisa(2600, 1000))]);
  const at2400 = storedRecipeCostPaisa([muttonLine(rateToBaseMilliPaisa(2400, 1000))]);
  assert.equal(at2600, 65000);
  assert.equal(at2400, 60000);
  assert.equal(at2400 - at2600, -5000); // −Rs 50.00 per serving on the decrease
});

test("propagation: base and variant recipes recalculate together; Other lines never follow a rate", () => {
  const otherLine = {
    kind: "other", ingredient_id: null, qty_per_unit: 1,
    custom_name: "Packaging", custom_unit: "box", custom_cost_paisa: 400,
  };
  const baseBefore = storedRecipeCostPaisa([rateLine(50000), otherLine]);
  const variantBefore = storedRecipeCostPaisa([rateLine(50000, 300), otherLine]);
  const baseAfter = storedRecipeCostPaisa([rateLine(60000), otherLine]);
  const variantAfter = storedRecipeCostPaisa([rateLine(60000, 300), otherLine]);
  assert.equal(baseAfter - baseBefore, 1500); // 150 g × 10 paisa/g, base scope
  assert.equal(variantAfter - variantBefore, 3000); // …and the variant scope (300 g line)
  // The Other line contributes its typed 400 in every figure above —
  // it is a recipe-typed cost, not an ingredient rate, so it never moves.
  assert.equal(baseBefore, 150 * 50 + 400);
});

test("backfill (070): a legacy whole-paisa rate × 1000 reproduces the pre-070 figures exactly", () => {
  assert.equal(basePaisaToMilliPaisa(50), 50000); // 50 paisa/g → 50,000 milli
  assert.equal(milliPaisaToBasePaisa(basePaisaToMilliPaisa(50)), 50); // round trip
  assert.equal(basePaisaToMilliPaisa(0), 0);
  // A recipe costed at the backfilled rate equals the figure the old
  // system produced for the same stored rate — the migration cannot
  // move any existing tenant's numbers (KKR's imported sheet rates
  // included): 150 g at 50 paisa/g was Rs 75.00 and stays Rs 75.00.
  const legacy = { ...rateLine(0), cost_per_unit_paisa: 50, cost_rate_milli_paisa: basePaisaToMilliPaisa(50) };
  assert.equal(storedRecipeCostPaisa([legacy]), 7500);
});

/* ---------------- copy / scale (Train 42, gap G14) ---------------- */

test("scale: ×1 is identity, ×2 doubles, ×0.5 halves — 3dp rounding", () => {
  assert.equal(scaleQtyPerUnit(150, 1), 150);
  assert.equal(scaleQtyPerUnit(150, 2), 300);
  // The fractional case: 333 g at ×0.5 lands exactly on 166.5 g —
  // quantities store at 3 decimals, so nothing is lost.
  assert.equal(scaleQtyPerUnit(333, 0.5), 166.5);
  // A repeating scale rounds to the storable precision: 100 × 0.333.
  assert.equal(scaleQtyPerUnit(100, 0.333), 33.3);
});

test("copy at ×1 lands in the editor exactly as the source loads", () => {
  const source = storedRecipe({
    lines: [
      chickenLine(60, 150),
      {
        kind: "other", ingredient_id: null, ingredient_name: undefined,
        unit: undefined, cost_per_unit_paisa: null, qty_per_unit: 1,
        custom_name: "Gas share", custom_unit: "serving", custom_cost_paisa: 250,
      },
    ],
  });
  const { lines, droppedZero } = copiedEditorLines(source, 1, CHICKEN);
  assert.deepEqual(lines, editorLinesFromRecipe(source, CHICKEN));
  assert.deepEqual(droppedZero, []);
});

test("copy at ×0.5 scales quantities; an Other line's per-unit cost does NOT scale", () => {
  const source = storedRecipe({
    lines: [
      chickenLine(60, 333),
      {
        kind: "other", ingredient_id: null, ingredient_name: undefined,
        unit: undefined, cost_per_unit_paisa: null, qty_per_unit: 2,
        custom_name: "Gas share", custom_unit: "serving", custom_cost_paisa: 250,
      },
    ],
  });
  const { lines, droppedZero } = copiedEditorLines(source, 0.5, CHICKEN);
  assert.deepEqual(droppedZero, []);
  // 333 g × 0.5 = 166.5 g, in exactly the editor shape a loaded
  // 166.5 g line takes.
  assert.equal(lines[0].kind, "ingredient");
  assert.equal(lines[0].qty, "166.5");
  // The Other line: quantity halves (2 → 1); its cost stays the
  // per-unit Rs 2.50 — the line's total follows its quantity,
  // exactly as a hand-typed line would.
  assert.deepEqual(lines[1], {
    kind: "other", name: "Gas share", qty: "1", unit: "serving", costRupees: "2.5",
  });
  // The SOURCE recipe is untouched by copying from it.
  assert.equal(source.lines[0].qty_per_unit, 333);
  assert.equal(source.lines[1].qty_per_unit, 2);
});

test("copy drops a line that scales below the storable precision — and NAMES it", () => {
  const source = storedRecipe({
    lines: [chickenLine(60, 1)],
  });
  // 1 g × 0.0004 = 0.0004 g → rounds to 0, which no recipe line
  // may hold; the copy says which line went instead of hiding it.
  const { lines, droppedZero } = copiedEditorLines(source, 0.0004, CHICKEN);
  assert.deepEqual(droppedZero, ["Chicken"]);
  // Nothing copied → the editor's resting blank line, as when a
  // dish has no recipe yet.
  assert.deepEqual(lines, editorLinesFromRecipe(undefined, CHICKEN));
});
