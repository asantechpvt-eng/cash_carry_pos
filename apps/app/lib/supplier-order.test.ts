// Unit tests for the supplier-order builder conversions
// (lib/supplier-order.ts). Run: node --test lib/supplier-order.test.ts
//
// The pins that matter: the builder's stored lines and totals must
// equal what the Purchase Orders tab produces for the same typed
// input, and what presentPo (lib/inventory-extras.ts) reports back
// for the saved order — one money story across builder, saved PO
// and printed document.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  countedBaseUnits,
  countedDisplay,
  parseSupplierOrderLine,
  rateInputString,
  standingRatePrefill,
  supplierOrderLineAmountPaisa,
  supplierOrderTotalPaisa,
  type SupplierOrderIngredient,
} from "./supplier-order.ts";

/** Chicken: Rs 495/kg exactly = 49,500 milli-paisa per gram,
 *  bought in 10 kg bags. */
const chicken: SupplierOrderIngredient = {
  id: "ing-chicken",
  name: "Chicken",
  unit: "kg",
  cost_rate_milli_paisa: 49500,
  purchase_unit_label: "bag (10 kg)",
  purchase_unit_qty: 10000,
};

/** Salt: Rs 60/kg = 6,000 milli-paisa per gram, no purchase unit. */
const salt: SupplierOrderIngredient = {
  id: "ing-salt",
  name: "Salt",
  unit: "kg",
  cost_rate_milli_paisa: 6000,
  purchase_unit_label: null,
  purchase_unit_qty: null,
};

/** Eggs: Rs 30 per piece = 3,000 paisa = 3,000,000 milli per pcs. */
const eggs: SupplierOrderIngredient = {
  id: "ing-eggs",
  name: "Eggs",
  unit: "pcs",
  cost_rate_milli_paisa: 3000000,
  purchase_unit_label: null,
  purchase_unit_qty: null,
};

/** An ingredient with no rate yet. */
const unrated: SupplierOrderIngredient = {
  id: "ing-new",
  name: "New item",
  unit: "g",
  cost_rate_milli_paisa: 0,
  purchase_unit_label: null,
  purchase_unit_qty: null,
};

test("countedBaseUnits: pack when counting in packs, display factor otherwise", () => {
  assert.equal(countedBaseUnits(chicken, "pack"), 10000);
  assert.equal(countedBaseUnits(chicken, "entry"), 1000);
  assert.equal(countedBaseUnits(salt, "pack"), 1000); // no pack -> factor
  assert.equal(countedBaseUnits(eggs, "entry"), 1);
});

test("countedBaseUnits: base counting is 1 base unit per counted unit", () => {
  // The unit-choice rule's third side (owner, Oct 22, 2026): type
  // the quantity straight in grams — 250 g at Rs 0.495 per g stores
  // exactly the pair 250 g entered in kg would (0.25 kg at 495).
  assert.equal(countedBaseUnits(chicken, "base"), 1);
  assert.equal(standingRatePrefill(chicken, "base"), "0.495"); // per g
  const inGrams = parseSupplierOrderLine(chicken, {
    ingredientId: chicken.id, qty: "250", costRs: "0.495", countIn: "base",
  });
  const inKg = parseSupplierOrderLine(chicken, {
    ingredientId: chicken.id, qty: "0.25", costRs: "495", countIn: "entry",
  });
  assert.deepEqual(inGrams, { ingredientId: chicken.id, qtyBase: 250, unitCostPaisa: 50 });
  assert.deepEqual(inGrams, inKg);
});

test("rateInputString: whole rupees stay whole, decimals trim cleanly", () => {
  assert.equal(rateInputString(495), "495");
  assert.equal(rateInputString(495.5), "495.5");
  assert.equal(rateInputString(0.53125), "0.53125");
  assert.equal(rateInputString(0), "");
  assert.equal(rateInputString(-4), "");
});

test("standingRatePrefill: exact rate per counted unit; empty when unrated", () => {
  assert.equal(standingRatePrefill(chicken, "entry"), "495"); // per kg
  assert.equal(standingRatePrefill(chicken, "pack"), "4950"); // per 10 kg bag
  assert.equal(standingRatePrefill(salt, "entry"), "60");
  assert.equal(standingRatePrefill(eggs, "entry"), "30");
  assert.equal(standingRatePrefill(unrated, "entry"), "");
});

test("parseSupplierOrderLine: display-unit line matches the PO tab's stored shape", () => {
  // 25 kg of chicken at Rs 495/kg -> 25,000 g at round(49500/1000)=50
  // paisa... stored per base unit: round(495 x 100 / 1000) = 50.
  const line = parseSupplierOrderLine(chicken, {
    ingredientId: chicken.id,
    qty: "25",
    costRs: "495",
    countIn: "entry",
  });
  assert.deepEqual(line, { ingredientId: chicken.id, qtyBase: 25000, unitCostPaisa: 50 });
});

test("parseSupplierOrderLine: pack line converts packs to base units and per-base paisa", () => {
  // 3 bags at Rs 4,950/bag -> 30,000 g at round(4950 x 100 / 10000) = 50.
  const line = parseSupplierOrderLine(chicken, {
    ingredientId: chicken.id,
    qty: "3",
    costRs: "4950",
    countIn: "pack",
  });
  assert.deepEqual(line, { ingredientId: chicken.id, qtyBase: 30000, unitCostPaisa: 50 });
});

test("parseSupplierOrderLine: fractional quantities keep milli precision", () => {
  const line = parseSupplierOrderLine(salt, {
    ingredientId: salt.id,
    qty: "1.5",
    costRs: "60",
    countIn: "entry",
  });
  assert.deepEqual(line, { ingredientId: salt.id, qtyBase: 1500, unitCostPaisa: 6 });
});

test("parseSupplierOrderLine: invalid typed pairs are refused", () => {
  const base = { ingredientId: salt.id, countIn: "entry" };
  assert.equal(parseSupplierOrderLine(salt, { ...base, qty: "", costRs: "60" }), null);
  assert.equal(parseSupplierOrderLine(salt, { ...base, qty: "0", costRs: "60" }), null);
  assert.equal(parseSupplierOrderLine(salt, { ...base, qty: "-2", costRs: "60" }), null);
  assert.equal(parseSupplierOrderLine(salt, { ...base, qty: "2", costRs: "" }), null);
  assert.equal(parseSupplierOrderLine(salt, { ...base, qty: "2", costRs: "-1" }), null);
  // A price of exactly 0 is allowed (free supply) — the PO API accepts it too.
  assert.deepEqual(parseSupplierOrderLine(salt, { ...base, qty: "2", costRs: "0" }), {
    ingredientId: salt.id,
    qtyBase: 2000,
    unitCostPaisa: 0,
  });
});

test("totals: per-line round(qty x cost) summed — presentPo's formula", () => {
  const lines = [
    { ingredientId: chicken.id, qtyBase: 25000, unitCostPaisa: 50 },
    { ingredientId: salt.id, qtyBase: 1500, unitCostPaisa: 6 },
  ];
  assert.equal(supplierOrderLineAmountPaisa(lines[0]), 1250000);
  assert.equal(supplierOrderLineAmountPaisa(lines[1]), 9000);
  assert.equal(supplierOrderTotalPaisa(lines), 1259000);
  // Rounding happens per line on the stored pair, not on typed Rs:
  // 333 g at 50 paisa/g stored -> round(333 x 50) exactly.
  assert.equal(
    supplierOrderLineAmountPaisa({ ingredientId: "x", qtyBase: 333.333, unitCostPaisa: 50 }),
    16667,
  );
});

test("countedDisplay: whole packs read back as packs, anything else as display units", () => {
  // 30,000 g stored at 50 paisa/g, pack = 10,000 g -> 3 bags at Rs 5,000... per pack: 50 x 10000 = 500,000 paisa.
  assert.deepEqual(countedDisplay(chicken, 30000, 50), {
    qty: 3,
    countedInPack: true,
    pricePaisaPerCounted: 500000,
  });
  // 25,000 g is not a whole number of bags -> 25 kg at 50 x 1000 paisa.
  assert.deepEqual(countedDisplay(chicken, 25000, 50), {
    qty: 25,
    countedInPack: false,
    pricePaisaPerCounted: 50000,
  });
  // No pack at all -> display units.
  assert.deepEqual(countedDisplay(salt, 1500, 6), {
    qty: 1.5,
    countedInPack: false,
    pricePaisaPerCounted: 6000,
  });
});
