// Sticker templates catalog tests (owner Dec 9, 2026).
// node --test lib/retail-label-templates.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LABEL_GROUPS,
  LABEL_TEMPLATES,
  a4Margins,
  customTemplate,
  defaultFields,
  previewScale,
  printPlan,
  templateById,
} from "./retail-label-templates.ts";

test("catalog covers every group, incl. the owner's 25x32 and shelf stickers", () => {
  for (const g of LABEL_GROUPS) {
    assert.ok(LABEL_TEMPLATES.some((t) => t.group === g), g);
  }
  const t = templateById("roll-25x32");
  assert.ok(t);
  assert.equal(t.widthMm, 25);
  assert.equal(t.heightMm, 32);
  assert.ok(LABEL_TEMPLATES.filter((x) => x.group === "Shelf Stickers").length >= 4);
  assert.ok(LABEL_TEMPLATES.length >= 20);
});

test("template ids are unique and sizes are physical", () => {
  const ids = new Set(LABEL_TEMPLATES.map((t) => t.id));
  assert.equal(ids.size, LABEL_TEMPLATES.length);
  for (const t of LABEL_TEMPLATES) {
    assert.ok(t.widthMm >= 15 && t.widthMm <= 110, t.id);
    assert.ok(t.heightMm >= 10 && t.heightMm <= 150, t.id);
    if (t.media === "a4") {
      assert.ok((t.cols ?? 0) * t.widthMm <= 210, t.id);
      assert.ok((t.rows ?? 0) * t.heightMm <= 297, t.id);
    }
  }
});

test("roll print plan: one sticker per page at exact mm size", () => {
  const t = templateById("roll-25x32")!;
  const plan = printPlan(t, 5);
  assert.equal(plan.perPage, 1);
  assert.equal(plan.pages, 5);
  assert.equal(plan.pageWidthMm, 25);
  assert.equal(plan.pageHeightMm, 32);
  assert.equal(printPlan(t, 0).pages, 0);
});

test("a4 print plan: grid per sheet, pages round up", () => {
  const t = templateById("a4-63x34")!;
  assert.equal(printPlan(t, 21).perPage, 21);
  assert.equal(printPlan(t, 21).pages, 1);
  assert.equal(printPlan(t, 22).pages, 2);
  assert.equal(printPlan(t, 40).pageWidthMm, 210);
  const m = a4Margins(t);
  assert.ok(Math.abs(m.xMm - (210 - 3 * 63.5) / 2) < 0.001);
  assert.ok(m.yMm > 0);
});

test("custom size bounds", () => {
  assert.ok(customTemplate(45, 35, "barcode"));
  assert.equal(customTemplate(10, 30, "barcode"), null);
  assert.equal(customTemplate(200, 30, "barcode"), null);
  assert.equal(customTemplate(50, 5, "barcode"), null);
  assert.equal(customTemplate(Number.NaN, 30, "barcode"), null);
});

test("default fields: offer shows old price, tiny drops shop name", () => {
  assert.equal(defaultFields(templateById("offer-50x30")!).oldPrice, true);
  assert.equal(defaultFields(templateById("roll-25x32")!).shopName, false);
  assert.equal(defaultFields(templateById("roll-100x75")!).shopName, true);
  assert.equal(defaultFields(templateById("shelf-70x40")!).price, true);
});

test("preview scale keeps proportions and caps upscale", () => {
  const big = templateById("roll-100x75")!;
  const s = previewScale(big, 200, 150);
  assert.ok(s < 1);
  assert.ok(big.widthMm * (96 / 25.4) * s <= 200.01);
  const tiny = templateById("roll-25x32")!;
  assert.ok(previewScale(tiny, 800, 800) <= 2);
});

test("all owner types present: expiry, weight, MRP, shop name", async () => {
  const { LABEL_TEMPLATES: all, defaultFields: df, templateById: byId } =
    await import("./retail-label-templates.ts");
  for (const layout of ["expiry", "weight", "mrp", "shop"] as const) {
    assert.ok(all.filter((t) => t.layout === layout).length >= 3, layout);
  }
  assert.equal(df(byId("expiry-50x30")!).expiry, true);
  assert.equal(df(byId("weight-50x30")!).weight, true);
  assert.equal(df(byId("mrp-50x30")!).mrp, true);
  assert.equal(df(byId("shop-70x40")!).shopName, true);
  assert.equal(df(byId("shop-70x40")!).barcode, false);
});

test("own design parse: valid, clamped, rejected", async () => {
  const { parseStickerDesign } = await import("./retail-label-templates.ts");
  const ok = parseStickerDesign({
    widthMm: 50, heightMm: 30, layout: "shelf",
    fields: { name: true, price: true },
    order: ["price", "name"], fontScale: 9, bold: true, customText: "Fresh",
  });
  assert.ok(ok);
  assert.equal(ok.fontScale, 1.6);
  assert.equal(ok.order[0], "price");
  assert.equal(ok.fields.barcode, false);
  // Owner Dec 9: expiry tick in the designer must carry a date.
  const withExpiry = parseStickerDesign({
    widthMm: 50, heightMm: 30, layout: "barcode",
    fields: { expiry: true, weight: true, color: true },
    expiry: "2027-12-31", weight: "1 kg", color: "Red", attribute: "Halal",
  });
  assert.ok(withExpiry);
  assert.equal(withExpiry.expiry, "2027-12-31");
  assert.equal(withExpiry.weight, "1 kg");
  assert.equal(withExpiry.color, "Red");
  assert.equal(withExpiry.attribute, "Halal");
  const badExpiry = parseStickerDesign({
    widthMm: 50, heightMm: 30, layout: "barcode", expiry: "next year",
  });
  assert.equal(badExpiry?.expiry, "");
  // Owner Dec 12: MFG tick in the designer must carry a date too.
  const withMfg = parseStickerDesign({
    widthMm: 50, heightMm: 30, layout: "expiry",
    fields: { mfg: true, expiry: true },
    mfg: "2026-12-01", expiry: "2027-12-01",
  });
  assert.ok(withMfg);
  assert.equal(withMfg.mfg, "2026-12-01");
  assert.equal(withMfg.expiry, "2027-12-01");
  assert.equal(withMfg.fields.mfg, true);
  const badMfg = parseStickerDesign({
    widthMm: 50, heightMm: 30, layout: "barcode", mfg: "last week",
  });
  assert.equal(badMfg?.mfg, "");
  const noMfg = parseStickerDesign({
    widthMm: 50, heightMm: 30, layout: "barcode",
  });
  assert.equal(noMfg?.mfg, "");
  assert.equal(parseStickerDesign({ widthMm: 5, heightMm: 30, layout: "shelf" }), null);
  assert.equal(parseStickerDesign({ widthMm: 50, heightMm: 30, layout: "nope" }), null);
  assert.equal(parseStickerDesign(null), null);
});

test("candela sense: 2.2x1.1 inch template, inches + sheet line, color/attribute defaults", async () => {
  const { sizeLine, sheetLine, mmToInches } = await import("./retail-label-templates.ts");
  const t = templateById("roll-56x28")!;
  assert.ok(t);
  assert.equal(mmToInches(56), "2.2");
  assert.equal(mmToInches(28), "1.1");
  assert.equal(sizeLine(t), '56 × 28 mm · 2.2" × 1.1"');
  assert.equal(sheetLine(t), "Sheet 1 × 1 · 1 label at a time (roll)");
  assert.equal(sheetLine(templateById("a4-63x34")!), "Sheet 3 × 7 · 21 labels per sheet");
  assert.equal(defaultFields(t).color, true);
  assert.equal(defaultFields(t).attribute, true);
  assert.equal(defaultFields(templateById("shelf-70x40")!).color, false);
  // Owner Dec 12: expiry stickers carry MFG too (the pack prints
  // MFG + EXP together); other layouts leave MFG off by default.
  assert.equal(defaultFields(templateById("expiry-50x30")!).mfg, true);
  assert.equal(defaultFields(templateById("expiry-50x30")!).expiry, true);
  assert.equal(defaultFields(t).mfg, false);
  assert.equal(defaultFields(templateById("shelf-70x40")!).mfg, false);
});

test("label range: row from/to blanks + labels, invalid rejected, fill repeats", async () => {
  const { labelRange, fillRange } = await import("./retail-label-templates.ts");
  const a4 = templateById("a4-63x34")!; // 3 cols x 7 rows
  const r = labelRange(a4, 3, 4)!;
  assert.equal(r.totalRows, 2);
  assert.equal(r.blanks, 6);
  assert.equal(r.labels, 6);
  assert.equal(labelRange(a4, 0, 2), null);
  assert.equal(labelRange(a4, 4, 3), null);
  assert.equal(labelRange(a4, 1, 8), null);
  assert.equal(labelRange(templateById("roll-56x28")!, 1, 1), null);
  assert.deepEqual(fillRange(["a", "b"], 5), ["a", "b", "a", "b", "a"]);
  assert.deepEqual(fillRange([], 5), []);
  assert.deepEqual(fillRange(["a"], 0), []);
});

test("drag-and-drop design: old designs parse with 1 column, new fields clamp", async () => {
  const { parseStickerDesign, newStickerDesign, templateById } = await import(
    "./retail-label-templates.ts"
  );
  // A design saved before drag-and-drop has none of the new keys.
  const old = parseStickerDesign({
    widthMm: 50, heightMm: 30, layout: "barcode",
    fields: { name: true, price: true },
    order: ["price", "name"], fontScale: 1, bold: false,
  });
  assert.ok(old);
  assert.equal(old.columns, 1);
  assert.deepEqual(old.colWidths, []);
  assert.deepEqual(old.placement, {});
  assert.deepEqual(old.fieldStyle, {});
  assert.equal(old.paddingMm, 0);
  // New fields: out-of-range values clamp, bad values drop.
  const fresh = parseStickerDesign({
    widthMm: 50, heightMm: 30, layout: "barcode",
    fields: { name: true, price: true, barcode: true },
    order: ["name", "price", "barcode"],
    columns: 9, colWidths: [10, 10],
    placement: { price: 5, name: -2, barcode: "x" },
    fieldStyle: {
      name: { fontScale: 9, bold: true, align: "middle", gapAboveMm: 99, gapBelowMm: -1 },
      price: { align: "right", gapBelowMm: 2 },
      barcode: "not an object",
    },
    paddingMm: 99,
  });
  assert.ok(fresh);
  assert.equal(fresh.columns, 3);
  assert.deepEqual(fresh.colWidths, [34, 33, 33]);
  assert.deepEqual(fresh.placement, { price: 2 });
  assert.deepEqual(fresh.fieldStyle.name, { fontScale: 1.6, bold: true, gapAboveMm: 6, gapBelowMm: 0 });
  assert.deepEqual(fresh.fieldStyle.price, { align: "right", gapBelowMm: 2 });
  assert.equal(fresh.fieldStyle.barcode, undefined);
  assert.equal(fresh.paddingMm, 5);
  // Fresh design from a template: defaults, one column.
  const t = newStickerDesign(templateById("roll-50x30")!);
  assert.equal(t.widthMm, 50);
  assert.equal(t.columns, 1);
  assert.equal(t.fields.price, true);
});

test("columns: move a field between columns, resize keeps sum 100", async () => {
  const {
    columnsOfDesign, moveField, newStickerDesign, setColumnCount, setColumnWidth, templateById,
  } = await import("./retail-label-templates.ts");
  let d = newStickerDesign(templateById("roll-50x30")!);
  d = setColumnCount(d, 2);
  assert.equal(d.columns, 2);
  assert.deepEqual(d.colWidths, [50, 50]);
  // Drag Price into column 2, first in that column.
  d = moveField(d, "price", 1, 0);
  const cols = columnsOfDesign(d);
  assert.equal(cols[1][0], "price");
  assert.ok(!cols[0].includes("price"));
  assert.equal(d.placement.price, 1);
  // Widen column 1 to 70% — column 2 takes the rest.
  d = setColumnWidth(d, 0, 70);
  assert.equal(d.colWidths[0], 70);
  assert.equal(d.colWidths[1], 30);
  assert.equal(d.colWidths.reduce((a, b) => a + b, 0), 100);
  // Dropping back to one column returns every field to column 1.
  d = setColumnCount(d, 1);
  assert.deepEqual(d.placement, {});
  assert.deepEqual(columnsOfDesign(d).length, 1);
  // Moving the attribute moves the color row it rides on.
  d = setColumnCount(newStickerDesign(templateById("roll-50x30")!), 2);
  d = moveField(d, "attribute", 1, 0);
  assert.equal(columnsOfDesign(d)[1][0], "color");
});

test("fit check: default 50x30 fits, huge text on 25x32 warns, wide price flags", async () => {
  const { checkStickerFit, newStickerDesign, templateById } = await import(
    "./retail-label-templates.ts"
  );
  const texts = {
    shopName: "Alkareem Cash and Carry",
    name: "Tapal Danedar 950g",
    code: "8961103602015",
    weight: "1 kg",
    customText: "Thank you for shopping",
    color: "Red",
    attribute: "Halal certified",
  };
  const fit = checkStickerFit(newStickerDesign(templateById("roll-50x30")!), texts);
  assert.equal(fit.fits, true);
  assert.equal(fit.hint, "");
  // Blow the text up 1.6x on the smallest sticker with every field on.
  const small = newStickerDesign(templateById("roll-25x32")!);
  small.fontScale = 1.6;
  small.fields = {
    shopName: true, name: true, price: true, oldPrice: true, mrp: true,
    weight: true, mfg: true, expiry: true, customText: true, sku: true, color: true,
    attribute: true, barcode: true, codeNumber: true,
  };
  const over = checkStickerFit(small, { ...texts, name: "Tapal Danedar Tea Leaves Family Pack 950g" });
  assert.equal(over.fits, false);
  assert.ok(over.overByMm > 0, "tall column reported");
  assert.ok(over.hint.length > 0);
  assert.ok(over.tooWide.includes("name"), "long name on a 25 mm sticker flags too wide");
});

test("grn labels: copies = received qty, batch/expiry split, order kept", async () => {
  const { grnLabelPlan, labelCopiesForReceivedQty, formatLabelExpiry, MAX_LABEL_COPIES } =
    await import("./retail-label-templates.ts");
  assert.equal(labelCopiesForReceivedQty(12), 12);
  assert.equal(labelCopiesForReceivedQty(2.5), 3);
  assert.equal(labelCopiesForReceivedQty(0.2), 1);
  assert.equal(labelCopiesForReceivedQty(0), 0);
  assert.equal(labelCopiesForReceivedQty(99999), MAX_LABEL_COPIES);
  const plan = grnLabelPlan([
    { product_id: "a", qty: 12, batch_no: "B1", expiry_date: "2027-12-31", mfg_date: "2026-12-01" },
    { product_id: "b", qty: 5 },
    { product_id: "a", qty: 3, batch_no: "B1", expiry_date: "2027-12-31", mfg_date: "2026-12-01" },
    { product_id: "a", qty: 4, batch_no: "B2", expiry_date: "2028-06-30", mfg_date: "2027-01-01" },
    // Same product + batch + expiry but a different MFG stays
    // separate, so each sticker shows its own MFG.
    { product_id: "a", qty: 2, batch_no: "B1", expiry_date: "2027-12-31", mfg_date: "2026-06-01" },
    { product_id: null, qty: 9 },
    { product_id: "c", qty: 0 },
  ]);
  assert.deepEqual(
    plan.map((e) => [e.productId, e.copies, e.batchNo, e.expiryDate, e.mfgDate]),
    [
      ["a", 15, "B1", "2027-12-31", "2026-12-01"],
      ["b", 5, null, null, null],
      ["a", 4, "B2", "2028-06-30", "2027-01-01"],
      ["a", 2, "B1", "2027-12-31", "2026-06-01"],
    ],
  );
  assert.equal(formatLabelExpiry("2027-12-31"), "31 Dec 2027");
  assert.equal(formatLabelExpiry(null), "");
  assert.equal(formatLabelExpiry("soon"), "soon");
});
