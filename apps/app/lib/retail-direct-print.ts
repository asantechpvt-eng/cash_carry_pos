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
  isAsanPrintRunning,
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
}): Promise<string | null> {
  const printer = input.printer?.trim();
  if (!printer) return null;
  try {
    if (await isAsanPrintRunning()) {
      const logo = isAlkareemShopName(input.receipt.tenant_name);
      const text = retailReceiptText(input.receipt, {
        bill: input.bill,
        printBalance: input.printBalance,
        logo,
      });
      const sent = await printViaAsanPrint(
        printer,
        text,
        logo ? ALKAREEM_SLIP_LOGO_RASTER_BASE64 : null,
      );
      if (sent.ok) return printer;
    }
  } catch {
    // fall through to QZ
  }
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

/** Send one HTML document (labels / A4 / report sheet) silently
 *  to a named printer via QZ Tray. Returns the printer name, or
 *  null for the browser-dialog fallback. Never throws. */
export async function sendRetailHtmlDirect(input: {
  printer: string | null;
  html: string;
}): Promise<string | null> {
  const printer = input.printer?.trim();
  if (!printer || !input.html) return null;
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
}): Promise<"sent" | "not-connected" | "failed"> {
  const printer = input.printer.trim();
  if (!printer) return "failed";
  const text =
    // 1-space left inset like the bill slip (edges cut, Dec 15).
    ` ${input.shopName?.trim() || "AsanTech Retail POS"}\n` +
    ` TEST PRINT - ${input.roleLabel}\n` +
    ` Printer: ${printer}\n` +
    // Feed blank lines so the test slip clears the cutter and
    // never merges with the next bill (owner photos Dec 14-15);
    // 6 lines, balanced like the bill slip (Dec 15: too much
    // bottom space at 18).
    ` Direct printing is working.${"\n".repeat(6)}`;
  try {
    if (await isAsanPrintRunning()) {
      const sent = await printViaAsanPrint(printer, text);
      return sent.ok ? "sent" : "failed";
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
      return (await qzPrintHtml(printer, html)) ? "sent" : "failed";
    }
  } catch {
    // not connected
  }
  return "not-connected";
}
