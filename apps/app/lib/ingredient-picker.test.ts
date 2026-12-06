import { test } from "node:test";
import assert from "node:assert/strict";
import {
  filterIngredientOptions,
  type IngredientPickerOption,
} from "./ingredient-picker.ts";

const OPTIONS: IngredientPickerOption[] = [
  { id: "1", name: "Chicken Boneless", unit: "kg" },
  { id: "2", name: "Chicken Wings", unit: "kg" },
  { id: "3", name: "Beef Mince", unit: "kg" },
  { id: "4", name: "chicken tikka masala (ready)", unit: "pcs" },
];

/* Urdu names (079, gap G13): search matches the Urdu name too, so
 * staff can find an ingredient by typing the script they read. */
const URDU_OPTIONS: IngredientPickerOption[] = [
  { id: "1", name: "Chicken Boneless", nameUr: "چکن بون لیس", unit: "kg" },
  { id: "2", name: "Wheat Flour", nameUr: "آٹا", unit: "kg" },
  { id: "3", name: "Cooking Oil", nameUr: null, unit: "l" },
];

test("search finds an ingredient by its Urdu name", () => {
  assert.deepEqual(
    filterIngredientOptions(URDU_OPTIONS, "آٹا").map((o) => o.id),
    ["2"],
  );
  assert.deepEqual(
    filterIngredientOptions(URDU_OPTIONS, "چکن").map((o) => o.id),
    ["1"],
  );
});

test("Urdu names never disturb English search or null rows", () => {
  assert.deepEqual(
    filterIngredientOptions(URDU_OPTIONS, "oil").map((o) => o.id),
    ["3"],
  );
  assert.deepEqual(
    filterIngredientOptions(URDU_OPTIONS, "chicken").map((o) => o.id),
    ["1"],
  );
  assert.deepEqual(filterIngredientOptions(URDU_OPTIONS, "xyz"), []);
});

test("search filters by name, case-insensitively, order preserved", () => {
  assert.deepEqual(
    filterIngredientOptions(OPTIONS, "chick").map((o) => o.id),
    ["1", "2", "4"],
  );
  assert.deepEqual(
    filterIngredientOptions(OPTIONS, "CHICKEN B").map((o) => o.id),
    ["1"],
  );
  assert.deepEqual(filterIngredientOptions(OPTIONS, "fish"), []);
});

test("empty / whitespace query returns the full list untouched", () => {
  assert.deepEqual(filterIngredientOptions(OPTIONS, "").map((o) => o.id), ["1", "2", "3", "4"]);
  assert.deepEqual(filterIngredientOptions(OPTIONS, "   ").map((o) => o.id), ["1", "2", "3", "4"]);
});
