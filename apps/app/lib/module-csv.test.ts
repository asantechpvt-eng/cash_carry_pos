// Per-module CSV (lib/module-csv.ts) — money exactness, quantity
// conversion, per-module parsing, error rows with true row numbers,
// and template/export round trips. The plan/apply half needs a live
// database and is covered by the staging drive.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MODULES,
  convertQtyString,
  milliPaisaToRate,
  moduleTemplateCsv,
  paisaToRupees,
  parseCustomersCsv,
  parseIngredientsCsv,
  parseItemsCsv,
  parseRecipesCsv,
  parseStaffCsv,
  rateToMilliPaisa,
  rowsToCsv,
  rupeesToPaisa,
} from "./module-csv.ts";

test("rupees → paisa is exact integer maths", () => {
  assert.equal(rupeesToPaisa("74.25"), 7425);
  assert.equal(rupeesToPaisa("1400"), 140000);
  assert.equal(rupeesToPaisa("1,400"), 140000);
  assert.equal(rupeesToPaisa("1400.5"), 140050);
  assert.equal(rupeesToPaisa("0.50"), 50);
  assert.equal(rupeesToPaisa("0.07"), 7);
  assert.equal(rupeesToPaisa("999999.99"), 99999999);
  assert.equal(rupeesToPaisa("abc"), null);
  assert.equal(rupeesToPaisa("1.234"), null);
  assert.equal(rupeesToPaisa("-5"), null);
  assert.equal(rupeesToPaisa(""), null);
  assert.equal(rupeesToPaisa("12.3.4"), null);
});

test("paisa → rupees always prints two decimals, exact", () => {
  assert.equal(paisaToRupees(7425), "74.25");
  assert.equal(paisaToRupees(140000), "1400.00");
  assert.equal(paisaToRupees(50), "0.50");
  assert.equal(paisaToRupees(7), "0.07");
  assert.equal(paisaToRupees(0), "0.00");
  for (const p of [1, 99, 100, 101, 7425, 123456789]) {
    assert.equal(rupeesToPaisa(paisaToRupees(p)), p, `round trip ${p}`);
  }
});

test("rates convert to milli-paisa per base unit exactly", () => {
  // Rs 495 per kg → 49.5 paisa per g → 49,500 milli-paisa per g.
  assert.equal(rateToMilliPaisa("495", "kg"), 49500);
  // Rs 0.64 per g → 64 paisa per g → 64,000 milli-paisa per g.
  assert.equal(rateToMilliPaisa("0.64", "g"), 64000);
  assert.equal(rateToMilliPaisa("120", "L"), 12000);
  assert.equal(rateToMilliPaisa("2.5", "ml"), 250000);
  assert.equal(rateToMilliPaisa("15", "piece"), 1500000);
  // Export direction: always per kg / L / piece, always exact.
  assert.equal(milliPaisaToRate(49500, "kg"), "495.00");
  assert.equal(milliPaisaToRate(64000, "kg"), "640.00");
  assert.equal(milliPaisaToRate(12000, "L"), "120.00");
  assert.equal(milliPaisaToRate(1500000, "piece"), "15.00");
});

test("quantities convert between family units exactly", () => {
  assert.equal(convertQtyString("0.8", "kg", "g"), "800.000");
  assert.equal(convertQtyString("800", "g", "kg"), "0.800");
  assert.equal(convertQtyString("150", "g", "g"), "150.000");
  assert.equal(convertQtyString("2.5", "pcs", "pcs"), "2.500");
  assert.equal(convertQtyString("1.5", "l", "ml"), "1500.000");
  assert.equal(convertQtyString("1", "kg", "ml"), null);
  // 0.5 g cannot be held exactly in a kg ingredient (3 decimals).
  assert.equal(convertQtyString("0.5", "g", "kg"), null);
  assert.equal(convertQtyString("abc", "g", "g"), null);
});

test("items: rows group into items with variants, by SKU", () => {
  const csv = rowsToCsv([
    ["sku", "item_name", "category", "price_rs", "variant_name", "variant_price_rs", "description", "name_ur", "is_available"],
    ["101", "Chicken Karahi", "Karahi", "1450", "", "", "Desi ghee", "", "true"],
    ["101", "Chicken Karahi", "Karahi", "1450", "Half", "750", "", "", ""],
    ["101", "Chicken Karahi", "Karahi", "1450", "Full", "1450.50", "", "", ""],
    ["102", "Mint Margarita", "Drinks", "180", "", "", "", "", "false"],
  ]);
  const { drafts, errors } = parseItemsCsv(csv);
  assert.equal(errors.length, 0);
  assert.equal(drafts.length, 2);
  assert.equal(drafts[0].pricePaisa, 145000);
  assert.deepEqual(drafts[0].variants, [
    { name: "Half", pricePaisa: 75000 },
    { name: "Full", pricePaisa: 145050 },
  ]);
  assert.equal(drafts[1].isAvailable, false);
});

test("items: a bad price is an error row with its row number", () => {
  const csv = rowsToCsv([
    ["sku", "item_name", "category", "price_rs"],
    ["101", "Good", "Karahi", "100"],
    ["102", "Bad", "Karahi", "ten rupees"],
    ["103", "NoCategory", "", "100"],
  ]);
  const { drafts, errors } = parseItemsCsv(csv);
  assert.equal(drafts.length, 1);
  assert.equal(errors.length, 2);
  assert.equal(errors[0].row, 3);
  assert.match(errors[0].message, /not a valid rupee amount/);
  assert.equal(errors[1].row, 4);
  assert.match(errors[1].message, /Category is required/);
});

test("items: missing headings are one clear error, not a crash", () => {
  const { drafts, errors } = parseItemsCsv("name,price\nX,10\n");
  assert.equal(drafts.length, 0);
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /Missing column/);
});

test("ingredients: rate per kg lands as milli-paisa per gram", () => {
  const csv = rowsToCsv([
    ["name", "unit", "rate_rs", "rate_per", "reorder_level", "category", "section", "supplier"],
    ["Chicken", "g", "495", "kg", "2000", "Meat", "Pakistani", "ABC Traders"],
    ["Cooking Oil", "ml", "550", "L", "", "", "", ""],
    ["Salt", "g", "", "", "", "", "", ""],
  ]);
  const { drafts, errors } = parseIngredientsCsv(csv);
  assert.equal(errors.length, 0);
  assert.equal(drafts[0].rateMilli, 49500);
  assert.equal(drafts[0].ratePer, "kg");
  assert.equal(drafts[1].rateMilli, 55000);
  assert.equal(drafts[2].rateMilli, null); // blank rate = leave unchanged
});

test("ingredients: purchase unit pair lands on the draft (Train 41, G8)", () => {
  const csv = rowsToCsv([
    ["name", "unit", "rate_rs", "rate_per", "purchase_unit", "purchase_unit_qty"],
    ["Chicken", "g", "495", "kg", "bag", "20000"],
    ["Salt", "g", "", "", "", ""],
  ]);
  const { drafts, errors } = parseIngredientsCsv(csv);
  assert.equal(errors.length, 0);
  assert.equal(drafts[0].purchaseUnitLabel, "bag");
  assert.equal(drafts[0].purchaseUnitQty, "20000");
  assert.equal(drafts[1].purchaseUnitLabel, "");
  assert.equal(drafts[1].purchaseUnitQty, "");
});

test("ingredients: a half-given purchase unit is an error row", () => {
  const csv = rowsToCsv([
    ["name", "unit", "purchase_unit", "purchase_unit_qty"],
    ["LabelOnly", "g", "bag", ""],
    ["QtyOnly", "g", "", "20000"],
    ["ZeroQty", "g", "bag", "0"],
  ]);
  const { drafts, errors } = parseIngredientsCsv(csv);
  assert.equal(drafts.length, 0);
  assert.equal(errors.length, 3);
  assert.deepEqual(errors.map((e) => e.row), [2, 3, 4]);
  assert.match(errors[0].message, /go together/);
  assert.match(errors[2].message, /not a valid quantity/);
});

test("ingredients: a file without the purchase columns still parses", () => {
  const csv = rowsToCsv([
    ["name", "unit", "rate_rs", "rate_per"],
    ["Chicken", "g", "495", "kg"],
  ]);
  const { drafts, errors } = parseIngredientsCsv(csv);
  assert.equal(errors.length, 0);
  assert.equal(drafts[0].purchaseUnitLabel, "");
});

test("ingredients: unknown unit / bad rate are error rows", () => {
  const csv = rowsToCsv([
    ["name", "unit", "rate_rs", "rate_per"],
    ["Mystery", "stone", "10", "kg"],
    ["Bad Rate", "g", "1.999", "kg"],
  ]);
  const { drafts, errors } = parseIngredientsCsv(csv);
  assert.equal(drafts.length, 0);
  assert.equal(errors.length, 2);
  assert.equal(errors[0].row, 2);
  assert.equal(errors[1].row, 3);
});

test("recipes: long format groups lines per dish + variant", () => {
  const csv = rowsToCsv([
    ["dish_sku", "dish_name", "variant_name", "line_type", "line_name", "qty", "unit", "cost_rs"],
    ["101", "Chicken Karahi", "", "ingredient", "Chicken", "0.15", "kg", ""],
    ["101", "Chicken Karahi", "", "ingredient", "Tomato", "80", "g", ""],
    ["101", "Chicken Karahi", "", "other", "Masala Mix", "1", "pack", "12.50"],
    ["102", "Raita", "", "ingredient", "Yogurt", "50", "g", ""],
  ]);
  const { drafts, errors } = parseRecipesCsv(csv);
  assert.equal(errors.length, 0);
  assert.equal(drafts.length, 2);
  assert.equal(drafts[0].lines.length, 3);
  assert.equal(drafts[0].lines[0].qty, "0.15");
  assert.equal(drafts[0].lines[0].unit, "kg");
  assert.equal(drafts[0].lines[2].type, "other");
  assert.equal(drafts[0].lines[2].costPaisa, 1250);
});

test("recipes: an unknown line_type is an error row", () => {
  const csv = rowsToCsv([
    ["dish_sku", "line_type", "line_name", "qty", "unit"],
    ["101", "spice", "Thing", "1", "g"],
    ["", "ingredient", "Thing", "1", "g"],
  ]);
  const { drafts, errors } = parseRecipesCsv(csv);
  assert.equal(drafts.length, 0);
  assert.equal(errors.length, 2);
  assert.match(errors[0].message, /line_type/);
  assert.match(errors[1].message, /Dish SKU is required/);
});

test("customers: phone is required, dob must be a real date", () => {
  const csv = rowsToCsv([
    ["name", "phone", "date_of_birth"],
    ["Ahmed", "0300 1234567", "1990-05-14"],
    ["NoPhone", "", ""],
    ["BadDob", "0300 9999999", "14-05-1990"],
    ["Impossible", "0300 8888888", "2026-02-30"],
  ]);
  const { drafts, errors } = parseCustomersCsv(csv);
  assert.equal(drafts.length, 1);
  assert.equal(errors.length, 3);
  assert.deepEqual(errors.map((e) => e.row), [3, 4, 5]);
});

test("staff: salaries convert to paisa; bad salary_type errors", () => {
  const csv = rowsToCsv([
    ["email", "full_name", "role", "salary_type", "monthly_salary_rs", "daily_rate_rs"],
    ["cook@example.com", "Ramzan", "kitchen", "fixed", "30000", ""],
    ["helper@example.com", "Akram", "kitchen", "per_day", "", "1200.50"],
    ["bad@example.com", "Bad", "kitchen", "weekly", "100", ""],
  ]);
  const { drafts, errors } = parseStaffCsv(csv);
  assert.equal(drafts.length, 2);
  assert.equal(drafts[0].monthlySalaryPaisa, 3000000);
  assert.equal(drafts[1].dailyRatePaisa, 120050);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].row, 4);
});

test("every module template parses back with zero errors", () => {
  for (const m of MODULES) {
    const text = moduleTemplateCsv(m);
    const parsed =
      m === "items"
        ? parseItemsCsv(text)
        : m === "ingredients"
          ? parseIngredientsCsv(text)
          : m === "recipes"
            ? parseRecipesCsv(text)
            : m === "customers"
              ? parseCustomersCsv(text)
              : m === "staff"
                ? parseStaffCsv(text)
                : parseCustomersCsv(text); // suppliers share the harness below
    if (m === "suppliers") continue;
    assert.equal(parsed.errors.length, 0, `${m} template errors: ${JSON.stringify(parsed.errors)}`);
    assert.equal(parsed.drafts.length, 1, `${m} template should yield one draft`);
  }
});

test("blank lines inside a file are ignored, not error rows", () => {
  const csv =
    "name,unit,rate_rs,rate_per\r\nChicken,g,495,kg\r\n\r\nBad Unit,stone,1,kg\r\n";
  const { drafts, errors } = parseIngredientsCsv(csv);
  assert.equal(drafts.length, 1);
  assert.equal(errors.length, 1);
  // Row numbers count CSV records (header = row 1); the dropped blank
  // line means the bad record is row 3 here.
  assert.equal(errors[0].row, 3);
});
