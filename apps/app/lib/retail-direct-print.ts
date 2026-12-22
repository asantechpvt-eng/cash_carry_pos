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
  ALKAREEM_SLIP_LOGO_RASTER_BASE64,
  isAlkareemShopName,
} from "./retail-slip-logo";
import { retailReceiptHtml } from "./retail-slip-html";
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
    cachedNames = {
      bill: p.invoice_printer?.trim() || null,
      label: p.label_printer?.trim() || null,
      report: p.report_printer?.trim() || null,
    };
    cachedAt = now;
    return cachedNames;
  } catch {
    return NO_PRINTERS;
  }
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
}): Promise<string | null> {
  // Owner Dec 16: slip seedha printer par, PDF file kabhi nahi.
  // No printer configured — or a virtual PDF printer configured —
  // no longer drops to the browser dialog (whose Windows default
  // "Microsoft Print to PDF" saved a PDF into Documents on every
  // bill): the embedded printer service resolves the real thermal
  // printer itself and refuses virtual targets.
  const configured = input.printer?.trim();
  const printer =
    configured && !isVirtualPrinterName(configured) ? configured : null;
  try {
    // Direct POST first (slip delay fix): a /status round-trip
    // before every slip only added latency; the print POST is
    // itself the proof, and a refused localhost fails fast.
    const logo = isAlkareemShopName(input.receipt.tenant_name);
    const text = retailReceiptText(input.receipt, {
      bill: input.bill,
      printBalance: input.printBalance,
      logo,
    });
    const sent = await printViaAsanPrint(
      printer ?? "POS-80",
      text,
      logo ? ALKAREEM_SLIP_LOGO_RASTER_BASE64 : null,
      `copy-${input.copyIndex ?? 0}`,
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
      });
      if (await qzPrintHtml(printer, html)) return printer;
    }
  } catch {
    // fall through to the browser dialog
  }
  return null;
}

/** Plain-text form of a slip HTML document, for the embedded
 *  thermal printer (text only). Layout tables become lines. */
export function slipHtmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(div|tr|p|li|h[1-6]|table)>/gi, "\n")
    .replace(/<\/td>/gi, "  ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

/** Send one slip HTML document (payment / ledger slip) straight
 *  to the real printer: embedded printer text first (auto real
 *  printer, PDF refused), then QZ HTML. Null = not printed —
 *  caller shows a notice, NEVER the browser/PDF dialog
 *  (owner Dec 16: PDF file Documents mein save band). */
export async function sendRetailSlipHtmlDirect(input: {
  printer: string | null;
  html: string;
}): Promise<string | null> {
  if (!input.html) return null;
  const configured = input.printer?.trim();
  const printer =
    configured && !isVirtualPrinterName(configured) ? configured : null;
  try {
    const sent = await printViaAsanPrint(printer ?? "POS-80", slipHtmlToText(input.html));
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
}): Promise<string | null> {
  const printer = input.printer?.trim();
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

/** Test print for Settings -> Printers: a short plain-text slip
 *  through AsanPrint first, then QZ. Plain outcome for the
 *  screen: sent / asanprint-down / failed. Never throws. */
export async function sendPrinterTestPrint(input: {
  printer: string;
  roleLabel: string;
  shopName?: string | null;
}) : Promise<{ outcome: "sent" | "not-connected" | "failed"; reason?: string }> {
  const printer = input.printer.trim();
  if (!printer) return { outcome: "failed", reason: "No printer name is set." };
  // Smooth-print diagnostic (owner Dec 20: slip ruk ruk kar
  // aati hai): one test slip, three labelled sections — normal
  // text, bold text, logo — so the owner can see exactly which
  // section stutters on his POS-80. No blank tail (Dec 15).
  const normal = Array.from({ length: 8 }, (_, i) =>
    `Normal line ${i + 1} - ITEM NAME        100.00`).join("\n");
  const bold = Array.from({ length: 8 }, (_, i) =>
    `Bold line ${i + 1} - ITEM NAME          100.00`).join("\n");
  const logo = isAlkareemShopName(input.shopName ?? "");
  const text =
    `${input.shopName?.trim() || "AsanTech Retail POS"}\n` +
    `TEST PRINT - ${input.roleLabel}\n` +
    `Printer: ${printer}\n` +
    `--- NORMAL TEXT ---\n${normal}\n` +
    `\x1bE\x01--- BOLD TEXT ---\n${bold}\n\x1bE\x00` +
    (logo ? `--- LOGO ABOVE ---\n` : "") +
    `Direct printing is working.\n`;
  try {
    const sent = await printViaAsanPrint(
      printer,
      "\x1dL\x0c\x00\x1bM\x00\x1d!\x00\x1b3\x1c\x1bE\x00" + text,
      logo ? ALKAREEM_SLIP_LOGO_RASTER_BASE64 : null,
      `test-${Date.now()}`,
    );
    if (sent.ok) return { outcome: "sent" };
    if (sent.error !== "unreachable") {
      // Plain English reason (owner Dec 21: AsanPrint running,
      // POS-80 set, sirf "Test print failed" aya — wajah nahi).
      const reason =
        sent.error === "no-real-printer-found"
          ? `Printer "${printer}" was not found on this PC. Open Windows Settings, Printers, and check the exact printer name, then write that name here.`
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
        `<!doctype html><html><body style="font-family:monospace">` +
        text.replaceAll("\n", "<br/>") +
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
