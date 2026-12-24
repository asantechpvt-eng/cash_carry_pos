// Slip spacing floor pin (owner Dec 24 doosri audit: "by
// default bhi slip bilkul perfect aaye aur template wali bhi
// apply ho"). Har template preset + default + haath se likhi
// spacing extremes par dono text builders ke asal bytes:
// line spacing kabhi glyph height se kam nahi (overlap
// namumkin), ESC e / ESC E kabhi nahi, GS ! double-height
// sirf bill ki NET AMOUNT line par.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { retailReceiptText } from "./retail-slip-text.ts";
import { slipTextWithSettings, sampleReceiptData } from "./retail-direct-print.ts";
import {
  DEFAULT_PRINTER_SETTINGS,
  SLIP_TEMPLATES,
  applySlipTemplate,
  normalizePrinterSettings,
  type RetailPrinterSettings,
} from "./retail-printer-settings.ts";

function esc3Values(bytes: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < bytes.length - 2; i++) {
    if (bytes.charCodeAt(i) === 0x1b && bytes[i + 1] === "3") out.push(bytes.charCodeAt(i + 2));
  }
  return out;
}
function gsBangValues(bytes: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < bytes.length - 2; i++) {
    if (bytes.charCodeAt(i) === 0x1d && bytes[i + 1] === "!") out.push(bytes.charCodeAt(i + 2));
  }
  return out;
}
const glyphHeight = (s: RetailPrinterSettings) => (s.fontSize === "small" ? 17 : 24);

function auditSettings(label: string, s: RetailPrinterSettings) {
  const receipt = sampleReceiptData("Alkareem Cash and Carry", null);
  const bill = retailReceiptText(receipt, { bill: false, settings: s, logo: false });
  const pay = slipTextWithSettings("SUPPLIER PAYMENT\nItem line one\nItem line two", s);
  for (const [name, bytes] of [["bill", bill], ["payment", pay]] as const) {
    assert.ok(!bytes.includes("\x1be"), `${label}/${name}: ESC e (reverse feed) mojood hai`);
    assert.ok(!bytes.includes("\x1bE"), `${label}/${name}: ESC E (double strike) mojood hai`);
    const spacings = esc3Values(bytes);
    const eff = spacings.length ? Math.min(...spacings) : 30; // ESC 3 na ho to printer default ~30
    const need = glyphHeight(s);
    assert.ok(eff >= need, `${label}/${name}: spacing ${eff} < glyph height ${need} (fontSize=${s.fontSize}, spacingValue=${s.lineSpacingValue})`);
    if (name === "bill" && s.fontSize === "large") {
      assert.ok(eff >= 54, `${label}/bill: large par spacing ${eff} < 54`);
    }
    const gs = gsBangValues(bytes);
    if (name === "payment") {
      assert.ok(gs.every((v) => v === 0), `${label}/payment: GS ! ${gs} — payment slip par double size nahi hona chahiye`);
    } else {
      const dbl = gs.filter((v) => (v & 0x01) !== 0);
      assert.ok(dbl.length <= 1, `${label}/bill: double-height GS ! ${dbl.length} dafa (sirf NET par 1 hona chahiye)`);
    }
  }
}

test("audit: default settings perfect", () => {
  auditSettings("default", normalizePrinterSettings(DEFAULT_PRINTER_SETTINGS));
});

test("audit: har template preset perfect", () => {
  for (const t of SLIP_TEMPLATES) {
    auditSettings(`template-${t.key}`, applySlipTemplate(DEFAULT_PRINTER_SETTINGS, t.key));
  }
});

test("audit: typed spacing extremes Font A par bhi overlap na de", () => {
  for (const v of [1.0, 1.1, 1.25, 1.3, 2.2]) {
    auditSettings(`typed-${v}`, normalizePrinterSettings({ ...DEFAULT_PRINTER_SETTINGS, lineSpacingValue: v, fontSizePt: 13 }));
  }
  for (const v of [1.0, 2.2]) {
    auditSettings(`typed-small-${v}`, normalizePrinterSettings({ ...DEFAULT_PRINTER_SETTINGS, lineSpacingValue: v, fontSizePt: 11 }));
    auditSettings(`typed-large-${v}`, normalizePrinterSettings({ ...DEFAULT_PRINTER_SETTINGS, lineSpacingValue: v, fontSizePt: 16 }));
  }
});

test("test print ki sample line slip ke prefix se pehle nahi jaati", () => {
  const src = readFileSync(new URL("./retail-direct-print.ts", import.meta.url), "utf8");
  assert.ok(
    src.includes('"\\x1ba\\x01*** TEST PRINT - SAMPLE SLIP ***\\n" + text'),
    "test line apne centre mode ke sath jaani chahiye",
  );
  assert.ok(
    !src.includes('centerTestLine("*** TEST PRINT'),
    "purana prepend (prefix se pehle) wapas nahi aana chahiye",
  );
});

test("audit: negative feeds par koi reverse feed nahi, 58mm bhi theek", () => {
  auditSettings("negfeed", normalizePrinterSettings({ ...DEFAULT_PRINTER_SETTINGS, bottomFeedLines: -30, topFeedLines: -5 }));
  auditSettings("58mm", normalizePrinterSettings({ ...DEFAULT_PRINTER_SETTINGS, paperWidthMm: 58 }));
  auditSettings("58mm-small", normalizePrinterSettings({ ...DEFAULT_PRINTER_SETTINGS, paperWidthMm: 58, fontSizePt: 11 }));
});
