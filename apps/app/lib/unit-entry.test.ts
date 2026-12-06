import { test } from "node:test";
import assert from "node:assert/strict";
import {
  baseQtyToEntered,
  defaultQtyMode,
  enteredQtyToBase,
  enteredRateToMilliPaisa,
  fmtQtyHuman,
  humanEntryUnit,
  milliPaisaToEnteredRate,
  prefillQtyMode,
  qtyModesFor,
  rateModesFor,
  switcherIngredient,
  trimQty,
  type UnitEntryIngredient,
} from "./unit-entry.ts";

const CHICKEN: UnitEntryIngredient = { unit: "kg", purchase_unit_label: null, purchase_unit_qty: null };
const GRAM_FLOUR: UnitEntryIngredient = { unit: "g", purchase_unit_label: null, purchase_unit_qty: null };
const OIL_TIN: UnitEntryIngredient = { unit: "l", purchase_unit_label: "Tin", purchase_unit_qty: 16000 };
const EGGS: UnitEntryIngredient = { unit: "pcs", purchase_unit_label: "Dozen", purchase_unit_qty: 12 };
const MILK: UnitEntryIngredient = { unit: "l", purchase_unit_label: null, purchase_unit_qty: null };

test("owner's rule: 800 g and 0.8 kg are the same entry", () => {
  assert.equal(enteredQtyToBase(800, "base", CHICKEN), 800);
  assert.equal(enteredQtyToBase(0.8, "entry", CHICKEN), 800);
  assert.equal(enteredQtyToBase(20, "entry", CHICKEN), 20000);
  assert.equal(enteredQtyToBase(20000, "base", CHICKEN), 20000);
});

test("base → entered is the exact inverse (prefill / mode switch)", () => {
  assert.equal(baseQtyToEntered(800, "entry", CHICKEN), 0.8);
  assert.equal(baseQtyToEntered(800, "base", CHICKEN), 800);
  assert.equal(baseQtyToEntered(20000, "entry", CHICKEN), 20);
  // A typed value carried across a switch does not jump:
  const viaKg = baseQtyToEntered(enteredQtyToBase(0.8, "entry", CHICKEN), "base", CHICKEN);
  assert.equal(viaKg, 800);
});

test("pack quantities go through the purchase factor", () => {
  assert.equal(enteredQtyToBase(2, "pack", OIL_TIN), 32000);
  assert.equal(baseQtyToEntered(32000, "pack", OIL_TIN), 2);
  assert.equal(enteredQtyToBase(1.5, "pack", EGGS), 18);
});

test("modes offered match the ingredient: weighed, gram, liquid, pcs", () => {
  assert.deepEqual(qtyModesFor(CHICKEN).map((m) => m.mode), ["entry", "base"]);
  assert.deepEqual(qtyModesFor(CHICKEN).map((m) => m.label), ["kg", "g"]);
  assert.deepEqual(qtyModesFor(GRAM_FLOUR).map((m) => m.mode), ["base"]);
  assert.deepEqual(qtyModesFor(OIL_TIN).map((m) => m.mode), ["entry", "base", "pack"]);
  assert.deepEqual(qtyModesFor(OIL_TIN).map((m) => m.label), ["l", "ml", "Tin"]);
  assert.deepEqual(qtyModesFor(EGGS).map((m) => m.mode), ["base", "pack"]);
  assert.equal(defaultQtyMode(CHICKEN), "entry");
  assert.equal(defaultQtyMode(MILK), "entry");
  assert.equal(defaultQtyMode(GRAM_FLOUR), "base");
  assert.equal(defaultQtyMode(EGGS), "base");
});

test("rates: Rs 495 per kg lands on exactly 49,500 milli-paisa per g", () => {
  assert.equal(enteredRateToMilliPaisa(495, "perEntry", CHICKEN), 49500);
  assert.equal(enteredRateToMilliPaisa(0.495, "perBase", CHICKEN), 49500);
  assert.equal(milliPaisaToEnteredRate(49500, "perEntry", CHICKEN), 495);
  assert.equal(milliPaisaToEnteredRate(49500, "perBase", CHICKEN), 0.495);
});

test("rates: liquids per L, pcs collapse to a single mode", () => {
  assert.equal(enteredRateToMilliPaisa(280, "perEntry", MILK), 28000);
  assert.deepEqual(rateModesFor(EGGS).map((m) => m.mode), ["perEntry"]);
  assert.equal(enteredRateToMilliPaisa(15, "perEntry", EGGS), 1500000);
  assert.equal(enteredRateToMilliPaisa(15, "perBase", EGGS), 1500000);
  assert.equal(milliPaisaToEnteredRate(1500000, "perEntry", EGGS), 15);
  assert.deepEqual(rateModesFor(CHICKEN).map((m) => m.label), ["per kg", "per g"]);
});

test("human display + field strings", () => {
  assert.equal(fmtQtyHuman(12000, "kg"), "12 kg");
  assert.equal(fmtQtyHuman(250, "kg"), "0.25 kg"); // mirrors the screens' fmtQty exactly
  assert.equal(fmtQtyHuman(250, "g"), "250 g");
  assert.equal(fmtQtyHuman(1500, "l"), "1.5 l");
  assert.equal(fmtQtyHuman(30, "pcs"), "30 pcs");
  assert.equal(trimQty(495), "495");
  assert.equal(trimQty(0.8), "0.8");
  assert.equal(trimQty(49.5), "49.5");
});

test("switcher view: a g-stored ingredient still offers [kg | g], kg first", () => {
  // KKR's imported ingredients are stored with unit "g" itself —
  // the purchaser still thinks in kg (owner, Oct 22, 2026).
  const sw = switcherIngredient({ unit: "g" });
  assert.equal(sw.unit, "kg");
  assert.deepEqual(qtyModesFor(sw).map((m) => m.label), ["kg", "g"]);
  assert.equal(defaultQtyMode(sw), "entry");
  assert.equal(enteredQtyToBase(0.8, "entry", sw), 800);
  assert.equal(enteredQtyToBase(250, "base", sw), 250);
  assert.equal(baseQtyToEntered(1800, "entry", sw), 1.8);
  // Rates speak per kg too: Rs 640 per kg is the prefill, never 0.64.
  assert.deepEqual(rateModesFor(sw).map((m) => m.label), ["per kg", "per g"]);
  assert.equal(enteredRateToMilliPaisa(640, "perEntry", sw), 64000);
  assert.equal(milliPaisaToEnteredRate(64000, "perEntry", sw), 640);
  assert.equal(milliPaisaToEnteredRate(64000, "perBase", sw), 0.64);
});

test("switcher view: ml-stored offers [l | ml], base_unit decides the family", () => {
  const sw = switcherIngredient({ unit: "ml" });
  assert.equal(sw.unit, "l");
  assert.deepEqual(qtyModesFor(sw).map((m) => m.label), ["l", "ml"]);
  assert.equal(defaultQtyMode(sw), "entry");
  assert.equal(enteredQtyToBase(0.5, "entry", sw), 500);
  // base_unit wins when present, whatever the display unit says.
  assert.equal(switcherIngredient({ unit: "g", base_unit: "g" }).unit, "kg");
  assert.equal(switcherIngredient({ unit: "kg", base_unit: "g" }).unit, "kg");
  assert.equal(switcherIngredient({ unit: "pcs", base_unit: "pcs" }).unit, "pcs");
  assert.equal(humanEntryUnit("g"), "kg");
  assert.equal(humanEntryUnit("ml"), "l");
  assert.equal(humanEntryUnit("pcs"), "pcs");
  // A pack survives the view change untouched.
  const tin = switcherIngredient({ unit: "ml", purchase_unit_label: "Tin", purchase_unit_qty: 16000 });
  assert.deepEqual(qtyModesFor(tin).map((m) => m.mode), ["entry", "base", "pack"]);
});

test("prefill side: one whole human unit or more opens human, below opens base", () => {
  const sw = switcherIngredient({ unit: "g" });
  assert.equal(prefillQtyMode(1800, sw), "entry");
  assert.equal(prefillQtyMode(1000, sw), "entry");
  assert.equal(prefillQtyMode(250, sw), "base");
  assert.equal(prefillQtyMode(800, CHICKEN), "base");
  assert.equal(prefillQtyMode(20000, CHICKEN), "entry");
  assert.equal(prefillQtyMode(30, switcherIngredient({ unit: "pcs" })), "base");
  assert.equal(prefillQtyMode(0, sw), "base");
});
