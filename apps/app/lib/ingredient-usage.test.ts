// Unit tests for the Ingredient usage card helpers
// (lib/ingredient-usage.ts). Run: node --test lib/ingredient-usage.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatUsageQty,
  usageDisplayRows,
  usageTotals,
  type IngredientUsageRow,
} from "./ingredient-usage.ts";

function row(
  name: string,
  qty_used: number,
  value_paisa: number,
  unit = "g",
): IngredientUsageRow {
  return { ingredient_id: name, ingredient_name: name, unit, qty_used, value_paisa };
}

/* ---- formatUsageQty: one rule per unit kind ---- */

test("kg quantities scale from base grams", () => {
  assert.equal(formatUsageQty(1500, "kg"), "1.5 kg");
  assert.equal(formatUsageQty(1000, "kg"), "1 kg");
  assert.equal(formatUsageQty(1250, "kg"), "1.25 kg");
});

test("g quantities stay in grams", () => {
  assert.equal(formatUsageQty(250, "g"), "250 g");
  assert.equal(formatUsageQty(250.5, "g"), "250.5 g");
  assert.equal(formatUsageQty(0, "g"), "0 g");
});

test("litre quantities scale from base millilitres, ml stays ml", () => {
  assert.equal(formatUsageQty(2000, "l"), "2 l");
  assert.equal(formatUsageQty(2750, "l"), "2.75 l");
  assert.equal(formatUsageQty(750, "ml"), "750 ml");
});

test("pieces stay pieces", () => {
  assert.equal(formatUsageQty(3, "pcs"), "3 pcs");
  assert.equal(formatUsageQty(24, "pcs"), "24 pcs");
});

/* ---- usageDisplayRows: filter + stable value sort ---- */

test("only ingredients with usage in the period are shown", () => {
  const rows = [row("Chicken", 500, 30000), row("Rice", 0, 0), row("Oil", 100, 5000)];
  assert.deepEqual(
    usageDisplayRows(rows).map((r) => r.ingredient_name),
    ["Chicken", "Oil"],
  );
});

test("a fully refunded ingredient (net zero or negative) is not usage", () => {
  const rows = [row("Chicken", 0, 0), row("Mutton", -200, -40000), row("Rice", 300, 9000)];
  assert.deepEqual(
    usageDisplayRows(rows).map((r) => r.ingredient_name),
    ["Rice"],
  );
});

test("used quantity with zero value still shows (zero-cost ingredient)", () => {
  const rows = [row("Salt", 50, 0), row("Chicken", 500, 30000)];
  assert.deepEqual(
    usageDisplayRows(rows).map((r) => r.ingredient_name),
    ["Chicken", "Salt"],
  );
});

test("rows sort by value descending", () => {
  const rows = [row("Oil", 100, 5000), row("Chicken", 500, 30000), row("Rice", 900, 12000)];
  assert.deepEqual(
    usageDisplayRows(rows).map((r) => r.ingredient_name),
    ["Chicken", "Rice", "Oil"],
  );
});

test("equal values keep the report's order (stable sort)", () => {
  const rows = [row("B", 100, 7000), row("A", 100, 7000), row("C", 100, 7000)];
  assert.deepEqual(
    usageDisplayRows(rows).map((r) => r.ingredient_name),
    ["B", "A", "C"],
  );
});

test("the input array is not mutated", () => {
  const rows = [row("Oil", 100, 5000), row("Chicken", 500, 30000)];
  const before = rows.map((r) => r.ingredient_name);
  usageDisplayRows(rows);
  assert.deepEqual(rows.map((r) => r.ingredient_name), before);
});

/* ---- usageTotals: the tie-out ---- */

test("total value ties to the Food cost figure: Σ rows + Other = cogs_paisa", () => {
  // Mirrors cogsReport's composition: stock_cogs_paisa is the sum of
  // the by_ingredient values; cogs_paisa adds other_cogs_paisa.
  const rows = [row("Chicken", 500, 30000), row("Rice", 900, 12000), row("Oil", 100, 5000)];
  const stockCogsPaisa = 47000;
  const otherCogsPaisa = 2500;
  const cogsPaisa = stockCogsPaisa + otherCogsPaisa;
  const totals = usageTotals(rows, otherCogsPaisa);
  assert.equal(totals.totalValuePaisa, cogsPaisa);
  assert.equal(totals.ingredientLines, 3);
});

test("the total still ties when a hidden row nets below zero", () => {
  // A refund of an earlier period's sale can net an ingredient
  // negative in this period: it is hidden from the rows but its
  // value is part of the report's stock total, so the card total
  // must include it to keep tying to the Food cost card.
  const rows = [row("Chicken", 500, 30000), row("Mutton", -200, -40000)];
  const totals = usageTotals(rows, 0);
  assert.equal(totals.totalValuePaisa, -10000);
  assert.equal(totals.ingredientLines, 1);
});

test("no usage at all: zero lines, total is just the Other part", () => {
  assert.deepEqual(usageTotals([], 0), { ingredientLines: 0, totalValuePaisa: 0 });
  assert.deepEqual(usageTotals([], 1500), { ingredientLines: 0, totalValuePaisa: 1500 });
  assert.deepEqual(usageTotals([row("Rice", 0, 0)], 0), {
    ingredientLines: 0,
    totalValuePaisa: 0,
  });
});
