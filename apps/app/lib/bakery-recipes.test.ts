// Unit tests for the bakery recipe / BOM pure rules
// (lib/bakery-recipes.ts, 148, Phase B/D4, spec §4.2). Run:
// npm test lib/bakery-recipes.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseRecipeBody,
  parseRecipePatch,
  recipeCostPreview,
  requiredIngredients,
  scaleLineQty,
  scaleRecipeLines,
  trueRecipeCost,
} from "./bakery-recipes.ts";

const MAIDA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CHEENI = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const YEAST = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const BREAD = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

function body(over: Record<string, unknown> = {}) {
  return {
    name: "Milk Bread",
    finishedProductId: BREAD,
    yieldQty: 20,
    yieldUnit: "piece",
    lines: [
      { ingredientProductId: MAIDA, qtyPerYield: 16, unit: "kg" },
      { ingredientProductId: CHEENI, qtyPerYield: 2, unit: "kg" },
      { ingredientProductId: YEAST, qtyPerYield: 0.4, unit: "kg", isOptional: true },
    ],
    ...over,
  };
}

test("parseRecipeBody accepts a recipe with mandatory + optional lines", () => {
  const parsed = parseRecipeBody(body());
  assert.ok(!("error" in parsed));
  if ("error" in parsed) return;
  assert.equal(parsed.recipe.name, "Milk Bread");
  assert.equal(parsed.recipe.yieldQty, 20);
  assert.equal(parsed.recipe.lines.length, 3);
  assert.equal(parsed.recipe.lines[2].isOptional, true);
  assert.equal(parsed.recipe.isActive, true);
});

test("parseRecipeBody refuses an empty line list and a duplicate ingredient", () => {
  assert.ok("error" in parseRecipeBody(body({ lines: [] })));
  assert.ok(
    "error" in
      parseRecipeBody(
        body({
          lines: [
            { ingredientProductId: MAIDA, qtyPerYield: 1 },
            { ingredientProductId: MAIDA, qtyPerYield: 2 },
          ],
        }),
      ),
  );
});

test("parseRecipeBody refuses a bad yield and a bad line quantity", () => {
  assert.ok("error" in parseRecipeBody(body({ yieldQty: 0 })));
  assert.ok(
    "error" in
      parseRecipeBody(
        body({ lines: [{ ingredientProductId: MAIDA, qtyPerYield: 0 }] }),
      ),
  );
});

test("parseRecipePatch is partial and replaces lines whole", () => {
  const parsed = parseRecipePatch({
    notes: "Extra soft",
    lines: [{ ingredientProductId: MAIDA, qtyPerYield: 15, unit: "kg" }],
  });
  assert.ok(!("error" in parsed));
  if ("error" in parsed) return;
  assert.equal(parsed.patch.notes, "Extra soft");
  assert.equal(parsed.patch.lines?.length, 1);
  assert.equal(parsed.patch.name, undefined);
  assert.ok("error" in parseRecipePatch({ yieldQty: -1 }));
});

test("recipeCostPreview sums qty x FEFO cost, optional lines included", () => {
  // Maida 16 kg @ Rs 90/kg = 144000, cheeni 2 @ Rs 120 = 24000,
  // yeast 0.4 @ Rs 500 = 20000 → total 188000 for 20 pcs = 9400/pc.
  const preview = recipeCostPreview(
    [
      { ingredientProductId: MAIDA, qtyPerYield: 16, unit: "kg", isOptional: false },
      { ingredientProductId: CHEENI, qtyPerYield: 2, unit: "kg", isOptional: false },
      { ingredientProductId: YEAST, qtyPerYield: 0.4, unit: "kg", isOptional: true },
    ],
    new Map([
      [MAIDA, 9000],
      [CHEENI, 12000],
      [YEAST, 50000],
    ]),
    20,
  );
  assert.equal(preview.totalCostPaisa, 188000);
  assert.equal(preview.perUnitCostPaisa, 9400);
});

test("recipeCostPreview is null (never a silent zero) when a cost is unknown", () => {
  const preview = recipeCostPreview(
    [{ ingredientProductId: MAIDA, qtyPerYield: 16, unit: "kg", isOptional: false }],
    new Map([[MAIDA, null]]),
    20,
  );
  assert.equal(preview.totalCostPaisa, null);
  assert.equal(preview.perUnitCostPaisa, null);
  assert.equal(preview.lines[0].lineCostPaisa, null);
});

test("scaleLineQty scales per-yield quantities to the planned quantity", () => {
  assert.equal(scaleLineQty(16, 20, 20), 16);
  assert.equal(scaleLineQty(16, 10, 20), 8);
  assert.equal(scaleLineQty(0.4, 25, 20), 0.5);
});

test("requiredIngredients covers planned qty and skips optional lines", () => {
  const required = requiredIngredients(
    [
      { ingredientProductId: MAIDA, qtyPerYield: 16, unit: "kg", isOptional: false },
      { ingredientProductId: YEAST, qtyPerYield: 0.4, unit: "kg", isOptional: true },
    ],
    20,
    20,
  );
  assert.deepEqual(required, [{ ingredientProductId: MAIDA, requiredQty: 16 }]);
});

// --- P1 (164): true cost + scaling ---------------------------------------

test("trueRecipeCost adds labour + packaging + overhead on top of ingredients", () => {
  // PRD-1-like numbers: ingredients Rs 1,720; 30 karigar minutes at
  // Rs 500/hour = Rs 250; packaging Rs 50; overhead 10% of
  // (172000 + 25000 + 5000) = Rs 202 → total Rs 2,222; per unit (20) Rs 111.10.
  const cost = trueRecipeCost({
    ingredientCostPaisa: 172000,
    labourMinutes: 30,
    labourRatePaisaPerHour: 50000,
    packagingCostPaisa: 5000,
    overheadPercent: 10,
    yieldQty: 20,
  });
  assert.equal(cost.labourCostPaisa, 25000);
  assert.equal(cost.packagingCostPaisa, 5000);
  assert.equal(cost.overheadCostPaisa, 20200);
  assert.equal(cost.totalCostPaisa, 222200);
  assert.equal(cost.perUnitCostPaisa, 11110);
});

test("trueRecipeCost is null (never a silent zero) when an ingredient cost is unknown", () => {
  const cost = trueRecipeCost({
    ingredientCostPaisa: null,
    labourMinutes: 30,
    labourRatePaisaPerHour: 50000,
    packagingCostPaisa: 5000,
    overheadPercent: 10,
    yieldQty: 20,
  });
  assert.equal(cost.totalCostPaisa, null);
  assert.equal(cost.perUnitCostPaisa, null);
  // The known parts are still computed, so the screen can show them.
  assert.equal(cost.labourCostPaisa, 25000);
});

test("trueRecipeCost with no labour, packaging or overhead is just the ingredients", () => {
  const cost = trueRecipeCost({
    ingredientCostPaisa: 172000,
    labourMinutes: 0,
    labourRatePaisaPerHour: 0,
    packagingCostPaisa: 0,
    overheadPercent: 0,
    yieldQty: 20,
  });
  assert.equal(cost.totalCostPaisa, 172000);
  assert.equal(cost.perUnitCostPaisa, 8600);
});

test("scaleRecipeLines recalculates every line for the target quantity", () => {
  const scaled = scaleRecipeLines(
    [
      { ingredientProductId: MAIDA, qtyPerYield: 16, unit: "kg", isOptional: false },
      { ingredientProductId: YEAST, qtyPerYield: 0.4, unit: "kg", isOptional: true },
    ],
    10,
    20,
  );
  assert.equal(scaled[0].scaledQty, 8);
  assert.equal(scaled[1].scaledQty, 0.2);
  // Scaling to the full yield is the identity.
  assert.equal(scaleRecipeLines(
    [{ ingredientProductId: MAIDA, qtyPerYield: 16, unit: "kg", isOptional: false }],
    20,
    20,
  )[0].scaledQty, 16);
});

test("parseRecipeBody accepts labour minutes + packaging cost, refuses a negative labour time", () => {
  const parsed = parseRecipeBody(body({ labourMinutes: 30, packagingCostPaisa: 5000 }));
  assert.ok(!("error" in parsed));
  if (!("error" in parsed)) {
    assert.equal(parsed.recipe.labourMinutes, 30);
    assert.equal(parsed.recipe.packagingCostPaisa, 5000);
  }
  assert.ok("error" in parseRecipeBody(body({ labourMinutes: -5 })));
  assert.ok("error" in parseRecipeBody(body({ packagingCostPaisa: 12.5 })));
  // The old body without the new fields still parses (defaults 0).
  const old = parseRecipeBody(body());
  assert.ok(!("error" in old));
  if (!("error" in old)) {
    assert.equal(old.recipe.labourMinutes, 0);
    assert.equal(old.recipe.packagingCostPaisa, 0);
  }
});

test("parseRecipePatch accepts the true-cost fields alone", () => {
  const parsed = parseRecipePatch({ labourMinutes: 45, packagingCostPaisa: 7500 });
  assert.ok(!("error" in parsed));
  if (!("error" in parsed)) {
    assert.equal(parsed.patch.labourMinutes, 45);
    assert.equal(parsed.patch.packagingCostPaisa, 7500);
  }
});

test("parseRecipeBody accepts a department id, null, or absent (169)", () => {
  const DEPT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const withDept = parseRecipeBody(body({ departmentId: DEPT }));
  assert.ok(!("error" in withDept));
  if (!("error" in withDept)) assert.equal(withDept.recipe.departmentId, DEPT);
  const noDept = parseRecipeBody(body({ departmentId: null }));
  assert.ok(!("error" in noDept));
  if (!("error" in noDept)) assert.equal(noDept.recipe.departmentId, null);
  const absent = parseRecipeBody(body());
  assert.ok(!("error" in absent));
  if (!("error" in absent)) assert.equal(absent.recipe.departmentId, undefined);
  assert.ok("error" in parseRecipeBody(body({ departmentId: "not-a-uuid" })));
});

test("parseRecipePatch accepts a department move or clear (169)", () => {
  const DEPT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const moved = parseRecipePatch({ departmentId: DEPT });
  assert.ok(!("error" in moved));
  if (!("error" in moved)) assert.equal(moved.patch.departmentId, DEPT);
  const cleared = parseRecipePatch({ departmentId: null });
  assert.ok(!("error" in cleared));
  if (!("error" in cleared)) assert.equal(cleared.patch.departmentId, null);
  assert.ok("error" in parseRecipePatch({ departmentId: "not-a-uuid" }));
});
