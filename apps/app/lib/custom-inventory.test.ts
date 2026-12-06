// @ts-nocheck
/**
 * Customizable ingredients & recipes (054) — the pure seams:
 *   - custom detail rows round-trip + validation,
 *   - ingredient custom fields (category / purchase unit pair rule),
 *   - purchase-unit conversion (packs → base units),
 *   - recipe cost incl. "Other" lines,
 *   - THE integrity proof: partitionRecipeLines hands the deduction
 *     hook exactly the ingredient lines — an Other-only recipe yields
 *     ZERO deduction lines (no stock movement can ever come from an
 *     Other line), and a pre-054 recipe (all kind='ingredient') yields
 *     its lines byte-identically, so sale/refund/COGS figures for
 *     existing data cannot move.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  convertRateInputValue,
  humanRateLabel,
  humanRateRupees,
  humanRateUnit,
  movementValueMilliPaisa,
  parseCustomDetails,
  parseCustomFields,
  productionOutputCosting,
  productionOutputRateUpdate,
  stockLevelValuePaisa,
  purchaseQtyToBase,
  rateToBaseMilliPaisa,
  rateUpdatedMessage,
  recipeCostPaisa,
  recipeLineCostPaisa,
  partitionRecipeLines,
  CUSTOM_UNIT_PRESETS,
} from "./inventory-custom.ts";

const CHICKEN = "11111111-1111-4111-8111-111111111111";
const BUN = "22222222-2222-4222-8222-222222222222";

/* ---------------- custom details ---------------- */

test("custom details round-trip: trimmed label+value rows survive", () => {
  const inRows = [
    { label: "  Brand ", value: " Shan  " },
    { label: "Storage", value: "Freezer" },
    { label: "Shelf life", value: "" },
  ];
  const out = parseCustomDetails(inRows);
  assert.deepEqual(out, [
    { label: "Brand", value: "Shan" },
    { label: "Storage", value: "Freezer" },
    { label: "Shelf life", value: "" },
  ]);
  // And back through JSON (the storage form) unchanged.
  assert.deepEqual(parseCustomDetails(JSON.parse(JSON.stringify(out))), out);
});

test("custom details: omitted/empty is an empty list, never an error", () => {
  assert.deepEqual(parseCustomDetails(undefined), []);
  assert.deepEqual(parseCustomDetails(null), []);
  assert.deepEqual(parseCustomDetails([]), []);
});

test("custom details: bad shapes are refused, not silently dropped", () => {
  assert.equal(parseCustomDetails("Brand"), null);
  assert.equal(parseCustomDetails([{ label: "", value: "x" }]), null);
  assert.equal(parseCustomDetails([{ label: "x" }]), null);
  assert.equal(parseCustomDetails([{ label: "x".repeat(61), value: "v" }]), null);
  assert.equal(parseCustomDetails([{ label: "x", value: "v".repeat(201) }]), null);
  assert.equal(
    parseCustomDetails(Array.from({ length: 11 }, (_, i) => ({ label: `L${i}`, value: "v" }))),
    null,
  );
});

/* ---------------- ingredient custom fields ---------------- */

test("custom category persists as a plain value (and clears on null/empty)", () => {
  const a = parseCustomFields({ category: "Frozen Meats" });
  assert.deepEqual(a.out, { category: "Frozen Meats" });
  const b = parseCustomFields({ category: null });
  assert.deepEqual(b.out, { category: null });
  // Absent on an edit = untouched (no key at all).
  assert.deepEqual(parseCustomFields({}).out, {});
  assert.ok("error" in parseCustomFields({ category: "x".repeat(61) }));
});

test("custom unit stored: purchase label + factor travel together", () => {
  const ok = parseCustomFields({ purchaseUnitLabel: "dabba", purchaseUnitQty: 5000 });
  assert.deepEqual(ok.out, { purchase_unit_label: "dabba", purchase_unit_qty: 5000 });
  // Half a pair is a client bug, refused loudly.
  assert.ok("error" in parseCustomFields({ purchaseUnitLabel: "tin" }));
  assert.ok("error" in parseCustomFields({ purchaseUnitQty: 400 }));
  assert.ok("error" in parseCustomFields({ purchaseUnitLabel: "tin", purchaseUnitQty: 0 }));
  // Clearing sends both as null.
  const clear = parseCustomFields({ purchaseUnitLabel: null, purchaseUnitQty: null });
  assert.deepEqual(clear.out, { purchase_unit_label: null, purchase_unit_qty: null });
});

test("purchase-unit conversion: packs become base units exactly", () => {
  assert.equal(purchaseQtyToBase(10, 400), 4000); // 10 tins × 400 g
  assert.equal(purchaseQtyToBase(2.5, 1000), 2500); // 2.5 × 1 kg in g
  assert.equal(purchaseQtyToBase(3, 12), 36); // 3 dozen pcs
  assert.equal(purchaseQtyToBase(1, 333.333), 333.333); // 3-decimal factor kept
});

test("unit presets carry the owner's pack vocabulary", () => {
  for (const u of ["kg", "g", "L", "ml", "pcs", "dozen", "packet", "tin", "bottle", "box"]) {
    assert.ok(CUSTOM_UNIT_PRESETS.includes(u), u);
  }
});

/* ---------------- recipe cost ---------------- */

test("Other line counts into recipe cost; free Other line costs 0", () => {
  const lines = [
    { kind: "ingredient", qty_per_unit: 150, cost_per_unit_paisa: 240 }, // chicken 150 g @ Rs 2.40/g
    { kind: "ingredient", qty_per_unit: 1, cost_per_unit_paisa: 6000 }, // bun
    { kind: "other", qty_per_unit: 1, cost_per_unit_paisa: 1500 }, // packaging Rs 15
    { kind: "other", qty_per_unit: 2, cost_per_unit_paisa: null }, // free garnish note
  ];
  assert.equal(recipeCostPaisa(lines), 150 * 240 + 6000 + 1500);
  assert.equal(recipeLineCostPaisa(0.5, 333), 167); // paisa rounding, same as movements
});

test("recipe cost of a pre-054 recipe is unchanged by the new math", () => {
  const old = [
    { kind: "ingredient", qty_per_unit: 110, cost_per_unit_paisa: 240 },
    { kind: "ingredient", qty_per_unit: 1, cost_per_unit_paisa: 6000 },
  ];
  assert.equal(recipeCostPaisa(old), 26400 + 6000);
});

/* ---------------- the deduction partition (integrity) ---------------- */

test("partition: pre-054 recipe lines pass through byte-identically", () => {
  const rows = [
    { kind: "ingredient", ingredient_id: CHICKEN, qty_per_unit: 150 },
    { kind: "ingredient", ingredient_id: BUN, qty_per_unit: 1 },
  ];
  const { ingredientLines, hasAnyLines } = partitionRecipeLines(rows);
  assert.equal(hasAnyLines, true);
  assert.deepEqual(ingredientLines, [
    { ingredient_id: CHICKEN, qty_per_unit: 150 },
    { ingredient_id: BUN, qty_per_unit: 1 },
  ]);
});

test("partition: Other lines produce NO deduction lines (no stock movement)", () => {
  const rows = [
    { kind: "ingredient", ingredient_id: CHICKEN, qty_per_unit: 150 },
    { kind: "other", ingredient_id: null, qty_per_unit: 1 },
    { kind: "other", ingredient_id: null, qty_per_unit: 2 },
  ];
  const { ingredientLines, hasAnyLines } = partitionRecipeLines(rows);
  assert.equal(hasAnyLines, true);
  // Exactly the one inventory line — the two Other lines vanish here,
  // which is the only door to stock_movements the sale path has.
  assert.deepEqual(ingredientLines, [{ ingredient_id: CHICKEN, qty_per_unit: 150 }]);
});

test("partition: an Other-only recipe is mapped but deducts nothing", () => {
  const rows = [{ kind: "other", ingredient_id: null, qty_per_unit: 1 }];
  const { ingredientLines, hasAnyLines } = partitionRecipeLines(rows);
  assert.equal(hasAnyLines, true); // mapped — no false "unmapped" flag
  assert.deepEqual(ingredientLines, []); // and zero deduction lines
});

test("partition: a recipe with no lines at all still reads as a coverage gap", () => {
  const { ingredientLines, hasAnyLines } = partitionRecipeLines([]);
  assert.equal(hasAnyLines, false);
  assert.deepEqual(ingredientLines, []);
});

test("partition: a stray row with no ingredient id can never deduct", () => {
  const rows = [{ kind: "ingredient", ingredient_id: null, qty_per_unit: 5 }];
  assert.deepEqual(partitionRecipeLines(rows).ingredientLines, []);
});

/* ---------------- custom fields end to end ---------------- */

test("custom fields: details+category+unit save together in one payload", () => {
  const r = parseCustomFields({
    category: "Sauces",
    purchaseUnitLabel: "bottle",
    purchaseUnitQty: 750,
    customDetails: [{ label: "Brand", value: "Mitchell's" }],
  });
  assert.equal(r.out.category, "Sauces");
  assert.equal(r.out.purchase_unit_label, "bottle");
  assert.equal(r.out.purchase_unit_qty, 750);
  assert.deepEqual(JSON.parse(r.out.custom_details), [
    { label: "Brand", value: "Mitchell's" },
  ]);
  assert.ok("error" in parseCustomFields({ customDetails: [{ label: "", value: "x" }] }));
});

/* ---------------- finalize-path valuation at exact rates (070) ----------------
 * movementValueMilliPaisa is the arithmetic lib/inventory.ts's
 * movementValuePaisaFromMilli runs: the pay hook (till pay, offline
 * sync, staff self-orders — all one funnel) aggregates an order's
 * consumption per ingredient and values the ONE movement per
 * ingredient, so COGS inherits exactly these figures. */

test("finalize valuation: a deduction at a fractional rate is exact (chicken Rs 495/kg)", () => {
  // 150 g at 49,500 milli = Rs 74.25 — not the Rs 75.00 the pre-070
  // rounded rate (50 paisa/g) produced for the same deduction.
  assert.equal(movementValueMilliPaisa(-150, 49500), -7425);
  // Aggregation rounds ONCE, at the movement: 3 servings of a 100 g
  // line at 53,125 milli deduct as ONE 300 g movement —
  // round(300 × 53.125) = 15,938 — NOT 3 × round(100 × 53.125) =
  // 3 × 5,313 = 15,939 (the per-serving figure it must never be).
  assert.equal(movementValueMilliPaisa(-300, 53125), -15938);
  assert.equal(3 * Math.round((100 * 53125) / 1000), 15939);
  // The purchase/stock side signs the same way: 10 kg of chicken at
  // Rs 495/kg on hand is worth exactly Rs 4,950 (the stock-value
  // display's figure), and a zero movement is worth zero.
  assert.equal(movementValueMilliPaisa(10000, 49500), 495000);
  assert.equal(movementValueMilliPaisa(0, 49500), 0);
  assert.equal(movementValueMilliPaisa(-250, 127500), -31875); // mutton 1,275/kg × 250 g = Rs 318.75
});

/* ---------------- human-unit rates (Ease Pack, Oct 21, 2026) ----
 * The owner's words: "chicken 1kg 490 ka h — 1kg ka kya rate h or
 * kasy update kru". Rates are SPOKEN per kg / L / pc, never per
 * gram; storage stays milli-paisa per base unit underneath. */

test("human rate unit: weight per kg, volume per L, pieces per pc", () => {
  assert.deepEqual(humanRateUnit("g"), { label: "kg", baseUnits: 1000 });
  assert.deepEqual(humanRateUnit("ml"), { label: "L", baseUnits: 1000 });
  assert.deepEqual(humanRateUnit("pcs"), { label: "pc", baseUnits: 1 });
});

test("human rate display: 57 paisa/g reads Rs 570 / kg", () => {
  // The standing KKR example: cost_rate_milli_paisa 57,000 per g.
  assert.equal(humanRateRupees(57000, "g"), 570);
  assert.equal(humanRateLabel(57000, "g"), "Rs 570 / kg");
  assert.equal(humanRateLabel(49500, "g"), "Rs 495 / kg");
  assert.equal(humanRateLabel(49550, "g"), "Rs 495.5 / kg");
  // Liquids: 250 paisa/ml = 250,000 milli → Rs 2,500 per L.
  assert.equal(humanRateLabel(250000, "ml"), "Rs 2500 / L");
  // Pieces: 1,250 paisa/pc = 1,250,000 milli → Rs 12.50 per pc;
  // a Rs 1,250/pc rate is 125,000,000 milli.
  assert.equal(humanRateLabel(1250000, "pcs"), "Rs 12.5 / pc");
  assert.equal(humanRateLabel(125000000, "pcs"), "Rs 1250 / pc");
});

test("human rate entry: 490 per kg and 0.49 per g store the SAME milli rate", () => {
  // The acceptance pair from the owner's example — both spellings of
  // "chicken Rs 490/kg" land on exactly 49,000 milli-paisa per g.
  assert.equal(rateToBaseMilliPaisa(490, humanRateUnit("g").baseUnits), 49000);
  assert.equal(rateToBaseMilliPaisa(0.49, 1), 49000);
  // And the Rs 495/kg the rate system already pins stays exact too.
  assert.equal(rateToBaseMilliPaisa(495, 1000), 49500);
  // Read-back is lossless: what was typed per kg is what shows per kg.
  assert.equal(humanRateRupees(rateToBaseMilliPaisa(490, 1000), "g"), 490);
});

/* ---------------- inline rate editor (Oct 21, 2026) ------------
 * The ✎ editor on the row: its toggle converts the typed number
 * without changing its meaning, and its confirmation names the new
 * rate in human units — the exact copy the row shows after a save. */

test("rate toggle conversion: the number changes, the rate does not", () => {
  assert.equal(convertRateInputValue(490, 1000, 1), 0.49); // per kg → per g
  assert.equal(convertRateInputValue(0.49, 1, 1000), 490); // per g → per kg
  assert.equal(convertRateInputValue(2500, 1000, 1), 2.5); // per L → per ml
  assert.equal(convertRateInputValue(12.5, 1, 1), 12.5); // pcs: no-op
  // Both directions land on the same stored milli rate.
  assert.equal(
    rateToBaseMilliPaisa(convertRateInputValue(490, 1000, 1), 1),
    rateToBaseMilliPaisa(490, 1000),
  );
});

test("rate updated message: names the new rate and says recipes follow", () => {
  assert.equal(
    rateUpdatedMessage(52000, "g"),
    "Rate updated to Rs 520 / kg — all recipes now use this rate.",
  );
  assert.equal(
    rateUpdatedMessage(49000, "g"),
    "Rate updated to Rs 490 / kg — all recipes now use this rate.",
  );
  assert.equal(
    rateUpdatedMessage(250000, "ml"),
    "Rate updated to Rs 2500 / L — all recipes now use this rate.",
  );
  assert.equal(
    rateUpdatedMessage(1250000, "pcs"),
    "Rate updated to Rs 12.5 / pc — all recipes now use this rate.",
  );
});

/* ------------- production output costing (audit fix) ------------- */

test("production costing: the audit batch conserves value exactly (400 g → 300 g @ Rs 49/g)", () => {
  // §02 I-1's exact repro: input 400 g at milli 49000 (49 paisa/g),
  // output 300 g. The old rule valued the output at
  // 300 × round(19600/300) = 300 × 65 = 19,500 — 100 paisa lost.
  const c = productionOutputCosting([{ need: 400, milli: 49000 }], 300);
  assert.equal(c.totalInputMilliPaisa, 19_600_000);
  assert.equal(c.totalInputCostPaisa, 19_600);
  assert.equal(c.outputValuePaisa, 19_600); // in == out, exactly
  assert.equal(c.outputUnitMilliPaisa, 65_333); // 19,600,000 / 300, rounded once
  assert.equal(c.outputUnitCostPaisa, 65); // the integer shadow, as before
});

test("production costing: multi-line batch — output value == the sum of the out movements", () => {
  // 200 g @ 49,500 milli (Rs 495/kg chicken) + 30 ml @ 3,000 milli.
  const lines = [
    { need: 200, milli: 49500 },
    { need: 30, milli: 3000 },
  ];
  const c = productionOutputCosting(lines, 150);
  const outSum = lines.reduce(
    (a, l) => a + Math.abs(movementValueMilliPaisa(-l.need, l.milli)),
    0,
  );
  assert.equal(c.totalInputCostPaisa, outSum);
  assert.equal(c.outputValuePaisa, outSum);
  assert.equal(c.totalInputMilliPaisa, 200 * 49500 + 30 * 3000);
});

test("production costing: fractional rates keep the milli total exact", () => {
  // 3 lines of 333 g at 100 milli (0.1 paisa/g): each line's paisa
  // value rounds to 33; the milli total is exact at 99,900.
  const c = productionOutputCosting(
    [
      { need: 333, milli: 100 },
      { need: 333, milli: 100 },
      { need: 333, milli: 100 },
    ],
    999,
  );
  assert.equal(c.totalInputMilliPaisa, 99_900);
  assert.equal(c.totalInputCostPaisa, 99);
  assert.equal(c.outputValuePaisa, 99);
  // Zero output quantity never divides by zero.
  assert.equal(productionOutputCosting([{ need: 10, milli: 1000 }], 0).outputUnitMilliPaisa, 0);
});

test("production rate stamp: uncosted output gets the run's exact milli rate, never a set rate", () => {
  // §B8 re-check: 400 g @ 49,000 milli in, 300 g out. The run's exact
  // output rate is 65,333 milli (19,600,000 / 300); the integer shadow
  // is 65. The stamp carries both, scoped to this tenant + ingredient,
  // and guarded so it only fires while the standing rate is 0/NULL.
  const q = productionOutputRateUpdate(
    65,
    65_333,
    "9205299c-3202-44f5-9838-2011f2fab0af",
    "c2fa9056-582a-4dca-8d17-a4e7028e3728",
  );
  assert.deepEqual(q.params, [
    65,
    65_333,
    "9205299c-3202-44f5-9838-2011f2fab0af",
    "c2fa9056-582a-4dca-8d17-a4e7028e3728",
  ]);
  assert.match(q.text, /UPDATE ingredients/);
  assert.match(q.text, /cost_rate_milli_paisa = \$2/);
  assert.match(q.text, /cost_rate_milli_paisa IS NULL OR cost_rate_milli_paisa = 0/);
  // The stamp's inputs come from the costing above — one story.
  const c = productionOutputCosting([{ need: 400, milli: 49000 }], 300);
  assert.equal(c.outputUnitMilliPaisa, 65_333);
  assert.equal(c.outputUnitCostPaisa, 65);
});

/* ------------- stock-level value, produced stock (FAIL-3) ------------- */

test("levels value: produced stock at 1800 g equals the movement-derived value, to the paisa", () => {
  // FAIL-3's exact repro (re-audit v2 Pass 2, recipe AUDIT-T2-Marination,
  // 1 batch, run 469e393b): input 400 g @ 49 paisa/g (milli 49000) in,
  // output 300 g. The run's exact rate is 19,600,000 / 300 = 65,333.33…
  // milli, stored as 65,333; the ledger carries +19,600 per batch.
  const costing = productionOutputCosting([{ need: 400, milli: 49000 }], 300);
  assert.equal(costing.outputUnitMilliPaisa, 65_333);
  assert.equal(costing.outputValuePaisa, 19_600);
  // Before the fix the levels view read qty × milli: at 1,800 g
  // (5 batches on hand + this run) round(1800 × 65333 / 1000) = 117,599
  // — 1 paisa below the ledger's 6 × 19,600 = 117,600.
  assert.equal(movementValueMilliPaisa(1800, 65_333), 117_599);
  // After the fix the produced ingredient is valued from the ledger.
  assert.equal(
    stockLevelValuePaisa({
      qty: 1800,
      costRateMilliPaisa: 65_333,
      movementValuePaisaSum: 117_600,
      isProductionOutput: true,
    }),
    117_600,
  );
  // Run 2 (4ec0c40d): 2,100 g on hand, 7 × 19,600 — also exact now.
  assert.equal(
    stockLevelValuePaisa({
      qty: 2100,
      costRateMilliPaisa: 65_333,
      movementValuePaisaSum: 137_200,
      isProductionOutput: true,
    }),
    137_200,
  );
  // And the original Rs-0 defect stays fixed: 1,500 g reads Rs 980.00.
  assert.equal(
    stockLevelValuePaisa({
      qty: 1500,
      costRateMilliPaisa: 65_333,
      movementValuePaisaSum: 98_000,
      isProductionOutput: true,
    }),
    98_000,
  );
});

test("levels value: one production run conserves value in the levels view (in == out)", () => {
  // Run 469e393b's own deltas: output levels +19,600, input levels
  // −19,600 (400 g @ 49 paisa/g) — net 0, the audit's criterion.
  const outBefore = stockLevelValuePaisa({
    qty: 1500, costRateMilliPaisa: 65_333,
    movementValuePaisaSum: 98_000, isProductionOutput: true,
  });
  const outAfter = stockLevelValuePaisa({
    qty: 1800, costRateMilliPaisa: 65_333,
    movementValuePaisaSum: 117_600, isProductionOutput: true,
  });
  assert.equal(outAfter - outBefore, 19_600);
  const inAfter = movementValueMilliPaisa(-400, 49_000);
  assert.equal(inAfter, -19_600);
  assert.equal(outAfter - outBefore + inAfter, 0);
});

test("levels value: non-produced stock still values at the standing rate", () => {
  // The fix is scoped to production outputs only: purchased stock keeps
  // the qty × exact-rate rule (10 kg chicken @ Rs 495/kg == Rs 4,950),
  // and the movement sum is ignored for it.
  assert.equal(
    stockLevelValuePaisa({
      qty: 10_000, costRateMilliPaisa: 49_500,
      movementValuePaisaSum: 999_999, isProductionOutput: false,
    }),
    495_000,
  );
  // Zero qty carries no value even when the ledger holds a residual.
  assert.equal(
    stockLevelValuePaisa({
      qty: 0, costRateMilliPaisa: 65_333,
      movementValuePaisaSum: 1, isProductionOutput: true,
    }),
    0,
  );
});
