// Tests for lib/retail-scale-barcode.ts (Wave 3 g2a).
import { test } from "node:test";
import assert from "node:assert/strict";
import { findScaleBarcodeProduct, parseScaleBarcode } from "./retail-scale-barcode.ts";

const ON = { enabled: true, prefix: "22" };

test("parses the documented layout: prefix + 5-digit item + 5-digit grams + check", () => {
  // 22 | 00123 | 01250 | 7 → item 00123, 1250 g = 1.25 kg
  const parsed = parseScaleBarcode("2200123012507", ON);
  assert.deepEqual(parsed, { itemCode: "00123", weightGrams: 1250, weightKg: 1.25 });
});

test("check digit is ignored, never validated", () => {
  for (const check of ["0", "5", "9"]) {
    const parsed = parseScaleBarcode(`220012301250${check}`, ON);
    assert.equal(parsed?.weightKg, 1.25);
  }
});

test("disabled feature parses nothing", () => {
  assert.equal(parseScaleBarcode("2200123012507", { enabled: false, prefix: "22" }), null);
});

test("wrong prefix, wrong length, non-digits and zero weight parse nothing", () => {
  assert.equal(parseScaleBarcode("2100123012507", ON), null); // prefix 21
  assert.equal(parseScaleBarcode("220012301250", ON), null); // 12 digits
  assert.equal(parseScaleBarcode("22001230125077", ON), null); // 14 digits
  assert.equal(parseScaleBarcode("22001230125a7", ON), null);
  assert.equal(parseScaleBarcode("2200123000007", ON), null); // 0 grams
  assert.equal(parseScaleBarcode(2200123012507, ON), null); // not a string
  assert.equal(parseScaleBarcode(null, ON), null);
});

test("configurable prefix is honoured", () => {
  const parsed = parseScaleBarcode("9900456005003", { enabled: true, prefix: "99" });
  assert.deepEqual(parsed, { itemCode: "00456", weightGrams: 500, weightKg: 0.5 });
  assert.equal(parseScaleBarcode("9900456005003", ON), null);
});

test("product match: exact barcode/sku, then zero-padding-insensitive", () => {
  const products = [
    { sku: "A1", barcode: "8901234" },
    { sku: "123", barcode: null },
    { sku: "X", barcode: "00456" },
  ];
  const p1 = parseScaleBarcode("2200123012507", ON)!;
  assert.equal(findScaleBarcodeProduct(products, p1)?.sku, "123");
  const p2 = parseScaleBarcode("2200456005003", ON)!;
  assert.equal(findScaleBarcodeProduct(products, p2)?.sku, "X");
  const p3 = parseScaleBarcode("2299999005003", ON)!;
  assert.equal(findScaleBarcodeProduct(products, p3), null);
});
