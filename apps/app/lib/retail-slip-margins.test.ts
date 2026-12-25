// Slip margins (owner Dec 25, 2026: "Printer slip mein
// margins ke options add kar do — top, left, right, bottom,
// chaaron margins set karne ke options slip settings mein
// hon. Fixed design waisa hi rahe, sirf margins adjustable
// hon."). The four margins are owner-adjustable exceptions
// next to the font options: normalize preserves them
// (validated + clamped), every other design field stays
// pinned to the one fixed slip, and the margins reach every
// print surface — native text (GS L + ESC J feeds), the
// raster bitmap (blank bands + left shift), the HTML slip
// and the screen receipt (padding). At the defaults the
// slip is byte-for-byte the fixed standard slip.
// Run: node --test lib/retail-slip-margins.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  FIXED_SLIP_DESIGN,
  charsPerLine,
  marginFeedDots,
  normalizePrinterSettings,
  slipDesignOf,
} from "./retail-printer-settings.ts";
import { retailReceiptText } from "./retail-slip-text.ts";
import { retailReceiptHtml } from "./retail-slip-html.ts";
import { sampleReceiptData } from "./retail-direct-print.ts";

const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");

const receipt = sampleReceiptData("Alkareem Cash and Carry", {
  name: "Branch 1",
  address: "Chona wala Road, Hasilpur, 62F",
  phone: "03218852041, 03014862590",
});

function slipBytes(settings: Parameters<typeof normalizePrinterSettings>[0]) {
  return retailReceiptText(receipt, {
    bill: false,
    printBalance: true,
    logo: true,
    settings: normalizePrinterSettings(settings),
  });
}

test("margins: chaaron margins owner ki value par barkarar, defaults fixed profile ke", () => {
  const s = normalizePrinterSettings({
    topMarginMm: 5, bottomMarginMm: 7.5, leftMarginMm: 3, rightMarginMm: -1,
  });
  assert.equal(s.topMarginMm, 5);
  assert.equal(s.bottomMarginMm, 7.5);
  assert.equal(s.leftMarginMm, 3);
  assert.equal(s.rightMarginMm, -1);
  const d = normalizePrinterSettings({});
  assert.equal(d.topMarginMm, FIXED_SLIP_DESIGN.topMarginMm);
  assert.equal(d.bottomMarginMm, FIXED_SLIP_DESIGN.bottomMarginMm);
  assert.equal(d.leftMarginMm, FIXED_SLIP_DESIGN.leftMarginMm);
  assert.equal(d.rightMarginMm, FIXED_SLIP_DESIGN.rightMarginMm);
  assert.deepEqual(
    [d.topMarginMm, d.bottomMarginMm, d.leftMarginMm, d.rightMarginMm],
    [0, 0, 1.5, 1.5],
  );
});

test("margins: clamp + step — top/bottom 0..30, left/right -6..10, step 0.5", () => {
  const s = normalizePrinterSettings({
    topMarginMm: 99, bottomMarginMm: -4, leftMarginMm: 99, rightMarginMm: -99,
  });
  assert.deepEqual(
    [s.topMarginMm, s.bottomMarginMm, s.leftMarginMm, s.rightMarginMm],
    [30, 0, 10, -6],
  );
  assert.equal(normalizePrinterSettings({ topMarginMm: 5.3 }).topMarginMm, 5.5);
  assert.equal(normalizePrinterSettings({ topMarginMm: "abc" }).topMarginMm, 0);
});

test("margins: margins set hon to bhi baaki design pinned fixed rehta hai", () => {
  const s = normalizePrinterSettings({
    topMarginMm: 9, template: "bold", lineSpacingValue: 2.2, fontSizePt: 18, logo: false,
  });
  assert.equal(s.topMarginMm, 9);
  assert.equal(s.template, "classic");
  assert.equal(s.lineSpacingValue, 1.5);
  assert.equal(s.fontSizePt, 13);
  assert.equal(s.logo, true);
});

test("margins: marginFeedDots 8 dots/mm, 0..240", () => {
  assert.equal(marginFeedDots(0), 0);
  assert.equal(marginFeedDots(10), 80);
  assert.equal(marginFeedDots(30), 240);
  assert.equal(marginFeedDots(99), 240);
});

test("margins: side margins grid badalte hain — zyada margin, kam characters; minus, zyada", () => {
  assert.equal(charsPerLine(normalizePrinterSettings({})), 46);
  assert.equal(
    charsPerLine(normalizePrinterSettings({ leftMarginMm: 5.5, rightMarginMm: 5.5 })),
    40,
  );
  assert.equal(
    charsPerLine(normalizePrinterSettings({ leftMarginMm: -6, rightMarginMm: -6 })),
    56,
  );
});

test("margins: text slip par top/bottom ESC J feeds, default par koi ESC J nahi", () => {
  const withMargins = slipBytes({ topMarginMm: 10, bottomMarginMm: 10 });
  const escJ = [...withMargins.matchAll(/\x1bJ(.)/g)].map((m) => m[1].charCodeAt(0));
  assert.deepEqual(escJ, [80, 80], "top 80 dots + bottom 80 dots");
  // Top margin slip ke shuru mein (prefix ke foran baad),
  // bottom margin aakhir mein (standard bottom feed ke baad).
  assert.ok(withMargins.startsWith("\x1ba\x00\x1dL\x0c\x00\x1b3\x1e\x1bJP"), "top margin head par");
  assert.ok(withMargins.endsWith("\x1bd\x05\x1bJP"), "bottom margin tail par");
  const plain = slipBytes({});
  assert.ok(!plain.includes("\x1bJ"), "default slip mein ESC J kabhi nahi");
  // Koi reverse feed kabhi nahi.
  assert.ok(!withMargins.includes("\x1be"), "ESC e present");
});

test("margins: left margin GS L par, right margin grid par asar", () => {
  const out = slipBytes({ leftMarginMm: 5, rightMarginMm: 5 });
  assert.ok(out.startsWith("\x1ba\x00\x1dL\x28\x00"), "GS L 40 dots (5mm)");
  const printable = out
    .replace(/\x1b[EM3dJ]./g, "")
    .replace(/\x1d[L!].{0,2}/g, "");
  // Grid: (576 - 40 - 40) / 12 = 41 characters.
  for (const line of printable.split("\n")) {
    assert.ok(line.length <= 41, `line too wide: ${line}`);
  }
});

test("margins: slipDesignOf chaaron margins carry karta hai", () => {
  const design = slipDesignOf(normalizePrinterSettings({
    topMarginMm: 4, bottomMarginMm: 6, leftMarginMm: 2, rightMarginMm: 2.5,
  }));
  assert.deepEqual(
    [design.topMarginMm, design.bottomMarginMm, design.leftMarginMm, design.rightMarginMm],
    [4, 6, 2, 2.5],
  );
});

test("margins: HTML slip ki padding margins se badalti hai", () => {
  const base = retailReceiptHtml(receipt, { bill: false, settings: normalizePrinterSettings({}) });
  const moved = retailReceiptHtml(receipt, {
    bill: false,
    settings: normalizePrinterSettings({ topMarginMm: 10, bottomMarginMm: 10, leftMarginMm: 6 }),
  });
  // Default: padding 8px top, 6px sides (1.5mm x 4), bottom
  // feed 5 lines x 14 = 70px. Margins ke sath: top +40,
  // bottom +40, left 24px.
  assert.ok(base.includes("padding:8px 6px 70px 6px"), "default padding");
  assert.ok(moved.includes("padding:48px 6px 110px 24px"), "margin padding");
});

test("margins: Printers page par chaaron margin fields hain", () => {
  const card = read("../app/retail/settings/PrintersCard.tsx");
  assert.match(card, /Slip margins/);
  assert.match(card, /Top margin \(mm\)/);
  assert.match(card, /Bottom margin \(mm\)/);
  assert.match(card, /Left margin \(mm\)/);
  assert.match(card, /Right margin \(mm\)/);
  assert.match(card, /topMarginMm/);
  assert.match(card, /bottomMarginMm/);
  // Raster path margins leta hai (blank bands + left shift).
  const direct = read("./retail-direct-print.ts");
  assert.match(direct, /topMarginMm: settings\.topMarginMm/);
  const raster = read("./retail-slip-raster.ts");
  assert.match(raster, /marginFeedDots\(input\.topMarginMm/);
});
