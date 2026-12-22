import { test } from "node:test";
import assert from "node:assert/strict";
import {
  childFactorLabel,
  childUnits,
  nestedDisplayName,
  containsNextLevel,
  mintBarcodeCandidate,
  mintBarcodeSeries,
  nestedChainLabel,
  nestedLevels,
  lineDisplayCode,
  samePersonName,
  slipUnitSuffix,
  stockLevelBreakdown,
  stockLevelLabel,
  type NestedLevel,
} from "./retail-barcodes.ts";

const carton: NestedLevel = { unitName: "Carton", factorToBase: 120, barcode: "C1", retailPricePaisa: 120000 };
const pack: NestedLevel = { unitName: "Pack", factorToBase: 10, barcode: "P1", retailPricePaisa: 11000 };
const pieceUnit: NestedLevel = { unitName: "piece", factorToBase: 1, barcode: null, retailPricePaisa: null };

test("nested levels sort biggest-first and drop the piece itself", () => {
  assert.deepEqual(nestedLevels([pack, pieceUnit, carton]).map((u) => u.unitName), ["Carton", "Pack"]);
  assert.deepEqual(nestedLevels([]), []);
});

test("chain label reads carton to piece", () => {
  assert.equal(nestedChainLabel([pack, carton], "piece"), "Carton (120) → Pack (10) → piece");
  assert.equal(nestedChainLabel([], "piece"), "piece");
});

test("contains-next-level math is exact or null", () => {
  assert.equal(containsNextLevel([carton, pack], 0), 12);
  assert.equal(containsNextLevel([carton, pack], 1), 10);
  const odd: NestedLevel = { unitName: "Box", factorToBase: 25, barcode: null, retailPricePaisa: null };
  assert.equal(containsNextLevel([odd, pack], 0), null);
});

test("stock breakdown sums back exactly, break-carton included", () => {
  const parts = stockLevelBreakdown(254, [carton, pack], "piece");
  assert.deepEqual(parts, [
    { unitName: "Carton", count: 2 },
    { unitName: "Pack", count: 1 },
    { unitName: "piece", count: 4 },
  ]);
  // Selling 1 piece from exactly one carton: 119 = 11 packs + 9.
  assert.equal(stockLevelLabel(119, [carton, pack], "piece"), "11 Pack, 9 piece");
  assert.equal(stockLevelLabel(0, [carton, pack], "piece"), "0 piece");
  assert.equal(stockLevelLabel(7, [], "piece"), "7 piece");
});

test("minted codes are 12 digits, in-store prefix, series in order", () => {
  const rand = () => 0.5;
  assert.equal(mintBarcodeCandidate(1, rand), "255555550001");
  const series = mintBarcodeSeries(5, rand);
  assert.equal(series.length, 5);
  assert.ok(series.every((c) => /^2\d{11}$/.test(c)));
  assert.deepEqual(series.map((c) => c.slice(8)), ["0001", "0002", "0003", "0004", "0005"]);
  assert.equal(new Set(series).size, 5);
  assert.equal(mintBarcodeSeries(9999, rand).length, 200);
  assert.equal(mintBarcodeSeries(0, rand).length, 1);
});

test("child items include smaller sizes, biggest first (owner Dec 14)", () => {
  const half: NestedLevel = { unitName: "ACC KAJU 500G", factorToBase: 0.5, barcode: "121213", retailPricePaisa: 140000 };
  const quarter: NestedLevel = { unitName: "ACC KAJU 250G", factorToBase: 0.25, barcode: "121214", retailPricePaisa: 90000 };
  assert.deepEqual(
    childUnits([quarter, pieceUnit, half, carton]).map((u) => u.unitName),
    ["Carton", "ACC KAJU 500G", "ACC KAJU 250G"],
  );
  assert.equal(childFactorLabel(0.5), "0.5 of parent");
  assert.equal(childFactorLabel(12), "12 of parent");
});

test("nested child keeps own name, generic unit keeps parent (owner Dec 14)", () => {
  assert.equal(nestedDisplayName("ACC KAJU 1KG", "ACC KAJU 500G"), "ACC KAJU 500G");
  assert.equal(nestedDisplayName("ACC KAJU 1KG", "Pack"), "ACC KAJU 1KG");
  assert.equal(nestedDisplayName("ACC KAJU 1KG", null), "ACC KAJU 1KG");
  assert.equal(nestedDisplayName("ACC KAJU 1KG", "ACC KAJU 1KG"), "ACC KAJU 1KG");
});

test("slip duplicates: unit suffix + person name once (owner Dec 14)", () => {
  assert.equal(slipUnitSuffix("ACC KAJU 250G", "ACC KAJU 250G"), "");
  assert.equal(slipUnitSuffix("ACC KAJU 250G [usman]", "ACC KAJU 250G"), "");
  assert.equal(slipUnitSuffix("Sugar 1kg", "Pack"), " (Pack)");
  // Owner Dec 22: Piece/Pieces slip par nahi, qty hi kaafi hai.
  assert.equal(slipUnitSuffix("AISA MUSTRED OIL 500ML", "Piece"), "");
  assert.equal(slipUnitSuffix("AISA MUSTRED OIL 500ML", "Pieces"), "");
  assert.equal(slipUnitSuffix("Sugar", "kg"), " (kg)");
  assert.equal(slipUnitSuffix("Sugar 1kg", null), "");
  assert.equal(samePersonName("usman", "Usman"), true);
  assert.equal(samePersonName("Ahmed", "Usman"), false);
  assert.equal(samePersonName(null, "Usman"), false);
});

test("nested child line shows own barcode ID, parent shows parent (owner Dec 14)", () => {
  const product = { barcode: "121212", sku: "121212", units: [
    { id: "u500", barcode: "121213" }, { id: "u250", barcode: "121214" },
  ]};
  assert.equal(lineDisplayCode(product, "u500"), "121213");
  assert.equal(lineDisplayCode(product, "u250"), "121214");
  assert.equal(lineDisplayCode(product, null), "121212");
  assert.equal(lineDisplayCode({ barcode: null, sku: "S1", units: [{ id: "u", barcode: null }] }, "u"), "S1");
  assert.equal(lineDisplayCode(null, "u500"), "");
});
