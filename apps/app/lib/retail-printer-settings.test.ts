// Printer configuration (owner Dec 22, 2026): complete per-PC
// printer settings + slip design popup. Defaults must match the
// slip as it prints today; a PC's own settings always win over
// shop defaults/sync; templates, margins, font, logo, copies
// and header/footer text reach the text slip, the HTML slip and
// the preview. Run: node --test lib/retail-printer-settings.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DEFAULT_PRINTER_SETTINGS,
  SLIP_TEMPLATES,
  MAX_HEADER_LINES,
  addHeaderLineDraft,
  applySlipTemplate,
  moveHeaderLineDraft,
  canEditPrinterSettings,
  charsPerLine,
  effectiveCopies,
  fontFamilyCss,
  normalizePrinterSettings,
  resolvePrinterSettings,
  slipDesignOf,
  withShopSlipDesign,
} from "./retail-printer-settings.ts";
import { retailReceiptText } from "./retail-slip-text.ts";
import { retailReceiptHtml } from "./retail-slip-html.ts";
import { alkareemLogoRasterBase64 } from "./retail-slip-logo.ts";
import { retailReceiptToReceiptData } from "./retail-classic-print.ts";
import { shapeRetailReceipt, type RawRetailSale } from "./retail-receipt.ts";

const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");

function receiptData() {
  const sale = {
    id: "11111111-2222-3333-4444-555555555555",
    counter_no: 1,
    payment_method: "cash",
    subtotal_paisa: 50000,
    discount_paisa: 0,
    total_paisa: 50000,
    given_paisa: 50000,
    change_paisa: 0,
    created_at: "2026-12-22T10:00:00.000Z",
    tenant_name: "Alkareem Cash and Carry",
    branch_name: "Branch 1",
    cashier_name: "Usman",
    items: [
      {
        product_name: "Sample Item",
        unit_name: "Piece",
        qty: 2,
        unit_price_paisa: 25000,
        discount_paisa: 0,
        line_total_paisa: 50000,
      },
    ],
  } as unknown as RawRetailSale;
  return retailReceiptToReceiptData(shapeRetailReceipt(sale));
}

test("defaults match today's slip: 80mm Font A normal, logo on, 1 copy, cut on", () => {
  const d = DEFAULT_PRINTER_SETTINGS;
  assert.equal(d.paperWidthMm, 80);
  assert.equal(d.template, "classic");
  assert.equal(d.fontSize, "normal");
  assert.equal(d.fontWeight, "normal");
  assert.equal(d.logo, true);
  assert.equal(d.logoSize, "normal");
  assert.equal(d.copies, 1);
  assert.equal(d.autoCut, true);
  assert.equal(d.bottomFeedLines, 5); // owner Dec 23: bottom space 5 theek
  assert.equal(charsPerLine(d), 46);
  assert.equal(charsPerLine({ ...d, paperWidthMm: 58 }), 30);
  const data = receiptData();
  const plain = retailReceiptText(data, { bill: false, logo: true });
  const withDefaults = retailReceiptText(data, {
    bill: false,
    logo: true,
    settings: d,
  });
  assert.equal(withDefaults, plain + "\x1bd\x05", "default settings = today's slip + bottom space 5");
  assert.doesNotMatch(plain, /Piece/);
});

test("normalize clamps every field to a safe range", () => {
  const s = normalizePrinterSettings({
    copies: 99,
    bottomFeedLines: -4,
    topFeedLines: 50,
    leftMarginMm: 99,
    rightMarginMm: 1.3,
    paperWidthMm: 999,
    fontSize: "huge",
    template: "fancy",
    headerText: "  Hello  \n\n World ",
  });
  assert.equal(s.copies, 5);
  assert.equal(s.bottomFeedLines, -4);
  assert.equal(s.topFeedLines, 50);
  assert.equal(s.leftMarginMm, 10);
  assert.equal(s.rightMarginMm, 1.5);
  assert.equal(s.paperWidthMm, 80);
  assert.equal(s.fontSize, "normal");
  assert.equal(s.template, "classic");
  assert.equal(s.headerText, "Hello\nWorld");
});

test("this PC wins over shop defaults; no local save uses shop names", () => {
  const local = normalizePrinterSettings({ billPrinter: "Counter POS-80" });
  const resolved = resolvePrinterSettings(local, { bill: "Main POS-80" });
  assert.equal(resolved.billPrinter, "Counter POS-80");
  const fresh = resolvePrinterSettings(null, {
    bill: "Main POS-80",
    label: "Label Printer",
    report: "HP LaserJet",
  });
  assert.equal(fresh.billPrinter, "Main POS-80");
  assert.equal(fresh.labelPrinter, "Label Printer");
  assert.equal(fresh.reportPrinter, "HP LaserJet");
});

test("templates apply presets without touching printer names or copies", () => {
  const base = normalizePrinterSettings({
    billPrinter: "POS-80",
    copies: 2,
    headerText: "Offer",
  });
  const premium = applySlipTemplate(base, "premium");
  assert.equal(premium.fontWeight, "bold");
  assert.equal(premium.logoSize, "large");
  assert.equal(premium.billPrinter, "POS-80");
  assert.equal(premium.copies, 2);
  assert.equal(premium.headerText, "Offer");
  const compact = applySlipTemplate(base, "compact");
  assert.equal(compact.fontSize, "small");
  assert.equal(compact.lineSpacing, "tight");
  assert.ok(charsPerLine(compact) > 46, "compact fits more per line");
  const classic = applySlipTemplate(premium, "classic");
  assert.equal(classic.fontWeight, "normal");
  assert.equal(classic.logoSize, "normal");
});

test("text slip: margins, font, spacing, top/bottom feed, header/footer", () => {
  const data = receiptData();
  const settings = normalizePrinterSettings({
    leftMarginMm: 4,
    rightMarginMm: 4,
    fontSize: "small",
    lineSpacing: "loose",
    topFeedLines: 2,
    bottomFeedLines: 3,
    headerText: "Home delivery available",
    footerText: "Thank you for shopping",
  });
  const text = retailReceiptText(data, { bill: false, logo: true, settings });
  assert.ok(text.startsWith("\x1ba\x00\x1dL\x20\x00\x1bM\x01"), "alignment reset + left margin + Font B");
  assert.ok(text.includes("\x1b3\x24"), "loose line spacing 36");
  assert.ok(text.includes("\x1bd\x02"), "top feed 2");
  assert.ok(text.endsWith("\x1bd\x03"), "bottom feed 3");
  assert.match(text, /Home delivery available/);
  assert.match(text, /Thank you for shopping/);
  const width = charsPerLine(settings);
  const printable = text
    .replace(/\x1b[EM3d]./g, "")
    .replace(/\x1d[L!].{0,2}/g, "");
  for (const line of printable.split("\n")) {
    assert.ok(line.length <= width, `line too wide: ${line}`);
  }
});

test("text slip: bold weight prints single-strike (Dec 24), large font, 58mm, templates differ", () => {
  const data = receiptData();
  const bold = retailReceiptText(data, {
    bill: false,
    settings: normalizePrinterSettings({ fontWeight: "bold" }),
  });
  // Dec 24: koi font weight ESC E nahi bhejta — double-strike
  // har line ko double print karta tha (owner photo).
  assert.ok(bold.startsWith("\x1ba\x00") && !bold.includes("\x1bE"), "bold weight: no ESC E double-strike anywhere");
  const large = retailReceiptText(data, {
    bill: false,
    settings: normalizePrinterSettings({ fontSize: "large" }),
  });
  // Dec 24 overlap fix: large par double-height SIRF NET
  // AMOUNT line par (\x1d!\x11), poori slip par \x1d!\x01
  // kabhi nahi — wohi purana prefix har line ko agli par
  // charhata tha. Aur ESC 3 spacing >= 54 dots lazmi.
  assert.ok(!large.includes("\x1d!\x01"), "large: no whole-slip double height");
  assert.ok(large.includes("\x1d!\x11"), "large: NET AMOUNT double width+height");
  const esc3 = large.indexOf("\x1b3");
  assert.ok(esc3 >= 0 && large.charCodeAt(esc3 + 2) >= 54, "large: ESC 3 spacing >= 54 dots");
  const small58 = retailReceiptText(data, {
    bill: false,
    settings: normalizePrinterSettings({ paperWidthMm: 58 }),
  });
  assert.ok(small58.includes("= ".repeat(15).trimEnd()), "58mm grid is 30 chars, spaced NET rule");
  const premium = retailReceiptText(data, {
    bill: false,
    settings: applySlipTemplate(DEFAULT_PRINTER_SETTINGS, "premium"),
  });
  assert.ok(premium.includes("# ".repeat(23).trimEnd()), "premium spaced title rule");
  const compact = retailReceiptText(data, {
    bill: false,
    settings: applySlipTemplate(DEFAULT_PRINTER_SETTINGS, "compact"),
  });
  assert.doesNotMatch(compact, /\|ITEM NAME/, "compact has no box frame");
});

test("HTML slip + preview: logo on/off/size, header/footer, font, width", () => {
  const data = receiptData();
  const on = retailReceiptHtml(data, {
    bill: false,
    settings: normalizePrinterSettings({ logoSize: "large" }),
  });
  assert.match(on, /width:216px/, "large logo in preview/HTML");
  const off = retailReceiptHtml(data, {
    bill: false,
    settings: normalizePrinterSettings({
      logo: false,
      headerText: "Header line",
      footerText: "Footer line",
      fontWeight: "normal",
      paperWidthMm: 58,
    }),
  });
  assert.doesNotMatch(off, /<img/, "logo off = no logo image");
  assert.match(off, /Alkareem Cash and Carry/, "shop name prints instead");
  assert.match(off, /Header line/);
  assert.match(off, /Footer line/);
  assert.match(off, /width:260px/, "58mm HTML width");
});

test("logo raster: native m=0 exact mm size, alignment reset tail", () => {
  // Owner Dec 23: template apply nahi, logo nahi, atak atak.
  // GS v 0 m=3 firmware scaling is gone (this clone drops it,
  // logo missing on paper); the bitmap is resampled here to the
  // exact logoWidthMm, native m=0, ESC a centre + ESC a 0 tail.
  const normal = Buffer.from(alkareemLogoRasterBase64("normal"), "base64");
  const large = Buffer.from(alkareemLogoRasterBase64("large"), "base64");
  const small = Buffer.from(alkareemLogoRasterBase64(16), "base64");
  for (const [name, r] of [["normal", normal], ["large", large], ["small", small]] as const) {
    assert.equal(r[6], 0, `${name} GS v 0 native m=0`);
    assert.deepEqual([...r.subarray(0, 3)], [0x1b, 0x61, 0x01], `${name} centred`);
    assert.deepEqual([...r.subarray(r.length - 3)], [0x1b, 0x61, 0x00], `${name} alignment reset`);
  }
  assert.equal(normal[7], 20, "normal 20mm = 160 dots = 20 bytes/row");
  assert.equal(small[7], 16, "16mm = 128 dots = 16 bytes/row");
  assert.ok(small.length < normal.length && normal.length < large.length, "size order");
  assert.ok(normal.length < 2_000, `normal logo light: ${normal.length}`);
});

test("copies: settings count, higher per-bill count wins", () => {
  const s = normalizePrinterSettings({ copies: 2 });
  assert.equal(effectiveCopies(s, 1), 2);
  assert.equal(effectiveCopies(s, 3), 3);
  assert.equal(effectiveCopies(DEFAULT_PRINTER_SETTINGS, undefined), 1);
});

test("permission: owner always, counter with tick, nobody without", () => {
  assert.equal(canEditPrinterSettings("owner", []), true);
  assert.equal(canEditPrinterSettings("cashier", ["printer_settings"]), true);
  assert.equal(canEditPrinterSettings("cashier", ["sell"]), false);
  assert.equal(canEditPrinterSettings("cashier", null), false);
});

test("wiring: popup, per-PC save, sync exclusion, all print paths", () => {
  const card = read("../app/retail/settings/PrintersCard.tsx");
  assert.match(card, /Open slip design settings/);
  assert.match(card, /Live slip preview/);
  assert.match(card, /SLIP_TEMPLATES/);
  assert.equal(SLIP_TEMPLATES.length, 10);
  assert.deepEqual(SLIP_TEMPLATES.map((t) => t.label), ["Classic","Premium","Compact","Modern","Minimal","Boxed","Elegant","Bold","Narrow","Ledger"]);
  assert.match(card, /writeLocalPrinterSettings/);
  assert.match(card, /Reset to default design/);
  assert.match(card, /Test full slip/);
  assert.match(card, /lg:grid-cols-\[minmax\(0,1fr\)_430px\]/, "controls left, preview right");
  const direct = read("./retail-direct-print.ts");
  assert.match(direct, /effectivePrinterSettings/);
  assert.match(direct, /settings\.autoCut/);
  assert.match(direct, /effectiveCopies/);
  assert.match(direct, /"normal" \| "bold" \| "logo" \| "full"/);
  const sync = read("./offline-sync-tables.ts");
  assert.match(sync, /printer_settings excluded/);
  assert.doesNotMatch(sync, /table: "printer_settings"/);
  const perms = read("./retail-permissions-core.ts");
  assert.match(perms, /key: "printer_settings"/);
  assert.match(perms, /legacyRoles: \["owner", "supervisor", "cashier"\]/);
  const route = read("../app/api/settings/printers/route.ts");
  assert.match(route, /requirePermission\(session, "printer_settings"\)/);
  assert.match(route, /requireRole\(session, \["owner"\]\)/, "shop defaults owner-only");
});

test("owner Dec 22: manual font/logo/spacing, minus margin, header lines layouts", () => {
  const s = normalizePrinterSettings({
    fontWeight: "extrabold", fontFamily: "serif", fontSizePt: 17,
    logoWidthMm: 42, lineSpacingValue: 1.9,
    leftMarginMm: -2, rightMarginMm: -1,
    headerLines: ["Timing 9-11", "0300-1234567", "Home delivery"],
    headerLayout: "inline", headerAlign: "left",
  });
  assert.equal(s.fontWeight, "extrabold");
  assert.equal(s.fontFamily, "serif");
  assert.equal(s.fontSize, "large");
  assert.equal(s.logoWidthMm, 42);
  assert.equal(s.leftMarginMm, -2);
  assert.equal(s.headerLayout, "inline");
  assert.equal(s.headerText, "Timing 9-11\n0300-1234567\nHome delivery");
  assert.ok(charsPerLine(s) > charsPerLine(normalizePrinterSettings({})));
});

test("owner Dec 22: Add header line keeps the new empty line while editing", () => {
  // The button looked dead: update() normalized [...lines, ""]
  // and the empty line was filtered out before it ever showed.
  // The editing draft must keep it; only preview/save clean it.
  assert.deepEqual(addHeaderLineDraft([]), [""]);
  assert.deepEqual(addHeaderLineDraft(["Timing 9-11"]), ["Timing 9-11", ""]);
  const full = Array.from({ length: MAX_HEADER_LINES }, (_, i) => `L${i}`);
  assert.equal(addHeaderLineDraft(full).length, MAX_HEADER_LINES);
  assert.deepEqual(moveHeaderLineDraft(["a", "", "b"], 1, 1), ["a", "b", ""]);
  assert.deepEqual(moveHeaderLineDraft(["a", "b"], 0, -1), ["a", "b"]);
  // Cleaned copy for preview/save still drops empties/spaces.
  const s = normalizePrinterSettings({ headerLines: [" Timing 9-11 ", "", "  "] });
  assert.deepEqual(s.headerLines, ["Timing 9-11"]);
  // Wiring: the card edits the draft, not the cleaned settings.
  const card = read("../app/retail/settings/PrintersCard.tsx");
  assert.match(card, /addHeaderLineDraft\(headerLines\)/);
  assert.match(card, /headerDraft \?\? settings\.headerLines/);
  assert.doesNotMatch(card, /headerLines: \[\.\.\.settings\.headerLines, ""\]/);
});

test("owner Dec 22: margin minus mein de sakun — all four sides", () => {
  const s = normalizePrinterSettings({
    leftMarginMm: -6, rightMarginMm: -3.5,
    topFeedLines: -50, bottomFeedLines: -50,
  });
  assert.equal(s.leftMarginMm, -6);
  assert.equal(s.rightMarginMm, -3.5);
  assert.equal(s.topFeedLines, -50);
  assert.equal(s.bottomFeedLines, -50);
  // Beyond the safe range clamps, never breaks the slip.
  const over = normalizePrinterSettings({
    leftMarginMm: -99, rightMarginMm: 99,
    topFeedLines: -999, bottomFeedLines: -9999,
  });
  assert.equal(over.leftMarginMm, -6);
  assert.equal(over.rightMarginMm, 10);
  assert.equal(over.topFeedLines, -999);
  assert.equal(over.bottomFeedLines, -9999);
  // Minus margins widen the printed grid.
  assert.ok(charsPerLine(s) > charsPerLine(normalizePrinterSettings({})));
  // The popup field must keep the typed "-" draft, not snap back.
  const card = read("../app/retail/settings/PrintersCard.tsx");
  assert.match(card, /NumberDraftField/);
  assert.match(card, /draft \?\? String\(value\)/);
  assert.match(card, /-9999, 9999/);
  assert.match(card, /bottomFeedLines\)\) \* 2/);
});

test("owner Dec 22: manual font weight 100-900, more families, clean 1.45", () => {
  const s = normalizePrinterSettings({ fontWeightValue: 650, fontFamily: "geometric", lineSpacingValue: 1.4500000000000002 });
  assert.equal(s.fontWeightValue, 650);
  assert.equal(s.fontWeight, "semibold");
  assert.equal(s.fontFamily, "geometric");
  assert.equal(String(s.lineSpacingValue), "1.45");
  assert.equal(normalizePrinterSettings({ fontWeightValue: 50 }).fontWeightValue, 100);
  assert.equal(normalizePrinterSettings({ fontWeightValue: 1200 }).fontWeightValue, 900);
  assert.equal(normalizePrinterSettings({ fontWeight: "bold" }).fontWeightValue, 700);
  for (const f of ["modern", "clean", "narrow", "geometric", "classic-serif", "slab", "typewriter"] as const) {
    assert.equal(normalizePrinterSettings({ fontFamily: f }).fontFamily, f);
    assert.ok(fontFamilyCss(f).length > 5);
  }
  const card = read("../app/retail/settings/PrintersCard.tsx");
  assert.match(card, /Font weight \(type your own\)/);
  assert.match(card, /100 to 900/);
  assert.match(card, /Classic Serif/);
  assert.match(card, /Typewriter/);
});

test("owner Dec 22: shop-wide design applies on a PC that never picked it", () => {
  // Owner picks Premium on live; a counter PC still has Classic
  // saved locally (or nothing). The shop design must win for the
  // design fields while the counter keeps its own printer name.
  const ownerPc = applySlipTemplate(normalizePrinterSettings({}), "premium");
  const design = slipDesignOf(ownerPc);
  const counterPc = normalizePrinterSettings({ billPrinter: "POS-80", copies: 2, template: "classic" });
  const applied = withShopSlipDesign(counterPc, design);
  assert.equal(applied.template, "premium");
  assert.equal(applied.fontWeightValue, 700);
  assert.equal(applied.billPrinter, "POS-80");
  assert.equal(applied.copies, 2);
  // No shop design saved yet -> this PC's design stands.
  assert.equal(withShopSlipDesign(counterPc, null).template, "classic");
  // Payload proof: the printed text slip changes with the design.
  const receipt = {
    tenant_name: "Alkareem Cash and Carry", branch_name: "Branch 1",
    branch_address: "Chona wala Road, Hasilpur, 62F", branch_phone: "03218852041",
    header: null, footer: null, currency_symbol: "Rs", paper_width_mm: 80,
    receipt_language: "en", show_tax_breakdown: false, order_number: 17,
    order_label: "17", trading_day: "", type: "sale", table_name: null,
    status: "paid", status_label: "Paid", cashier_name: null,
    created_at: new Date().toISOString(), paid_at: null,
    lines: [{ name: "Sample Item", name_ur: null, variant: null, addons: [], qty: 1, unit_price_paisa: 10000, line_discount_paisa: 0, line_total_paisa: 10000, tax_rate_percent: "0", tax_paisa: 0, kot_round: 0 }],
    subtotal_paisa: 10000, discount: { name: null, reason: null, amount_paisa: 0 },
    saved_paisa: 0, service_charges: [], tax_percent_override: null,
    tax_breakdown: null, tax_total_paisa: 0, grand_total_paisa: 10000,
    customer: { name: "Walking Customer", phone: "" },
    payments: [{ method: "Cash", type: "cash", amount_paisa: 10000, tendered_paisa: 10000, change_paisa: 0 }],
    change_paisa: 0, fbr: null, copies: 1,
  } as never;
  const classicText = retailReceiptText(receipt, { bill: true, settings: counterPc });
  const premiumText = retailReceiptText(receipt, { bill: true, settings: applied });
  assert.notEqual(premiumText, classicText);
  assert.match(premiumText, /(# ){10,}/);
  // Wiring pins: save writes the design shop-wide, print reads it.
  const card = read("../app/retail/settings/PrintersCard.tsx");
  assert.match(card, /slipDesign: slipDesignOf\(saved\)/);
  const direct = read("./retail-direct-print.ts");
  assert.match(direct, /fetchShopSlipDesign/);
  assert.match(direct, /withShopSlipDesign\(/);
  const route = read("../app/api/settings/printers/route.ts");
  assert.match(route, /retail_slip_design/);
});

test("owner Dec 23: counter without tick still reads shop design, save not PIN-blocked, test slip labelled sample", () => {
  const route = read("../app/api/settings/printers/route.ts");
  assert.match(route, /designOnly/);
  assert.match(route, /printers: null, slipDesign: designRow/);
  assert.doesNotMatch(route, /requireRole\(session, \["owner"\], \{ pin: true \}\)/);
  const direct = read("./retail-direct-print.ts");
  assert.match(direct, /TEST PRINT - SAMPLE SLIP/);
  assert.match(direct, /clearShopSlipDesignCache/);
  const card = read("../app/retail/settings/PrintersCard.tsx");
  assert.match(card, /clearShopSlipDesignCache\(\)/);
});
