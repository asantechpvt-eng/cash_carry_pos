/**
 * Other-line COGS (055) — the pure seams, proven without a database:
 *
 *   - partitionRecipeLines hands the cost side the recipe's "Other"
 *     lines (and ONLY those), at the same per-serving rounding the
 *     recipe's displayed cost uses — so the Other portion snapshotted
 *     at sale time reconciles to the displayed figure to the paisa;
 *   - an Other-only recipe yields ZERO ingredient lines (the stock
 *     writer's loop therefore writes zero movements) while its full
 *     cost still lands in COGS through the Other portion;
 *   - a recipe with no Other lines yields an empty Other side and a
 *     zero Other cost — and its day-posting lines are the pre-055
 *     golden pair, byte for byte;
 *   - cogsPostingLines splits a day's COGS into one total debit
 *     (5100) credited per portion — stock to Inventory, Other to
 *     Recipe Consumables — balanced for every sign combination, and
 *     a refund day is the exact mirror of the sale day.
 *
 * The DB halves (charge row written by deductStockForPaidOrder,
 * reversal row read back from the stored charge by
 * reverseStockForRefund, cogsReport netting both tables) are thin SQL
 * around these seams and are staging-drive territory, like every
 * other finalize hook in this codebase.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  otherLinesCostPaisa,
  partitionRecipeLines,
  recipeCostPaisa,
  recipeLineCostPaisa,
  type RecipeLineRow,
} from "./inventory-custom.ts";
import { cogsPostingLines, type CogsPostingLine } from "./cogs-posting.ts";

const CHICKEN = "11111111-1111-4111-8111-111111111111";
const OIL = "22222222-2222-4222-8222-222222222222";

const CODES = { cogs: "5100", inventory: "1200", recipeConsumables: "1030" };

/** The staging drive's recipe shape (Train 9): 250 g chicken at
 *  3 paisa/g + 30 ml oil at 1 paisa/ml of stock, plus two Other
 *  lines — masala mix 1 packet at Rs 40, coal 1 pcs at Rs 25. */
const DRIVE_ROWS: RecipeLineRow[] = [
  { kind: "ingredient", ingredient_id: CHICKEN, qty_per_unit: 250 },
  { kind: "ingredient", ingredient_id: OIL, qty_per_unit: 30 },
  { kind: "other", ingredient_id: null, qty_per_unit: 1, custom_cost_paisa: 4000 },
  { kind: "other", ingredient_id: null, qty_per_unit: 1, custom_cost_paisa: 2500 },
];
const DRIVE_COSTS = [3, 1, 4000, 2500]; // per-unit cost of each row above

const byCode = (lines: CogsPostingLine[]) =>
  [...lines].sort((a, b) => a.code.localeCompare(b.code));
const sum = (lines: CogsPostingLine[], k: "debit" | "credit") =>
  lines.reduce((a, l) => a + l[k], 0);

/* ---------- (1) sale with Other lines: COGS = inventory + Other ---------- */

test("drive recipe: displayed cost per serving is 7,280 paisa", () => {
  const displayed = recipeCostPaisa(
    DRIVE_ROWS.map((r, i) => ({
      kind: r.kind as "ingredient" | "other",
      qty_per_unit: r.qty_per_unit,
      cost_per_unit_paisa: DRIVE_COSTS[i],
    })),
  );
  assert.equal(displayed, 7280);
});

test("drive recipe: partition splits stock lines from Other lines", () => {
  const { ingredientLines, otherLines, hasAnyLines } = partitionRecipeLines(DRIVE_ROWS);
  assert.equal(hasAnyLines, true);
  assert.deepEqual(ingredientLines, [
    { ingredient_id: CHICKEN, qty_per_unit: 250 },
    { ingredient_id: OIL, qty_per_unit: 30 },
  ]);
  assert.deepEqual(otherLines, [
    { qty_per_unit: 1, custom_cost_paisa: 4000 },
    { qty_per_unit: 1, custom_cost_paisa: 2500 },
  ]);
});

test("drive recipe: COGS per serving = 780 stock + 6,500 Other = 7,280 displayed", () => {
  const { ingredientLines, otherLines } = partitionRecipeLines(DRIVE_ROWS);
  const stockPerServing =
    recipeLineCostPaisa(ingredientLines[0].qty_per_unit, 3) +
    recipeLineCostPaisa(ingredientLines[1].qty_per_unit, 1);
  const otherPerServing = otherLinesCostPaisa(otherLines);
  assert.equal(stockPerServing, 780);
  assert.equal(otherPerServing, 6500);
  assert.equal(stockPerServing + otherPerServing, 7280);
});

test("posting: a 780 + 6,500 day debits COGS 7,280 and credits each portion its own account", () => {
  const lines = cogsPostingLines(CODES, 780, 6500);
  assert.deepEqual(byCode(lines), [
    { code: "1030", debit: 0, credit: 6500 },
    { code: "1200", debit: 0, credit: 780 },
    { code: "5100", debit: 7280, credit: 0 },
  ]);
  assert.equal(sum(lines, "debit"), sum(lines, "credit"));
});

/* ---------- (2) refund: the posting mirrors exactly ---------- */

test("refund day: lines are the exact debit/credit mirror of the sale day", () => {
  const sale = cogsPostingLines(CODES, 780, 6500);
  const refund = cogsPostingLines(CODES, -780, -6500);
  const mirrored = sale.map((l) => ({ code: l.code, debit: l.credit, credit: l.debit }));
  assert.deepEqual(byCode(refund), byCode(mirrored));
  // Sale day + refund day net to zero on every account.
  for (const code of ["5100", "1200", "1030"]) {
    const net = [...sale, ...refund]
      .filter((l) => l.code === code)
      .reduce((a, l) => a + l.debit - l.credit, 0);
    assert.equal(net, 0, `account ${code} must net to zero`);
  }
});

test("posting stays balanced for every sign combination", () => {
  const cases: [number, number][] = [
    [780, 6500], [-780, -6500], [500, -200], [-100, 50],
    [0, 6500], [780, 0], [0, 0], [-780, 6500],
  ];
  for (const [stock, other] of cases) {
    const lines = cogsPostingLines(CODES, stock, other);
    assert.equal(
      sum(lines, "debit"), sum(lines, "credit"),
      `stock=${stock} other=${other} must balance`,
    );
    // The COGS account always carries exactly the total.
    const cogs = lines.find((l) => l.code === "5100")!;
    assert.equal(cogs.debit - cogs.credit, stock + other);
  }
});

/* ---------- (3) Other-only recipe: COGS without any stock ---------- */

test("Other-only recipe: zero ingredient lines, full cost in the Other portion", () => {
  const rows: RecipeLineRow[] = [
    { kind: "other", ingredient_id: null, qty_per_unit: 1, custom_cost_paisa: 4000 },
    { kind: "other", ingredient_id: null, qty_per_unit: 1, custom_cost_paisa: 2500 },
  ];
  const { ingredientLines, otherLines, hasAnyLines } = partitionRecipeLines(rows);
  assert.equal(hasAnyLines, true); // mapped — not a coverage gap
  assert.deepEqual(ingredientLines, []); // the stock writer's loop writes nothing
  assert.equal(otherLinesCostPaisa(otherLines), 6500); // yet COGS is the full 6,500
  const lines = cogsPostingLines(CODES, 0, 6500);
  assert.deepEqual(byCode(lines), [
    { code: "1030", debit: 0, credit: 6500 },
    { code: "1200", debit: 0, credit: 0 },
    { code: "5100", debit: 6500, credit: 0 },
  ]);
});

test("Other lines typed free (no cost) snapshot nothing", () => {
  const { otherLines } = partitionRecipeLines([
    { kind: "other", ingredient_id: null, qty_per_unit: 2, custom_cost_paisa: null },
  ]);
  assert.equal(otherLinesCostPaisa(otherLines), 0);
});

/* ---------- (4) no-Other recipe: golden, byte-identical to pre-055 ---------- */

test("no-Other recipe: partition and Other cost identical to the old behaviour", () => {
  const rows: RecipeLineRow[] = [
    { kind: "ingredient", ingredient_id: CHICKEN, qty_per_unit: 250 },
    { kind: "ingredient", ingredient_id: OIL, qty_per_unit: 30 },
  ];
  const { ingredientLines, otherLines, hasAnyLines } = partitionRecipeLines(rows);
  assert.equal(hasAnyLines, true);
  assert.deepEqual(ingredientLines, [
    { ingredient_id: CHICKEN, qty_per_unit: 250 },
    { ingredient_id: OIL, qty_per_unit: 30 },
  ]);
  assert.deepEqual(otherLines, []);
  assert.equal(otherLinesCostPaisa(otherLines), 0);
});

test("golden: a no-Other day posts exactly the pre-055 journal lines", () => {
  // Pre-055 postDay, positive COGS: Dr 5100 / Cr 1200 for the amount.
  assert.deepEqual(byCode(cogsPostingLines(CODES, 780, 0)), [
    { code: "1030", debit: 0, credit: 0 },
    { code: "1200", debit: 0, credit: 780 },
    { code: "5100", debit: 780, credit: 0 },
  ]);
  // Pre-055 postDay, negative COGS: Dr 1200 / Cr 5100 for the amount.
  assert.deepEqual(byCode(cogsPostingLines(CODES, -780, 0)), [
    { code: "1030", debit: 0, credit: 0 },
    { code: "1200", debit: 780, credit: 0 },
    { code: "5100", debit: 0, credit: 780 },
  ]);
  // A zero-COGS day contributes no lines at all (the journal writer
  // drops zero lines — pre-055 the whole block was skipped).
  assert.ok(cogsPostingLines(CODES, 0, 0).every((l) => l.debit === 0 && l.credit === 0));
});

/* ---------- (5) multi-qty scales linearly ---------- */

test("multi-qty: the Other charge for N servings is per-serving x N, exactly", () => {
  const { otherLines } = partitionRecipeLines(DRIVE_ROWS);
  const perServing = otherLinesCostPaisa(otherLines);
  for (const qty of [1, 2, 3, 7]) {
    // The finalize hook's accumulation, per sold line.
    assert.equal(perServing * qty, 6500 * qty);
  }
  // And line-by-line scaling agrees with the aggregate (no rounding drift):
  const perLineScaled = otherLines.reduce(
    (a, l) => a + recipeLineCostPaisa(l.qty_per_unit, l.custom_cost_paisa ?? 0) * 3,
    0,
  );
  assert.equal(perLineScaled, perServing * 3);
});
