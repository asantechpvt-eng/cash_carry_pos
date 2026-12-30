// Slip font options (owner Dec 25, 2026, teen orders ek sath):
// "slip mein font family bhi aur font weight bhi [options] add
// karne hain" aur "headings agar bold na karni hon slip mein
// to normal font ka option ho — headings ke liye bold normal
// choose karne ka option bhi slip settings mein add karna hai."
//
// Fixed design waisa hi rehta hai (templates khatam, layout /
// pitch / spacing / logo sab pinned) — sirf ye teen cheezein
// owner-adjustable hain: font family, font weight, headings
// bold ya normal. Ye pins lock karte hain ke (1) teeno options
// normalize mein survive karte hain aur validate/clamp hote
// hain, (2) HTML slip asal mein inhe apply karti hai, (3)
// default (sans / normal / headings bold) par standard slip
// bilkul waisi hi rehti hai, (4) baaki design fields ab bhi
// pinned hain.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sampleReceiptData } from "./retail-direct-print.ts";
import { retailReceiptHtml } from "./retail-slip-html.ts";
import {
  FIXED_SLIP_DESIGN,
  fontFamilyCss,
  headingWeightCss,
  normalizePrinterSettings,
  slipDesignOf,
} from "./retail-printer-settings.ts";

const receipt = sampleReceiptData("Alkareem Cash and Carry", {
  name: "Branch 1",
  address: "Chona wala Road, Hasilpur, 62F",
  phone: "03218852041, 03014862590",
});

test("font options: family, weight aur headings choice normalize mein survive karte hain", () => {
  const s = normalizePrinterSettings({
    fontFamily: "serif",
    fontWeightValue: 700,
    headingsBold: false,
  });
  assert.equal(s.fontFamily, "serif");
  assert.equal(s.fontWeightValue, 700);
  assert.equal(s.fontWeight, "bold");
  assert.equal(s.headingsBold, false);
  // Defaults = standard slip.
  const d = normalizePrinterSettings({});
  assert.equal(d.fontFamily, FIXED_SLIP_DESIGN.fontFamily);
  assert.equal(d.fontWeightValue, FIXED_SLIP_DESIGN.fontWeightValue);
  assert.equal(d.headingsBold, true);
});

test("font options: junk values safe fallback par girte hain, print kabhi nahi rukta", () => {
  const s = normalizePrinterSettings({
    fontFamily: "comic-sans",
    fontWeightValue: "heavy",
    headingsBold: "no",
  });
  assert.equal(s.fontFamily, FIXED_SLIP_DESIGN.fontFamily);
  assert.equal(s.fontWeightValue, 400);
  assert.equal(s.headingsBold, true);
  // Weight hamesha 100-900 ke andar clamp hota hai.
  assert.equal(normalizePrinterSettings({ fontWeightValue: 5000 }).fontWeightValue, 900);
  assert.equal(normalizePrinterSettings({ fontWeightValue: 5 }).fontWeightValue, 100);
});

test("font options: baaki design ab bhi pinned fixed hai", () => {
  const s = normalizePrinterSettings({
    fontFamily: "mono",
    fontWeightValue: 800,
    headingsBold: false,
    template: "premium",
    lineSpacingValue: 2.2,
    fontSizePt: 19,
    logoWidthMm: 60,
    bottomFeedLines: -20,
  });
  assert.equal(s.template, "classic");
  assert.equal(s.lineSpacingValue, 1.5);
  assert.equal(s.fontSizePt, 13);
  assert.equal(s.logoWidthMm, 20);
  assert.equal(s.bottomFeedLines, 5);
  // Aur adjustable teenon phir bhi apni jagah par hain.
  assert.equal(s.fontFamily, "mono");
  assert.equal(s.fontWeightValue, 800);
  assert.equal(s.headingsBold, false);
  const design = slipDesignOf(s);
  assert.equal(design.fontFamily, "mono");
  assert.equal(design.headingsBold, false);
});

test("font options: headingWeightCss bold par >=700, normal par body weight", () => {
  assert.equal(headingWeightCss(normalizePrinterSettings({})), 700);
  assert.equal(
    headingWeightCss(normalizePrinterSettings({ headingsBold: false })),
    400,
  );
  assert.equal(
    headingWeightCss(
      normalizePrinterSettings({ headingsBold: false, fontWeightValue: 300 }),
    ),
    300,
  );
  assert.equal(
    headingWeightCss(normalizePrinterSettings({ fontWeightValue: 800 })),
    800,
  );
});

test("font options: HTML slip family + weight asal mein apply karti hai", () => {
  const html = retailReceiptHtml(receipt, {
    bill: false,
    settings: normalizePrinterSettings({
      fontFamily: "serif",
      fontWeightValue: 300,
    }),
  });
  assert.ok(html.includes(`font-family: ${fontFamilyCss("serif")}`), "serif family missing");
  assert.ok(html.includes("font-weight: 300"), "body weight 300 missing");
});

test("font options: headings normal par column headings + saved box body weight par", () => {
  const html = retailReceiptHtml(receipt, {
    bill: false,
    settings: normalizePrinterSettings({ headingsBold: false }),
  });
  // Column heading row ab 700 par nahi — body weight 400 par.
  assert.ok(html.includes("font-weight:400;padding:4px 2px;\">ITEM NAME"), "ITEM NAME heading still bold");
  // Default (headings bold) par wahi purani bold heading.
  const bold = retailReceiptHtml(receipt, {
    bill: false,
    settings: normalizePrinterSettings({}),
  });
  assert.ok(bold.includes("font-weight:700;padding:4px 2px;\">ITEM NAME"), "default ITEM NAME heading changed");
});

test("font options: Printers page par teeno controls mojood hain", () => {
  const card = readFileSync(
    new URL("../app/retail/settings/PrintersCard.tsx", import.meta.url),
    "utf8",
  );
  assert.match(card, /Slip font/);
  assert.match(card, /aria-label="Slip font family"/);
  assert.match(card, /aria-label="Slip font weight"/);
  assert.match(card, /aria-label="Slip headings style"/);
  assert.match(card, /headingsBold/);
});
