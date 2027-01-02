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
  pickAutoBillPrinter,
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
  assert.equal(withDefaults, plain, "default settings = fixed slip, byte-for-byte (Dec 25: default bhi wahi fixed design)");
  assert.doesNotMatch(plain, /Piece/);
});

test("normalize: machine fields clamp, design fields hamesha fixed (Dec 25 templates khatam)", () => {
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
  // Machine facts ab bhi is PC ke apne/clamped hain.
  assert.equal(s.copies, 5);
  assert.equal(s.paperWidthMm, 80);
  // Design fields saved value se nahi — hamesha fixed profile.
  assert.equal(s.template, "classic");
  assert.equal(s.fontSize, "normal");
  assert.equal(s.bottomFeedLines, 5);
  assert.equal(s.topFeedLines, 0);
  // Margins owner-adjustable hain (Dec 25, baad mein usi din):
  // 99 clamp hokar 10, 1.3 step par 1.5.
  assert.equal(s.leftMarginMm, 10);
  assert.equal(s.rightMarginMm, 1.5);
  assert.equal(s.lineSpacingValue, 1.5);
  assert.equal(s.headerText, "");
  assert.deepEqual(s.headerLines, []);
  assert.equal(s.logo, true);
  assert.equal(s.logoWidthMm, 20);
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

test("empty local naam shop default ko NAHI rokta (owner Dec 25: live par Not configured jab server par POS-80 save tha)", () => {
  // Is PC ka purana local save hai lekin bill printer kabhi
  // set nahi hua (khaali) — server ka save kiya naam hi lagega.
  const local = normalizePrinterSettings({ billPrinter: "", copies: 2 });
  const resolved = resolvePrinterSettings(local, { bill: "POS-80" });
  assert.equal(resolved.billPrinter, "POS-80");
  // Baaki local choices barkarar — sirf khaali naam bhara gaya.
  assert.equal(resolved.copies, 2);
  // Jo naam PC ne khud set kiya wohi jeetay ga, default nahi.
  const own = resolvePrinterSettings(
    normalizePrinterSettings({ billPrinter: "Counter POS-80" }),
    { bill: "POS-80" },
  );
  assert.equal(own.billPrinter, "Counter POS-80");
});

test("templates khatam (Dec 25): applySlipTemplate har naam par fixed design, names/copies barkarar", () => {
  const base = normalizePrinterSettings({
    billPrinter: "POS-80",
    copies: 2,
  });
  for (const t of ["classic", "premium", "compact", "modern", "minimal", "boxed", "elegant", "bold", "narrow", "ledger"] as const) {
    const applied = applySlipTemplate(base, t);
    assert.deepEqual(applied, base, `${t}: settings badal gayi`);
    assert.equal(applied.template, "classic");
    assert.equal(applied.billPrinter, "POS-80");
    assert.equal(applied.copies, 2);
  }
});

test("text slip: font/spacing fixed profile ke, margins owner ke (Dec 25)", () => {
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
  // Prefix: ESC a 0 + GS L 32 (owner ka left margin 4mm) +
  // ESC 3 30 (spacing fixed) — koi Font B (ESC M 1) nahi, koi
  // custom header/footer line nahi.
  assert.ok(text.startsWith("\x1ba\x00\x1dL\x20\x00\x1b3\x1e"), "prefix: margin 32 + spacing 30");
  assert.ok(!text.includes("\x1bM\x01"), "Font B kabhi nahi");
  assert.ok(text.endsWith("\x1bd\x05"), "fixed bottom feed 5");
  assert.doesNotMatch(text, /Home delivery available/);
  assert.doesNotMatch(text, /Thank you for shopping/);
  const width = charsPerLine(settings);
  assert.equal(width, 42);
  const printable = text
    .replace(/\x1b[EM3d]./g, "")
    .replace(/\x1d[L!].{0,2}/g, "");
  for (const line of printable.split("\n")) {
    assert.ok(line.length <= width, `line too wide: ${line}`);
  }
});

test("text slip: bold/large/template — sab par wahi fixed single-strike slip (Dec 24 + Dec 25)", () => {
  const data = receiptData();
  const plain = retailReceiptText(data, {
    bill: false,
    settings: normalizePrinterSettings({}),
  });
  const bold = retailReceiptText(data, {
    bill: false,
    settings: normalizePrinterSettings({ fontWeight: "bold" }),
  });
  assert.equal(bold, plain, "bold weight par bhi wahi fixed slip");
  assert.ok(!bold.includes("\x1bE"), "no ESC E double-strike anywhere");
  const large = retailReceiptText(data, {
    bill: false,
    settings: normalizePrinterSettings({ fontSize: "large" }),
  });
  assert.equal(large, plain, "large naam par bhi wahi fixed slip");
  assert.ok(!large.includes("\x1d!\x01"), "no whole-slip double height");
  assert.ok(!large.includes("\x1d!\x11"), "no double height at all — NET sirf double width");
  assert.ok(large.includes("\x1d!\x10"), "NET AMOUNT double width");
  const esc3 = large.indexOf("\x1b3");
  assert.ok(esc3 >= 0 && large.charCodeAt(esc3 + 2) === 30, "fixed ESC 3 30");
  // Paper width machine fact hai — 58mm par grid 30 chars.
  const small58 = retailReceiptText(data, {
    bill: false,
    settings: normalizePrinterSettings({ paperWidthMm: 58 }),
  });
  assert.ok(small58.includes("= ".repeat(15).trimEnd()), "58mm grid is 30 chars, spaced NET rule");
  const premium = retailReceiptText(data, {
    bill: false,
    settings: applySlipTemplate(DEFAULT_PRINTER_SETTINGS, "premium"),
  });
  assert.equal(premium, plain, "premium naam par bhi fixed Classic");
  const compact = retailReceiptText(data, {
    bill: false,
    settings: applySlipTemplate(DEFAULT_PRINTER_SETTINGS, "compact"),
  });
  assert.equal(compact, plain, "compact naam par bhi fixed Classic");
  assert.match(compact, /\|ITEM NAME/, "box frame hamesha hai");
});

test("HTML slip + preview: design hamesha fixed — logo on 20mm, custom lines nahi (Dec 25)", () => {
  const data = receiptData();
  const on = retailReceiptHtml(data, {
    bill: false,
    settings: normalizePrinterSettings({ logoSize: "large" }),
  });
  assert.match(on, /width:160px/, "fixed logo 20mm = 160px in preview/HTML");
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
  assert.match(off, /<img/, "logo off kaha jaye to bhi fixed design mein logo on hai");
  assert.doesNotMatch(off, /Header line/, "custom header line print nahi hoti");
  assert.doesNotMatch(off, /Footer line/, "custom footer line print nahi hoti");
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
  assert.match(card, /Open slip settings/);
  assert.match(card, /Live slip preview/);
  // Templates khatam (Dec 25): card mein koi template picker
  // ya design control nahi.
  assert.doesNotMatch(card, /SLIP_TEMPLATES/);
  assert.doesNotMatch(card, /applySlipTemplate/);
  assert.doesNotMatch(card, /Active slip template:/);
  assert.match(card, /Standard slip — one fixed design/);
  assert.match(card, /writeLocalPrinterSettings/);
  assert.doesNotMatch(card, /Reset to default design/);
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

test("owner Dec 25: logo/spacing/header lines pinned fixed — font weight aur margins adjustable, family pinned (Jan 2, 2027)", () => {
  const s = normalizePrinterSettings({
    fontWeight: "extrabold", fontFamily: "serif", fontSizePt: 17,
    logoWidthMm: 42, lineSpacingValue: 1.9,
    leftMarginMm: -2, rightMarginMm: -1,
    headerLines: ["Timing 9-11", "0300-1234567", "Home delivery"],
    headerLayout: "inline", headerAlign: "left",
  });
  // Font weight + margins: owner ne Dec 25 ko hi in ke
  // options maange thay — ye adjustable hain, baaki design
  // pinned fixed hai. Font family Jan 2, 2027 se pinned hai
  // (saved serif override khatam — purani slip wali face).
  assert.equal(s.fontWeight, "extrabold");
  assert.equal(s.fontWeightValue, 800);
  assert.equal(s.fontFamily, "typewriter");
  assert.equal(s.fontSize, "normal");
  assert.equal(s.fontSizePt, 13);
  assert.equal(s.logoWidthMm, 20);
  assert.equal(s.lineSpacingValue, 1.5);
  // Minus margins barkarar (slip widen hoti hai): grid 50.
  assert.equal(s.leftMarginMm, -2);
  assert.equal(s.rightMarginMm, -1);
  assert.equal(s.headerLayout, "one");
  assert.equal(s.headerAlign, "center");
  assert.equal(s.headerText, "");
  assert.deepEqual(s.headerLines, []);
  assert.equal(charsPerLine(s), 50);
});

test("header line draft helpers (Dec 22) ab bhi saaf hain — lekin settings mein lines pinned khaali (Dec 25)", () => {
  assert.deepEqual(addHeaderLineDraft([]), [""]);
  assert.deepEqual(addHeaderLineDraft(["Timing 9-11"]), ["Timing 9-11", ""]);
  const full = Array.from({ length: MAX_HEADER_LINES }, (_, i) => `L${i}`);
  assert.equal(addHeaderLineDraft(full).length, MAX_HEADER_LINES);
  assert.deepEqual(moveHeaderLineDraft(["a", "", "b"], 1, 1), ["a", "b", ""]);
  assert.deepEqual(moveHeaderLineDraft(["a", "b"], 0, -1), ["a", "b"]);
  // Fixed design: saved header lines slip par jaati hi nahi.
  const s = normalizePrinterSettings({ headerLines: [" Timing 9-11 ", "", "  "] });
  assert.deepEqual(s.headerLines, []);
  assert.equal(s.headerText, "");
  // Card ab header lines edit hi nahi karta.
  const card = read("../app/retail/settings/PrintersCard.tsx");
  assert.doesNotMatch(card, /addHeaderLineDraft/);
  assert.doesNotMatch(card, /Extra lines in this section/);
});

test("owner Dec 25: minus margins owner ke clamp par barkarar, feeds pinned fixed", () => {
  const s = normalizePrinterSettings({
    leftMarginMm: -6, rightMarginMm: -3.5,
    topFeedLines: -50, bottomFeedLines: -50,
  });
  // Margins adjustable hain (Dec 25 wala order): range ke
  // andar wali value waisi ki waisi rehti hai.
  assert.equal(s.leftMarginMm, -6);
  assert.equal(s.rightMarginMm, -3.5);
  // Feeds ab bhi fixed profile par pinned hain.
  assert.equal(s.topFeedLines, 0);
  assert.equal(s.bottomFeedLines, 5);
  const over = normalizePrinterSettings({
    leftMarginMm: -99, rightMarginMm: 99,
    topFeedLines: -999, bottomFeedLines: -9999,
  });
  assert.deepEqual(
    { l: over.leftMarginMm, r: over.rightMarginMm, t: over.topFeedLines, b: over.bottomFeedLines },
    { l: -6, r: 10, t: 0, b: 5 },
  );
  // Default margins par grid wahi purani 46 hai.
  assert.equal(charsPerLine(normalizePrinterSettings({})), 46);
  // Copies wala number field ab bhi draft-friendly hai.
  const card = read("../app/retail/settings/PrintersCard.tsx");
  assert.match(card, /NumberDraftField/);
  assert.match(card, /draft \?\? String\(value\)/);
});

test("owner Dec 25: font weight adjustable (validated + clamped), family pinned fixed (Jan 2, 2027), spacing pinned fixed", () => {
  const s = normalizePrinterSettings({ fontWeightValue: 650, fontFamily: "geometric", lineSpacingValue: 1.4500000000000002 });
  assert.equal(s.fontWeightValue, 650);
  assert.equal(s.fontWeight, "semibold");
  // Jo family bhi saved ho, slip ki face hamesha purani slip
  // wali typewriter (Courier New) hai — Jan 2, 2027 ka pin.
  assert.equal(s.fontFamily, "typewriter");
  assert.equal(String(s.lineSpacingValue), "1.5");
  assert.equal(normalizePrinterSettings({ fontWeightValue: 50 }).fontWeightValue, 100);
  assert.equal(normalizePrinterSettings({ fontWeightValue: 1200 }).fontWeightValue, 900);
  assert.equal(normalizePrinterSettings({ fontWeight: "bold" }).fontWeightValue, 700);
  for (const f of ["modern", "clean", "narrow", "geometric", "classic-serif", "slab", "typewriter"] as const) {
    assert.equal(normalizePrinterSettings({ fontFamily: f }).fontFamily, "typewriter");
    assert.ok(fontFamilyCss(f).length > 5);
  }
  const card = read("../app/retail/settings/PrintersCard.tsx");
  assert.doesNotMatch(card, /Font weight \(type your own\)/);
  assert.doesNotMatch(card, /Classic Serif/);
});

test("owner Dec 25: shop-wide design ab print par asar nahi karta — har PC par wahi fixed slip", () => {
  const ownerPc = applySlipTemplate(normalizePrinterSettings({}), "premium");
  const design = slipDesignOf(ownerPc);
  assert.equal(design.template, "classic", "design payload khud fixed hai");
  const counterPc = normalizePrinterSettings({ billPrinter: "POS-80", copies: 2, template: "classic" });
  const applied = withShopSlipDesign(counterPc, design);
  assert.deepEqual(applied, counterPc, "shop design apply hi nahi hota");
  assert.equal(applied.billPrinter, "POS-80");
  assert.equal(applied.copies, 2);
  assert.equal(withShopSlipDesign(counterPc, null).template, "classic");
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
  const appliedText = retailReceiptText(receipt, { bill: true, settings: applied });
  assert.equal(appliedText, classicText, "ek hi fixed slip har haal mein");
  // Wiring pins: card ab design save hi nahi karta; print path
  // design ko ignore karta hai (withShopSlipDesign no-op).
  const card = read("../app/retail/settings/PrintersCard.tsx");
  assert.doesNotMatch(card, /slipDesign:/);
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
  assert.doesNotMatch(card, /clearShopSlipDesignCache/, "Dec 25: card design save/cache hi nahi karta");
});

test("auto bill printer: Ready panel 'Not configured' ki asal tasveer (owner Dec 25, Counter 2)", () => {
  // Thermal-looking naam pehle jeet-ta hai.
  assert.equal(pickAutoBillPrinter(["HP LaserJet", "POS-80"]), "POS-80");
  assert.equal(pickAutoBillPrinter(["XP-80C", "HP LaserJet"]), "XP-80C");
  // Thermal na ho to pehla real printer.
  assert.equal(pickAutoBillPrinter(["HP LaserJet", "Canon G3010"]), "HP LaserJet");
  // Virtual/PDF kabhi nahi — akela PDF ho to null (asal mein koi printer nahi).
  assert.equal(pickAutoBillPrinter(["Microsoft Print to PDF"]), null);
  assert.equal(pickAutoBillPrinter(["Microsoft Print to PDF", "POS-80"]), "POS-80");
  // Khaali / null list: null — panel tab hi "Not configured" kahega.
  assert.equal(pickAutoBillPrinter([]), null);
  assert.equal(pickAutoBillPrinter(null), null);
  assert.equal(pickAutoBillPrinter(undefined), null);
});
