// Candela C3 (171) — tests for the pure assembly / opening-stock /
// alternate-barcode helpers. Run with:
//   npm test -- lib/retail-candela-c3.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import {
  parseOpeningCsv,
  rollUpAssemblyCost,
  validateBarcodeFormat,
  validateBomLines,
  weightedComponentUnitCost,
} from "./retail-candela-c3.ts";

const PRODUCTS = new Map<string, { exists: boolean; isActive: boolean }>([
  ["finished", { exists: true, isActive: true }],
  ["comp-a", { exists: true, isActive: true }],
  ["comp-b", { exists: true, isActive: true }],
  ["comp-off", { exists: true, isActive: false }],
]);

test("validateBomLines accepts a good BOM", () => {
  const res = validateBomLines(
    "finished",
    [
      { componentProductId: "comp-a", qty: 2 },
      { componentProductId: "comp-b", qty: 0.5 },
    ],
    (id) => PRODUCTS.get(id) ?? null,
  );
  assert.equal(res.ok, true);
});

test("validateBomLines refuses an empty BOM", () => {
  const res = validateBomLines("finished", [], (id) => PRODUCTS.get(id) ?? null);
  assert.equal(res.ok, false);
  if (!res.ok) assert.match(res.error, /at least one component/);
});

test("validateBomLines refuses a self-reference", () => {
  const res = validateBomLines(
    "finished",
    [{ componentProductId: "finished", qty: 1 }],
    (id) => PRODUCTS.get(id) ?? null,
  );
  assert.equal(res.ok, false);
  if (!res.ok) assert.match(res.error, /itself/);
});

test("validateBomLines refuses a duplicate component", () => {
  const res = validateBomLines(
    "finished",
    [
      { componentProductId: "comp-a", qty: 1 },
      { componentProductId: "comp-a", qty: 2 },
    ],
    (id) => PRODUCTS.get(id) ?? null,
  );
  assert.equal(res.ok, false);
  if (!res.ok) assert.match(res.error, /twice/);
});

test("validateBomLines refuses zero / negative / over-large quantities", () => {
  for (const qty of [0, -1, 1000001, Number.NaN]) {
    const res = validateBomLines(
      "finished",
      [{ componentProductId: "comp-a", qty }],
      (id) => PRODUCTS.get(id) ?? null,
    );
    assert.equal(res.ok, false, `qty ${qty} should fail`);
  }
});

test("validateBomLines refuses a missing or inactive component", () => {
  const missing = validateBomLines(
    "finished",
    [{ componentProductId: "gone", qty: 1 }],
    (id) => PRODUCTS.get(id) ?? null,
  );
  assert.equal(missing.ok, false);
  const inactive = validateBomLines(
    "finished",
    [{ componentProductId: "comp-off", qty: 1 }],
    (id) => PRODUCTS.get(id) ?? null,
  );
  assert.equal(inactive.ok, false);
  if (!inactive.ok) assert.match(inactive.error, /inactive/);
});

test("rollUpAssemblyCost rolls up from consumed batches", () => {
  // 2 units at Rs 100 + 1 unit at Rs 150.50 -> total Rs 350.50.
  const res = rollUpAssemblyCost(
    [
      { qty: 2, costPaisa: 10000 },
      { qty: 1, costPaisa: 15050 },
    ],
    1,
  );
  assert.equal(res.totalCostPaisa, 35050);
  assert.equal(res.unitCostPaisa, 35050);
});

test("rollUpAssemblyCost splits the total across finished units", () => {
  // Total Rs 100 across 3 finished units -> Rs 33.33 each (rounded).
  const res = rollUpAssemblyCost([{ qty: 1, costPaisa: 10000 }], 3);
  assert.equal(res.totalCostPaisa, 10000);
  assert.equal(res.unitCostPaisa, 3333);
});

test("rollUpAssemblyCost rounds fractional allocation costs to paisa", () => {
  // 0.5 kg at Rs 101 -> Rs 50.50 exactly; 0.333 kg at Rs 100 -> Rs 33.30.
  const res = rollUpAssemblyCost(
    [
      { qty: 0.5, costPaisa: 10100 },
      { qty: 0.333, costPaisa: 10000 },
    ],
    1,
  );
  assert.equal(res.totalCostPaisa, 5050 + 3330);
});

test("weightedComponentUnitCost averages consumed batches", () => {
  const unit = weightedComponentUnitCost([
    { qty: 3, costPaisa: 10000 },
    { qty: 1, costPaisa: 12000 },
  ]);
  assert.equal(unit, 10500);
});

test("validateBarcodeFormat accepts a plain barcode", () => {
  const res = validateBarcodeFormat("  8964000010110  ");
  assert.equal(res.ok, true);
  if (res.ok) assert.equal(res.barcode, "8964000010110");
});

test("validateBarcodeFormat refuses empty, too-long and non-printable barcodes", () => {
  assert.equal(validateBarcodeFormat("   ").ok, false);
  assert.equal(validateBarcodeFormat("x".repeat(65)).ok, false);
  assert.equal(validateBarcodeFormat("abc\tdef").ok, false);
  assert.equal(validateBarcodeFormat(123).ok, false);
});

test("parseOpeningCsv parses a good file", () => {
  const res = parseOpeningCsv(
    "sku,qty,cost_rs,batch_no,expiry_date\n" +
      "SUGAR-1KG,10,145,OPENING,\n" +
      "RICE-1KG,5,150.5,B1,2027-01-31\n",
  );
  assert.deepEqual(res.errors, []);
  assert.equal(res.lines.length, 2);
  assert.equal(res.lines[0].sku, "SUGAR-1KG");
  assert.equal(res.lines[0].qty, 10);
  assert.equal(res.lines[0].costPaisa, 14500);
  assert.equal(res.lines[0].batchNo, "OPENING");
  assert.equal(res.lines[0].expiryDate, null);
  assert.equal(res.lines[1].costPaisa, 15050);
  assert.equal(res.lines[1].batchNo, "B1");
  assert.equal(res.lines[1].expiryDate, "2027-01-31");
});

test("parseOpeningCsv handles quoted fields and CRLF", () => {
  const res = parseOpeningCsv(
    'sku,qty,cost_rs,batch_no,expiry_date\r\n"TEA, 500G",2,300,"B,1",\r\n',
  );
  assert.deepEqual(res.errors, []);
  assert.equal(res.lines.length, 1);
  assert.equal(res.lines[0].sku, "TEA, 500G");
  assert.equal(res.lines[0].batchNo, "B,1");
});

test("parseOpeningCsv reports a missing column", () => {
  const res = parseOpeningCsv("sku,qty\nSUGAR-1KG,10\n");
  assert.equal(res.lines.length, 0);
  assert.match(res.errors[0], /Missing columns: cost_rs, batch_no, expiry_date/);
});

test("parseOpeningCsv drops bad rows and keeps good ones", () => {
  const res = parseOpeningCsv(
    "sku,qty,cost_rs,batch_no,expiry_date\n" +
      ",10,145,,\n" +
      "RICE-1KG,0,150,,\n" +
      "TEA-1KG,2,-5,,\n" +
      "GHEE-1KG,1,500,,2026-02-31\n" +
      "SUGAR-1KG,3,145,,\n",
  );
  assert.equal(res.lines.length, 1);
  assert.equal(res.lines[0].sku, "SUGAR-1KG");
  assert.equal(res.errors.length, 4);
  assert.match(res.errors[0], /Row 2: SKU is empty/);
  assert.match(res.errors[1], /Row 3 \(RICE-1KG\): quantity/);
  assert.match(res.errors[2], /Row 4 \(TEA-1KG\): cost/);
  assert.match(res.errors[3], /Row 5 \(GHEE-1KG\): expiry date/);
});

test("parseOpeningCsv reports an empty file", () => {
  const res = parseOpeningCsv("   \n");
  assert.equal(res.lines.length, 0);
  assert.match(res.errors[0], /empty/);
});
