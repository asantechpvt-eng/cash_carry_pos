// One fixed slip design (owner Dec 25, 2026: "slip templates
// khatam karo... ek professional tareeqa jis mein slip hamesha
// perfect nikle"). The template system is gone: whatever any PC
// or server has saved — template, spacing, logo size,
// header/footer lines — the printed slip bytes are ALWAYS
// the one verified Classic profile. These pins fail if any
// saved design value can reach the printer again. (Font
// family/weight, headings bold/normal and the four margins
// are the owner's own adjustable options from later the same
// day — they are pinned in their own test files, not here.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { retailReceiptText } from "./retail-slip-text.ts";
import { sampleReceiptData, slipTextWithSettings } from "./retail-direct-print.ts";
import {
  FIXED_SLIP_DESIGN,
  applySlipTemplate,
  normalizePrinterSettings,
  slipDesignOf,
  withShopSlipDesign,
  type RetailPrinterSettings,
} from "./retail-printer-settings.ts";

const receipt = sampleReceiptData("Alkareem Cash and Carry", {
  name: "Branch 1",
  address: "Chona wala Road, Hasilpur, 62F",
  phone: "03218852041, 03014862590",
});

const JUNK_SETTINGS: Record<string, unknown>[] = [
  { template: "minimal", lineSpacingValue: 2.2, fontSizePt: 11.5, logoWidthMm: 16, logo: false },
  { template: "premium", fontWeightValue: 700, fontSizePt: 14, lineSpacingValue: 1.25 },
  { template: "compact", fontSizePt: 11, lineSpacingValue: 1.0 },
  { template: "bold", fontWeightValue: 800, fontSizePt: 16, lineSpacingValue: 2.2, bottomFeedLines: -30 },
  { template: "narrow", fontSizePt: 12, lineSpacingValue: 1.3, headerLines: ["EXTRA LINE"], footerText: "EXTRA FOOTER" },
  { template: "ledger", fontWeightValue: 600, logo: false, topFeedLines: 9 },
  { template: "modern", fontSizePt: 20, lineSpacingValue: 1.6, logoWidthMm: 70 },
];

function slipBytes(settings: RetailPrinterSettings): string {
  return retailReceiptText(receipt, {
    bill: false,
    printBalance: true,
    logo: true,
    settings,
  });
}

test("fixed design: every junk settings object prints byte-identical slip", () => {
  const reference = slipBytes(normalizePrinterSettings({}));
  for (const junk of JUNK_SETTINGS) {
    const out = slipBytes(normalizePrinterSettings(junk));
    assert.equal(out, reference, `settings ${JSON.stringify(junk)} changed the slip`);
  }
});

test("fixed design: no settings at all prints the same slip (default = fixed)", () => {
  const withSettings = slipBytes(normalizePrinterSettings({}));
  const without = retailReceiptText(receipt, {
    bill: false,
    printBalance: true,
    logo: true,
    settings: null,
  });
  assert.equal(without, withSettings);
});

test("fixed design: byte profile is the verified clean one", () => {
  const out = slipBytes(normalizePrinterSettings({}));
  // ESC 3 30 always present exactly once (fixed pitch, never
  // inherited printer state).
  const esc3 = [...out.matchAll(/\x1b3(.)/g)].map((m) => m[1].charCodeAt(0));
  assert.deepEqual(esc3, [30]);
  // No double-strike modes anywhere.
  assert.ok(!out.includes("\x1bE"), "ESC E present");
  assert.ok(!out.includes("\x1bG"), "ESC G present");
  assert.ok(!out.includes("\x1be"), "ESC e reverse feed present");
  // GS ! only around the NET AMOUNT line (on 0x10, off 0x00).
  const gs = [...out.matchAll(/\x1d!(.)/g)].map((m) => m[1].charCodeAt(0));
  assert.deepEqual(gs, [0x10, 0x00]);
  // No Font B switch (fixed design is Font A).
  assert.ok(!out.includes("\x1bM\x01"), "ESC M 1 present");
  // Classic box present.
  assert.ok(out.includes("+" + "-".repeat(44) + "+"), "classic box missing");
  assert.ok(out.includes("YOU HAVE SAVED"), "saved box missing");
});

test("fixed design: applySlipTemplate can no longer change anything", () => {
  const base = normalizePrinterSettings({});
  for (const t of ["classic", "premium", "compact", "modern", "minimal", "boxed", "elegant", "bold", "narrow", "ledger"] as const) {
    assert.deepEqual(applySlipTemplate(base, t), base, `template ${t} changed settings`);
  }
});

test("fixed design: shop design is ignored, slipDesignOf is the fixed profile", () => {
  const local = normalizePrinterSettings({ billPrinter: "POS-80" });
  const merged = withShopSlipDesign(local, {
    template: "minimal",
    lineSpacingValue: 2.2,
    fontSizePt: 11.5,
    logo: false,
  });
  assert.deepEqual(merged, local);
  const design = slipDesignOf(normalizePrinterSettings({ template: "bold", fontWeightValue: 800 }));
  assert.equal(design.template, FIXED_SLIP_DESIGN.template);
  assert.equal(design.lineSpacingValue, FIXED_SLIP_DESIGN.lineSpacingValue);
  // Font weight is the owner's own option now (Dec 25, later
  // the same day) — it survives; template/spacing stay fixed.
  assert.equal(design.fontWeightValue, 800);
  assert.equal(design.logo, true);
  assert.equal(design.logoWidthMm, 20);
});

test("fixed design: payment/ledger slips use the same fixed pitch", () => {
  const junk = normalizePrinterSettings({ template: "compact", lineSpacingValue: 1.0, fontSizePt: 11 });
  const out = slipTextWithSettings("LINE ONE\nLINE TWO", junk);
  assert.ok(out.includes("\x1b3" + String.fromCharCode(30)), "ESC 3 30 missing");
  assert.ok(out.includes("\x1bM\x00"), "Font A select missing");
  assert.ok(!out.includes("\x1bE"), "ESC E present");
});
