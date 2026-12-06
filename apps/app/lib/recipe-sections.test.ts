// Unit tests for the recipe → dominant section derivation (pure).
// Run: node --test lib/recipe-sections.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { dominantSectionId, recipeMatchesSearch, type RecipeLineSectionLike } from "./recipe-sections.ts";

const PAK = "sec-pak";
const BBQ = "sec-bbq";
const TAN = "sec-tan";

// Ingredient homes: chicken+rice → Pakistani, coal+sauce → BBQ,
// flour → Tandoor, mystery → no section.
const HOME: Record<string, string | null> = {
  chicken: PAK,
  rice: PAK,
  coal: BBQ,
  sauce: BBQ,
  flour: TAN,
  mystery: null,
};
const homeOf = (id: string) => HOME[id] ?? null;

const ing = (ingredient_id: string, qty_per_unit: number): RecipeLineSectionLike => ({
  kind: "ingredient",
  ingredient_id,
  qty_per_unit,
});
const other = (qty_per_unit = 1): RecipeLineSectionLike => ({
  kind: "other",
  ingredient_id: null,
  qty_per_unit,
});

test("plurality wins: the section of most lines is dominant", () => {
  // 2 Pakistani lines vs 1 BBQ line.
  assert.equal(dominantSectionId([ing("chicken", 250), ing("rice", 200), ing("coal", 50)], homeOf), PAK);
  assert.equal(dominantSectionId([ing("coal", 50), ing("sauce", 20), ing("chicken", 250)], homeOf), BBQ);
});

test("a tie on line count breaks toward the largest-quantity line's section", () => {
  // 1 line each: chicken 250 g (Pakistani) vs flour 400 g (Tandoor).
  assert.equal(dominantSectionId([ing("chicken", 250), ing("flour", 400)], homeOf), TAN);
  assert.equal(dominantSectionId([ing("flour", 400), ing("chicken", 250)], homeOf), TAN);
  // 2 lines each: Pakistani carries the single biggest line.
  assert.equal(
    dominantSectionId(
      [ing("coal", 100), ing("chicken", 900), ing("sauce", 100), ing("rice", 100)],
      homeOf,
    ),
    PAK,
  );
});

test("a full tie (count and largest qty) breaks by earliest line — deterministic", () => {
  assert.equal(dominantSectionId([ing("chicken", 100), ing("coal", 100)], homeOf), PAK);
  assert.equal(dominantSectionId([ing("coal", 100), ing("chicken", 100)], homeOf), BBQ);
});

test("Other lines never count toward dominance", () => {
  assert.equal(dominantSectionId([other(999), other(999), ing("coal", 10)], homeOf), BBQ);
  assert.equal(dominantSectionId([other(), other()], homeOf), null);
});

test("unsectioned and unknown ingredients count for nothing", () => {
  assert.equal(dominantSectionId([ing("mystery", 500)], homeOf), null);
  assert.equal(dominantSectionId([ing("not-in-lookup", 500)], homeOf), null);
  assert.equal(
    dominantSectionId([ing("mystery", 500), ing("flour", 10)], homeOf),
    TAN,
  );
});

test("no lines at all → no section", () => {
  assert.equal(dominantSectionId([], homeOf), null);
});

/* ---------------- recipe search ---------------- */

const KARAHI = {
  item_name: "Chicken Karahi",
  lines: [
    { ingredient_name: "Chicken", custom_name: null },
    { ingredient_name: "Desi Ghee", custom_name: null },
    { ingredient_name: null, custom_name: "Red Wine" },
  ],
};

test("search matches the dish name, case-insensitively, as a substring", () => {
  assert.equal(recipeMatchesSearch(KARAHI, "karahi"), true);
  assert.equal(recipeMatchesSearch(KARAHI, "CHICKEN KA"), true);
  assert.equal(recipeMatchesSearch(KARAHI, "  karahi  "), true);
});

test("search matches ANY stock-line ingredient name", () => {
  assert.equal(recipeMatchesSearch(KARAHI, "ghee"), true);
  assert.equal(recipeMatchesSearch(KARAHI, "chicken"), true);
});

test("search matches Other-line names too — owners search by ingredient", () => {
  assert.equal(recipeMatchesSearch(KARAHI, "red wine"), true);
  assert.equal(recipeMatchesSearch(KARAHI, "RED"), true);
});

test("search: no match anywhere → false; blank term → true (no filtering)", () => {
  assert.equal(recipeMatchesSearch(KARAHI, "mutton"), false);
  assert.equal(recipeMatchesSearch(KARAHI, ""), true);
  assert.equal(recipeMatchesSearch(KARAHI, "   "), true);
  assert.equal(recipeMatchesSearch({ item_name: "Plain", lines: [] }, "plain"), true);
  assert.equal(recipeMatchesSearch({ item_name: "Plain", lines: [] }, "x"), false);
});
