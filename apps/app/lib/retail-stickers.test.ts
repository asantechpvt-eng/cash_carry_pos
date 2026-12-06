// Stickers with receipt (Candela C5, 173) — node --test.
// Run: node --test lib/retail-stickers.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import {
  STICKER_LABEL_CAP,
  buildStickerLabels,
  code128SvgString,
  retailStickersHtml,
  type StickerProduct,
} from "./retail-stickers.ts";

const product = (over: Partial<StickerProduct> = {}): StickerProduct => ({
  barcode: "8964000010110",
  sku: "SKU-1",
  units: [{ id: "u1", barcode: "8964000010111" }],
  ...over,
});

test("buildStickerLabels: one label per unit, the line's unit barcode first", () => {
  const labels = buildStickerLabels(
    [
      {
        productId: "p1",
        unitId: "u1",
        qty: 2,
        unitPricePaisa: 15000,
        name: "Cheeni Khuli",
      },
    ],
    new Map([["p1", product()]]),
  );
  assert.equal(labels.length, 2);
  assert.equal(labels[0].code, "8964000010111");
  assert.equal(labels[0].name, "Cheeni Khuli");
  assert.equal(labels[0].pricePaisa, 15000);
});

test("buildStickerLabels: product barcode when the line has no unit, SKU when no barcode", () => {
  const labels = buildStickerLabels(
    [
      { productId: "p1", unitId: null, qty: 1, unitPricePaisa: 100, name: "A" },
      { productId: "p2", unitId: null, qty: 1, unitPricePaisa: 200, name: "B" },
    ],
    new Map([
      ["p1", product({ units: [] })],
      ["p2", product({ barcode: null, units: [] })],
    ]),
  );
  assert.equal(labels[0].code, "8964000010110");
  assert.equal(labels[1].code, "SKU-1");
});

test("buildStickerLabels: No Barcode Print products are skipped, and the sheet caps", () => {
  const labels = buildStickerLabels(
    [
      { productId: "p1", unitId: null, qty: 1, unitPricePaisa: 100, name: "Hidden" },
      { productId: "p2", unitId: null, qty: 100, unitPricePaisa: 100, name: "Bulk" },
    ],
    new Map([
      ["p1", product({ no_barcode_print: true })],
      ["p2", product()],
    ]),
  );
  assert.equal(labels.length, STICKER_LABEL_CAP);
  assert.ok(labels.every((l) => l.name === "Bulk"));
});

test("buildStickerLabels: a fractional qty still gets one label, zero gets none", () => {
  const labels = buildStickerLabels(
    [
      { productId: "p1", unitId: null, qty: 0.5, unitPricePaisa: 100, name: "Half" },
      { productId: "p2", unitId: null, qty: 0, unitPricePaisa: 100, name: "Zero" },
    ],
    new Map([
      ["p1", product()],
      ["p2", product()],
    ]),
  );
  assert.equal(labels.length, 1);
  assert.equal(labels[0].name, "Half");
});

test("code128SvgString: bars only, total width is the module sum", () => {
  const svg = code128SvgString("8964000010110");
  assert.match(svg, /<svg[^>]*width="(\d+)"/);
  const rects = svg.match(/<rect/g) ?? [];
  assert.ok(rects.length > 10);
  // The bars' x + width never exceed the viewBox width.
  const width = Number(svg.match(/viewBox="0 0 (\d+) 28"/)?.[1]);
  const last = [...svg.matchAll(/x="(\d+)"[^>]*width="(\d+)"/g)].pop();
  assert.ok(last);
  assert.ok(Number(last[1]) + Number(last[2]) <= width);
});

test("retailStickersHtml: one label per sticker, names escaped", () => {
  const html = retailStickersHtml([
    { name: "Cheeni <Khuli>", pricePaisa: 15000, code: "8964000010110" },
    { name: "Chawal", pricePaisa: 38000, code: "8964000010220" },
  ]);
  assert.equal((html.match(/class="label"/g) ?? []).length, 2);
  assert.ok(!html.includes("Cheeni <Khuli>"));
  assert.ok(html.includes("Cheeni &lt;Khuli&gt;"));
  assert.ok(html.includes("8964000010110"));
});
