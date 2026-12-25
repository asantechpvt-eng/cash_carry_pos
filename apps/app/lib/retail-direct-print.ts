"use client";

// Retail direct-print chain (owner Dec 14, 2026: "printer ki
// integration hui h?" -> "wo kro yrrr" — silent printing without
// the browser dialog, like the restaurant POS).
//
// The chain, per document:
//   Bill slip (thermal text): AsanPrint first (plain text through
//     the Windows spooler — the restaurant chain), then QZ Tray
//     (the slip HTML), then null = the caller opens the browser
//     print dialog exactly as before.
//   HTML documents (barcode labels, A4/report sheets): QZ Tray
//     first — AsanPrint prints text only and would lose the
//     barcode bars / A4 layout — then null = browser dialog.
//
// Failure doctrine: printing NEVER blocks or loses a sale. Every
// function resolves to the printer name it sent to, or null, and
// never throws.

import {
  isVirtualPrinterName,
  printViaAsanPrint,
} from "./asanprint-client";
import { qzAvailable, qzPrintHtml } from "./qz-client";
import { retailReceiptText } from "./retail-slip-text";
import {
  alkareemLogoRasterBase64,
  isAlkareemShopName,
} from "./retail-slip-logo";
import {
  charsPerLine,
  effectiveCopies,
  effectiveLineSpacingDots,
  marginDots,
  marginFeedDots,
  readLocalPrinterSettings,
  resolvePrinterSettings,
  withShopSlipDesign,
  type RetailPrinterSettings,
} from "./retail-printer-settings";
import { retailReceiptHtml } from "./retail-slip-html";
import { retailSlipRasterBase64 } from "./retail-slip-raster";
import type { ReceiptData } from "./client";

export interface RetailPrinterNames {
  /** Bill / slip printer (printer_settings.invoice_printer). */
  bill: string | null;
  /** Barcode label printer (printer_settings.label_printer). */
  label: string | null;
  /** A4 / report printer (printer_settings.report_printer). */
  report: string | null;
}

export const NO_PRINTERS: RetailPrinterNames = {
  bill: null,
  label: null,
  report: null,
};

let cachedNames: RetailPrinterNames | null = null;
let cachedAt = 0;
const NAMES_CACHE_MS = 60_000;

/** The configured printer names from Settings -> Printers.
 *  Owner/supervisor read; a cashier (403) or any failure gets
 *  NO_PRINTERS and printing falls back to the browser dialog —
 *  the counter itself receives its names in the counter payload,
 *  so cashier bill printing never depends on this read. */
export async function fetchRetailPrinterNames(
  force = false,
): Promise<RetailPrinterNames> {
  const now = Date.now();
  if (!force && cachedNames && now - cachedAt < NAMES_CACHE_MS) {
    return cachedNames;
  }
  try {
    const res = await fetch("/api/settings/printers");
    if (!res.ok) return NO_PRINTERS;
    const data = (await res.json()) as {
      printers?: {
        invoice_printer?: string | null;
        label_printer?: string | null;
        report_printer?: string | null;
      };
    };
    const p = data.printers ?? {};
    // This PC's saved printers win over the shop defaults —
    // sync / server names never overwrite a name this PC chose.
    // A name this PC never set (empty in its local save) falls
    // back to the shop default (owner Dec 25, 2026: live par
    // Bill printer "Not configured" jab ke server par POS-80
    // save tha — khaali local value naam ko rok rahi thi).
    const local = readLocalPrinterSettings();
    cachedNames = {
      bill: local?.billPrinter?.trim() || p.invoice_printer?.trim() || null,
      label: local?.labelPrinter?.trim() || p.label_printer?.trim() || null,
      report: local?.reportPrinter?.trim() || p.report_printer?.trim() || null,
    };
    cachedAt = now;
    return cachedNames;
  } catch {
    const local = readLocalPrinterSettings();
    return local
      ? {
          bill: local.billPrinter || null,
          label: local.labelPrinter || null,
          report: local.reportPrinter || null,
        }
      : NO_PRINTERS;
  }
}

/** This PC's effective printer settings, with the caller's
 *  server printer name as the shop default when this PC has
 *  never saved its own. */
let cachedDesign: unknown = null;
let designCachedAt = 0;
// No cache window (owner Dec 23: template apply nahi ho raha):
// every print reads the saved shop design fresh, so a template
// saved seconds ago on another PC applies to the very next
// slip. The cached copy is only the fallback when the read
// fails, so a sale never blocks on it.
const DESIGN_CACHE_MS = 0;

/** The shop-wide slip design saved by the owner (259). Every
 *  print applies it, so the selected template prints the same
 *  from live, a counter, or the offline app — not only from the
 *  browser where it was picked. Cached briefly; a failed read
 *  keeps this PC's own design and never blocks a sale. */
export function clearShopSlipDesignCache(): void {
  designCachedAt = 0;
  cachedDesign = null;
}

export async function fetchShopSlipDesign(): Promise<unknown> {
  const now = Date.now();
  if (now - designCachedAt < DESIGN_CACHE_MS) return cachedDesign;
  try {
    const res = await fetch("/api/settings/printers");
    if (!res.ok) return cachedDesign;
    const data = (await res.json()) as { slipDesign?: unknown };
    cachedDesign = data.slipDesign ?? null;
    designCachedAt = now;
    return cachedDesign;
  } catch {
    return cachedDesign;
  }
}

export function effectivePrinterSettings(
  serverBillPrinter?: string | null,
): RetailPrinterSettings {
  return resolvePrinterSettings(readLocalPrinterSettings(), {
    bill: serverBillPrinter ?? null,
  });
}

/** Send one bill slip silently: AsanPrint text first, QZ HTML
 *  second. Returns the printer name on success, null when the
 *  caller must open the browser dialog. Never throws. */
export async function sendRetailBillDirect(input: {
  receipt: ReceiptData;
  bill: boolean;
  printer: string | null;
  printBalance?: boolean;
  copyIndex?: number;
  /** Per-bill copies chosen at the counter; Settings copies on
   *  this PC apply too — the higher count prints. */
  copies?: number;
  settings?: RetailPrinterSettings | null;
}): Promise<string | null> {
  // Owner Dec 16: slip seedha printer par, PDF file kabhi nahi.
  // No printer configured — or a virtual PDF printer configured —
  // no longer drops to the browser dialog (whose Windows default
  // "Microsoft Print to PDF" saved a PDF into Documents on every
  // bill): the embedded printer service resolves the real thermal
  // printer itself and refuses virtual targets.
  const settings = input.settings
    ? input.settings
    : withShopSlipDesign(
        effectivePrinterSettings(input.printer),
        await fetchShopSlipDesign(),
      );
  const configured = settings.billPrinter.trim() || input.printer?.trim();
  const printer =
    configured && !isVirtualPrinterName(configured) ? configured : null;
  const copies = effectiveCopies(
    settings,
    input.copies ?? input.receipt.copies ?? 1,
  );
  let sentTo: string | null = null;
  for (let copy = 0; copy < copies; copy++) {
    sentTo = await sendOneBillCopy({
      ...input,
      settings,
      printer,
      copyIndex: (input.copyIndex ?? 0) + copy,
    });
    if (!sentTo) return null;
  }
  return sentTo;
}

async function sendOneBillCopy(input: {
  receipt: ReceiptData;
  bill: boolean;
  printer: string | null;
  printBalance?: boolean;
  copyIndex?: number;
  settings: RetailPrinterSettings;
}): Promise<string | null> {
  const { settings, printer } = input;
  try {
    // Direct POST first (slip delay fix): a /status round-trip
    // before every slip only added latency; the print POST is
    // itself the proof, and a refused localhost fails fast.
    const logo =
      settings.logo && isAlkareemShopName(input.receipt.tenant_name);
    const text = retailReceiptText(input.receipt, {
      bill: input.bill,
      printBalance: input.printBalance,
      logo,
      settings,
    });
    // Old-bridge fallback variant (owner Dec 25, 2026, Invoice
    // #20 photo): jab raster reject ho aur client text dobara
    // bhejay, to logo-variant text ka header "Branch 1" se shuru
    // hota hai — purana bridge logo raster ignore karta hai, is
    // liye shop name paper par aata hi nahi tha. Fallback variant
    // wahi slip hai lekin shop name text line ki surat mein
    // (logo off), taake purane bridge par bhi poori pehchan
    // print ho. Naye bridge (raster-capable) par ye kabhi
    // istemal nahi hota.
    const fallbackText = logo
      ? retailReceiptText(input.receipt, {
          bill: input.bill,
          printBalance: input.printBalance,
          logo: false,
          settings,
        })
      : text;
    // Raster first (owner Dec 25, 2026: preview saaf, print
    // kharab — print path hi masla hai). The slip is drawn as
    // pixels, exactly like the preview, and printed as a
    // bitmap: no native-text double-strike/overlap is possible.
    // Bitmap na ban sake (purana browser) to hi text path.
    const raster = await retailSlipRasterBase64({
      text,
      logo,
      paperWidthMm: settings.paperWidthMm,
      fontFamily: settings.fontFamily,
      fontWeightValue: settings.fontWeightValue,
      leftMarginMm: settings.leftMarginMm,
      topMarginMm: settings.topMarginMm,
      bottomMarginMm: settings.bottomMarginMm,
    });
    const sent = await printViaAsanPrint(
      printer ?? "POS-80",
      // The text rides along even with a raster: a print bridge
      // that predates the raster path (standalone AsanPrint)
      // rejects the bitmap job before printing, and the client
      // then resends this same text — the slip still prints
      // (owner Dec 25, 2026: live par "slip not printed").
      text,
      logo ? alkareemLogoRasterBase64(settings.logoWidthMm) : null,
      `copy-${input.copyIndex ?? 0}`,
      { cut: settings.autoCut, rasterBase64: raster, fallbackText },
    );
    if (sent.ok) return sent.printer || printer || "POS-80";
    // Timeout: spool state unknown — never QZ-fallback (duplicate).
    if (sent.error === "timeout-unknown" || sent.error === "print-timeout-unknown")
      return printer || "POS-80";
  } catch {
    // fall through to QZ
  }
  if (!printer) return null;
  try {
    if (await qzAvailable()) {
      const html = retailReceiptHtml(input.receipt, {
        bill: input.bill,
        printBalance: input.printBalance,
        settings,
      });
      if (await qzPrintHtml(printer, html)) return printer;
    }
  } catch {
    // fall through to the browser dialog
  }
  return null;
}

/** Alignment markers slipHtmlToText prefixes to a line whose
 *  HTML block was centred / right-aligned, so the text print
 *  keeps the preview's alignment (owner Dec 23 slip audit:
 *  payment / ledger / GRN slips printed left-aligned while
 *  the preview showed them centred). slipTextWithSettings
 *  consumes the markers; they never reach the paper. */
export const SLIP_CENTER_MARK = "\x02";
export const SLIP_RIGHT_MARK = "\x03";

function decodeSlipEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

/** Plain-text form of a slip HTML document, for the embedded
 *  thermal printer (text only). Layout tables become lines;
 *  centred and right-aligned blocks keep their alignment via
 *  the markers above, so the printed slip reads like the
 *  preview the owner checked. */
export function slipHtmlToText(html: string): string {
  const src = html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    // The document head (title / meta) is not slip content.
    .replace(/<head[\s\S]*?<\/head>/gi, "");
  type Align = "left" | "center" | "right";
  const lines: { text: string; align: Align }[] = [];
  let cur = "";
  let curAlign: Align | null = null;
  const stack: { tag: string; align: Align | null }[] = [];
  const effectiveAlign = (): Align => {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].align) return stack[i].align as Align;
    }
    return "left";
  };
  const flush = () => {
    const text = cur.replace(/\s+/g, " ").trim();
    if (text) lines.push({ text, align: curAlign ?? "left" });
    cur = "";
    curAlign = null;
  };
  const addText = (raw: string) => {
    const text = decodeSlipEntities(raw);
    if (text.trim() && curAlign === null) curAlign = effectiveAlign();
    cur += text;
  };
  const BLOCK_CLOSE = new Set([
    "div", "tr", "p", "li", "h1", "h2", "h3", "h4", "h5", "h6",
    "table", "section", "header", "footer",
  ]);
  const VOID = new Set(["img", "br", "hr", "input", "meta", "link"]);
  const tokens = src.split(/(<[^>]+>)/g);
  for (const token of tokens) {
    if (!token) continue;
    if (!token.startsWith("<")) {
      addText(token);
      continue;
    }
    const close = /^<\/\s*([a-z0-9]+)/i.exec(token);
    if (close) {
      const tag = close[1].toLowerCase();
      if (tag === "td" || tag === "th") {
        cur += "  ";
      } else if (BLOCK_CLOSE.has(tag)) {
        flush();
      }
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].tag === tag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    const open = /^<\s*([a-z0-9]+)/i.exec(token);
    if (!open) continue;
    const tag = open[1].toLowerCase();
    if (tag === "br") {
      flush();
      continue;
    }
    if (VOID.has(tag) || /\/>$/.test(token)) continue;
    const style = /text-align\s*:\s*(center|right|left)/i.exec(token);
    stack.push({
      tag,
      align: style ? (style[1].toLowerCase() as Align) : null,
    });
  }
  flush();
  return lines
    .map((l) =>
      l.align === "center"
        ? SLIP_CENTER_MARK + l.text
        : l.align === "right"
          ? SLIP_RIGHT_MARK + l.text
          : l.text,
    )
    .join("\n");
}

/** True when a slip HTML document carries the Alkareem logo
 *  image (the preview's header) — the text print then sends
 *  the same logo raster above the text, so the shop identity
 *  the preview shows also reaches the paper. */
export function slipHtmlHasAlkareemLogo(html: string): boolean {
  return html.includes("AL-KAREEM CASH");
}

/** Wrap a plain-text slip (payment / ledger / GRN) in this
 *  PC's printer settings: margins, font, spacing, header/footer
 *  text and top/bottom space — the same settings the bill slip
 *  prints with. */
export function slipTextWithSettings(
  text: string,
  settings: RetailPrinterSettings,
): string {
  const width = charsPerLine(settings);
  const center = (line: string) =>
    line.length >= width
      ? line.slice(0, width)
      : " ".repeat(Math.floor((width - line.length) / 2)) + line;
  const alignLine = (line: string) =>
    line.startsWith(SLIP_CENTER_MARK)
      ? center(line.slice(1))
      : line.startsWith(SLIP_RIGHT_MARK)
        ? line.slice(1).padStart(width).slice(-Math.max(width, line.length - 1))
        : line;
  const extra = (value: string) =>
    value
      ? value.split("\n").map(center).join("\n") + "\n"
      : "";
  // NO ESC E at any font weight (owner Dec 24 photo, supplier
  // receipt SPR-21D18504): ESC E emphasized double-strikes
  // every line on POS-80 clones — the whole payment / ledger /
  // GRN slip printed doubled/ghosted. The owner's font-weight
  // choice still applies on the HTML/QZ path; the text path
  // prints single-strike Font A/B exactly as designed.
  // GS ! hamesha \x00 (overlap fix, owner Dec 24 test-print
  // photo): fontSize "large" pehle is builder mein bhi poori
  // slip ko double-height kar deta tha, lekin line spacing
  // waisi hi chhoti rehti thi — 48-dot akshar ~28-dot pitch
  // par har line agli par charhi hui. Double-height ab sirf
  // bill builder ki NET AMOUNT line par hai (wahan spacing
  // bhi 54 dots se match hai); ye builder hamesha
  // normal-height print karta hai.
  const prefix =
    `\x1dL${String.fromCharCode(Math.max(0, marginDots(settings.leftMarginMm)))}\x00` +
    `\x1bM${settings.fontSize === "small" ? "\x01" : "\x00"}` +
    `\x1d!\x00` +
    `\x1b3${String.fromCharCode(effectiveLineSpacingDots(settings))}`;
  const top =
    settings.topFeedLines > 0
      ? `\x1bd${String.fromCharCode(Math.min(50, settings.topFeedLines))}`
      : "";
  // Top/bottom margins (owner Dec 25, 2026: chaaron margins
  // adjustable): ESC J exact-dot feeds, 0 = nothing emitted.
  const topMargin =
    settings.topMarginMm > 0
      ? `\x1bJ${String.fromCharCode(marginFeedDots(settings.topMarginMm))}`
      : "";
  // Reverse feed (ESC e) HAMESHA band (owner Dec 24 photo):
  // negative bottomFeedLines ab 0 feed hai — kagaz peeche
  // jaane se footer kat kar agli slip ke upar print hota tha.
  const bottom =
    settings.bottomFeedLines > 0
      ? `\x1bd${String.fromCharCode(Math.min(50, settings.bottomFeedLines))}`
      : "";
  const bottomMargin =
    settings.bottomMarginMm > 0
      ? `\x1bJ${String.fromCharCode(marginFeedDots(settings.bottomMarginMm))}`
      : "";
  return (
    prefix + topMargin + top +
    text.split("\n").map((line) => alignLine(line).trimEnd()).join("\n") + "\n" +
    extra(settings.footerText) + "\x1b2\n" + bottom + bottomMargin
  );
}

/** Send one slip HTML document (payment / ledger slip) straight
 *  to the real printer: embedded printer text first (auto real
 *  printer, PDF refused), then QZ HTML. Null = not printed —
 *  caller shows a notice, NEVER the browser/PDF dialog
 *  (owner Dec 16: PDF file Documents mein save band). */
export async function sendRetailSlipHtmlDirect(input: {
  printer: string | null;
  html: string;
  settings?: RetailPrinterSettings | null;
}): Promise<string | null> {
  if (!input.html) return null;
  const settings = input.settings
    ? input.settings
    : withShopSlipDesign(
        effectivePrinterSettings(input.printer),
        await fetchShopSlipDesign(),
      );
  const configured = settings.billPrinter.trim() || input.printer?.trim();
  const printer =
    configured && !isVirtualPrinterName(configured) ? configured : null;
  try {
    // Preview = print (owner Dec 23 slip audit): when the slip
    // HTML carries the shop logo, the text conversion drops
    // the <img> — send the same logo raster above the text so
    // the printed slip carries the shop identity the preview
    // shows (the bill slip already does this).
    const logoRaster =
      settings.logo && slipHtmlHasAlkareemLogo(input.html)
        ? alkareemLogoRasterBase64(settings.logoWidthMm)
        : null;
    const sent = await printViaAsanPrint(
      printer ?? "POS-80",
      slipTextWithSettings(slipHtmlToText(input.html), settings),
      logoRaster,
      undefined,
      { cut: settings.autoCut },
    );
    if (sent.ok) return sent.printer || printer || "POS-80";
    if (sent.error === "timeout-unknown" || sent.error === "print-timeout-unknown")
      return printer || "POS-80";
  } catch {
    // fall through to QZ
  }
  if (!printer) return null;
  try {
    if ((await qzAvailable()) && (await qzPrintHtml(printer, input.html))) {
      return printer;
    }
  } catch {
    // not printed
  }
  return null;
}

/** Send one HTML document (labels / A4 / report sheet) silently
 *  to a named printer via QZ Tray. Returns the printer name, or
 *  null for the browser-dialog fallback. Never throws. */
export async function sendRetailHtmlDirect(input: {
  printer: string | null;
  html: string;
  /** Which printer this document belongs to — this PC's saved
   *  name for that role wins over the shop default. */
  role?: "label" | "report";
}): Promise<string | null> {
  const local = readLocalPrinterSettings();
  const localName =
    input.role === "label"
      ? local?.labelPrinter
      : input.role === "report"
        ? local?.reportPrinter
        : undefined;
  const printer = (
    local && input.role ? (localName ?? "") : (input.printer ?? "")
  ).trim();
  if (!printer || isVirtualPrinterName(printer) || !input.html) return null;
  try {
    if ((await qzAvailable()) && (await qzPrintHtml(printer, input.html))) {
      return printer;
    }
  } catch {
    // browser fallback
  }
  return null;
}

export type PrinterTestKind = "normal" | "bold" | "logo" | "full" | "sections";

/** A sample receipt for the full-slip test print and the
 *  Settings live preview — same figures everywhere, clearly a
 *  sample, never a real bill. */
export function sampleReceiptData(
  shopName?: string | null,
  branch?: { name?: string | null; address?: string | null; phone?: string | null } | null,
): ReceiptData {
  return {
    tenant_name: shopName?.trim() || "Your Shop Name",
    branch_name: branch?.name?.trim() || "Branch 1",
    branch_address: branch?.address?.trim() || "Main Road",
    branch_phone: branch?.phone?.trim() || "0300 0000000",
    header: null,
    footer: null,
    currency_symbol: "Rs",
    paper_width_mm: 80,
    receipt_language: "en",
    show_tax_breakdown: false,
    order_number: 1,
    order_label: "SAMPLE",
    trading_day: "",
    type: "sale",
    table_name: null,
    status: "paid",
    status_label: "Paid",
    cashier_name: null,
    created_at: new Date().toISOString(),
    paid_at: null,
    lines: [
      { name: "Sample Item One", name_ur: null, variant: null, addons: [], qty: 2, unit_price_paisa: 25000, line_discount_paisa: 0, line_total_paisa: 50000, tax_rate_percent: "0", tax_paisa: 0, kot_round: 0 },
      { name: "Sample Item Two 1kg", name_ur: null, variant: null, addons: [], qty: 1, unit_price_paisa: 85000, line_discount_paisa: 5000, line_total_paisa: 80000, tax_rate_percent: "0", tax_paisa: 0, kot_round: 0 },
    ],
    subtotal_paisa: 135000,
    discount: { name: null, reason: null, amount_paisa: 5000 },
    saved_paisa: 5000,
    service_charges: [],
    tax_percent_override: null,
    tax_breakdown: null,
    tax_total_paisa: 0,
    grand_total_paisa: 130000,
    customer: { name: "Walking Customer", phone: "" },
    payments: [
      { method: "Cash", type: "cash", amount_paisa: 130000, tendered_paisa: 150000, change_paisa: 20000 },
    ],
    change_paisa: 20000,
    fbr: null,
    copies: 1,
  } as ReceiptData;
}

/** Test print for Settings -> Printers. Kinds: normal text,
 *  bold text, logo, or a full sample slip — all printed with
 *  this PC's current settings so the owner sees exactly what
 *  a bill will look like. Plain outcome for the screen:
 *  sent / not-connected / failed. Never throws. */
export async function sendPrinterTestPrint(input: {
  printer: string;
  roleLabel: string;
  shopName?: string | null;
  branch?: { name?: string | null; address?: string | null; phone?: string | null } | null;
  kind?: PrinterTestKind;
  settings?: RetailPrinterSettings | null;
}): Promise<{ outcome: "sent" | "not-connected" | "failed"; reason?: string }> {
  const printer = input.printer.trim();
  if (!printer) return { outcome: "failed", reason: "No printer name is set." };
  // Test print = asal print (owner Dec 24 photo): bill path
  // ki tarah saved shop design pehle fresh fetch karke merge
  // karo. Sirf is screen ki loaded state par print karne se
  // PC ki purani local setting paper par jaati thi aur owner
  // ka saved template apply hi nahi hota tha.
  const settings = withShopSlipDesign(
    input.settings ?? effectivePrinterSettings(printer),
    await fetchShopSlipDesign(),
  );
  const kind = input.kind ?? "full";
  const logo = isAlkareemShopName(input.shopName ?? "");
  const width = charsPerLine(settings);
  const line = (label: string, i: number) =>
    `${label} line ${i + 1} - ITEM NAME`.padEnd(width - 8) + "  100.00";
  let text: string;
  let fallbackText: string | null = null;
  let logoRaster: string | null = null;
  if (kind === "full") {
    const receipt = sampleReceiptData(input.shopName, input.branch);
    const showLogo = settings.logo && logo;
    text = retailReceiptText(receipt, {
      bill: false,
      printBalance: true,
      logo: showLogo,
      settings,
    });
    // Old-bridge fallback: wahi sample slip shop name ke text
    // line ke sath (logo off) — bill path wala hi usool.
    if (showLogo) {
      fallbackText =
        "\x1ba\x01*** TEST PRINT - SAMPLE SLIP ***\n" +
        retailReceiptText(receipt, {
          bill: false,
          printBalance: true,
          logo: false,
          settings,
        });
    }
    // Owner Dec 23 photo: sample slip asal bill lagi. Test slip
    // par saaf likha ho ke ye sample hai, template check ke liye.
    // Ye line slip ke ESC prefix se PEHLE nahi jaati (Dec 24
    // doosri audit): prefix se pehle wali line pichle state /
    // bina margin-spacing ke print hoti thi. Ab line apne
    // centre mode (ESC a 1) ke sath jaati hai aur asal slip
    // us ke baad apne saaf prefix (ESC a 0 + margin + spacing)
    // se shuru hoti hai — test print bilkul asal print jaisa.
    text = "\x1ba\x01*** TEST PRINT - SAMPLE SLIP ***\n" + text;
    logoRaster = showLogo ? alkareemLogoRasterBase64(settings.logoWidthMm) : null;
  } else if (kind === "sections") {
    // One labelled smooth-feed test (owner Dec 23: slip abhi
    // bhi atak atak): normal, clear, logo and dense-rule
    // sections in ONE job — whichever section pauses names
    // the cause on this printer. Section 2 pehle ESC E bold
    // tha — Dec 24 se wo mode hi khatam (double-strike), ab
    // ye section wahi single-strike text dikhata hai jo har
    // slip par jata hai.
    const normalLines = Array.from({ length: 12 }, (_, i) => line("Normal", i)).join("\n");
    const boldLines = Array.from({ length: 12 }, (_, i) => line("Clear", i)).join("\n");
    const denseLines = Array.from({ length: 8 }, () => "-".repeat(width)).join("\n");
    text = slipTextWithSettings(
      `${input.shopName?.trim() || "AsanTech Retail POS"}\n` +
        `TEST PRINT - SMOOTH FEED\nPrinter: ${printer}\n` +
        `--- 1 NORMAL TEXT ---\n${normalLines}\n` +
        `--- 2 CLEAR TEXT (NO DOUBLE STRIKE) ---\n${boldLines}\n` +
        `--- 3 LOGO ABOVE ---\nLogo printed at the top of this slip.\n` +
        `--- 4 DENSE LINES ---\n${denseLines}\n` +
        `--- END TEST ---\n`,
      settings,
    );
    logoRaster = settings.logo && logo ? alkareemLogoRasterBase64(settings.logoWidthMm) : null;
  } else if (kind === "logo") {
    text = slipTextWithSettings(
      `${input.shopName?.trim() || "AsanTech Retail POS"}\nTEST PRINT - LOGO\nPrinter: ${printer}\n` +
        (logo
          ? "Logo printed above at the selected size."
          : "No logo is set for this shop name, so the shop name prints instead."),
      settings,
    );
    logoRaster = logo ? alkareemLogoRasterBase64(settings.logoWidthMm) : null;
  } else {
    // "bold" kind bhi ab single-strike plain text hai (Dec 24:
    // ESC E double-strike har slip se khatam — test print bhi
    // wahi bheje jo asal slip par jata hai).
    const bold = kind === "bold";
    const body = Array.from({ length: 8 }, (_, i) =>
      line(bold ? "Clear" : "Normal", i),
    ).join("\n");
    text = slipTextWithSettings(
      `${input.shopName?.trim() || "AsanTech Retail POS"}\n` +
        `TEST PRINT - ${input.roleLabel}\nPrinter: ${printer}\n` +
        `--- ${bold ? "CLEAR (NO DOUBLE STRIKE)" : "NORMAL"} TEXT ---\n` +
        body +
        `\nDirect printing is working.\n`,
      settings,
    );
  }
  try {
    // The full sample slip goes through the SAME raster path
    // as a real bill (Dec 25, 2026) — the test proves the
    // exact path the owner's slips take, not a side path.
    const raster =
      kind === "full"
        ? await retailSlipRasterBase64({
            text,
            logo: Boolean(logoRaster),
            paperWidthMm: settings.paperWidthMm,
            fontFamily: settings.fontFamily,
            fontWeightValue: settings.fontWeightValue,
            leftMarginMm: settings.leftMarginMm,
            topMarginMm: settings.topMarginMm,
            bottomMarginMm: settings.bottomMarginMm,
          })
        : null;
    const sent = await printViaAsanPrint(
      printer,
      // Text rides along with the raster (same reason as the
      // bill path): an older print bridge rejects the bitmap
      // job before printing and the client resends this text.
      text,
      logoRaster,
      `test-${kind}-${Date.now()}`,
      { cut: settings.autoCut, rasterBase64: raster, fallbackText },
    );
    if (sent.ok) return { outcome: "sent" };
    if (sent.error !== "unreachable") {
      const reason =
        sent.error === "no-real-printer-found"
          ? `Printer "${printer}" was not found on this PC. Open Windows Settings, Printers, and check the exact printer name, then select that name here.`
          : sent.error?.includes("timeout")
            ? `Printer "${printer}" did not answer. Check the printer is switched on, has paper, and is not showing an error light, then test again.`
            : `Windows could not print to "${printer}" (${sent.error ?? "unknown error"}). Check the printer is on and ready, then test again.`;
      return { outcome: "failed", reason };
    }
  } catch {
    // fall through to QZ
  }
  try {
    if (await qzAvailable()) {
      const html =
        kind === "full"
          ? retailReceiptHtml(sampleReceiptData(input.shopName, input.branch), {
              bill: false,
              settings,
            })
          : `<!doctype html><html><body style="font-family:monospace">` +
            text.replace(/[\x00-\x1f]/g, "").replaceAll("\n", "<br/>") +
            `</body></html>`;
      return (await qzPrintHtml(printer, html))
        ? { outcome: "sent" }
        : { outcome: "failed", reason: `QZ Tray could not print to "${printer}". Check the printer is on and ready.` };
    }
  } catch {
    // not connected
  }
  return { outcome: "not-connected" };
}
