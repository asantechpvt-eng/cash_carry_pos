"use client";

// AsanPrint client — silent local printing without QZ Tray
// (owner Dec 14, 2026: direct printer integration for Cash &
// Carry, "wo kro yrrr" — the same chain the restaurant POS uses).
//
// AsanPrint is a small Windows .exe that runs on the counter PC
// and listens on http://localhost:8080 (localhost only). It
// prints plain text to the named Windows printer through the
// Print Spooler in RAW mode — perfect for 80mm thermal slip
// printers, no popup, no certificate, no "Allow" prompt, and it
// works offline because it never leaves the PC.
//
// API contract (AsanPrint v1/v2, ~/workspace/asanprint/README.md):
//   GET  /status   -> { ok: true, version: "x.y.z" }
//   GET  /printers -> { ok: true, printers: ["Name", ...] }
//   POST /print    -> { printer, text, cut? }
//                     -> { ok: true } | { ok: false, error }
//
// Failure doctrine (the standing print rule): printing must
// NEVER block or lose a sale. Every function here resolves to a
// plain result and never throws; the caller falls through to QZ
// Tray, then to the browser print dialog. Detection is cached
// 30s so a missing AsanPrint never stalls the till on every bill.

export const ASANPRINT_BASE_URL = "http://localhost:8080";

/** Where the printer service lives for THIS page (Dec 15 retest):
 *  on the live website it is AsanPrint on this PC (localhost); in
 *  the offline POS a counter loads the page from the main
 *  computer, and the printer service runs on THAT computer — so a
 *  private-LAN / .local page host targets the same host on :8080,
 *  never the counter's own localhost (which has no printer). */
export function asanPrintBaseUrl(hostname: string): string {
  const h = hostname.toLowerCase();
  const lan =
    h.endsWith(".local") ||
    /^10\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h);
  return lan ? `http://${h}:8080` : ASANPRINT_BASE_URL;
}

function printerBaseUrl(): string {
  if (typeof window === "undefined") return ASANPRINT_BASE_URL;
  return asanPrintBaseUrl(window.location.hostname);
}

const DETECTION_CACHE_TTL_MS = 30_000;
const STATUS_TIMEOUT_MS = 2_000;
const PRINT_TIMEOUT_MS = 15_000;

let cachedRunning: boolean | null = null;
let cachedAt = 0;

async function fetchJson(
  path: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ ok?: unknown; version?: unknown; printers?: unknown; error?: unknown; printer?: unknown } | null> {
  if (typeof window === "undefined" || typeof fetch === "undefined") return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${printerBaseUrl()}${path}`, {
      ...init,
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as { ok?: unknown };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** True when AsanPrint answers on this PC right now (30s cache).
 *  Never throws. */
export async function isAsanPrintRunning(): Promise<boolean> {
  const now = Date.now();
  if (cachedRunning !== null && now - cachedAt < DETECTION_CACHE_TTL_MS) {
    return cachedRunning;
  }
  const body = await fetchJson("/status", { method: "GET" }, STATUS_TIMEOUT_MS);
  const running = body?.ok === true;
  cachedRunning = running;
  cachedAt = now;
  return running;
}

/** Forget the cached detection result (settings test print). */
export function clearAsanPrintCache(): void {
  cachedRunning = null;
  cachedAt = 0;
}

/** The Windows printer names AsanPrint can see on this PC, or
 *  null when AsanPrint is not running. Never throws. */
/** Virtual file-saving "printers" (owner Dec 16: slip PDF file
 *  Documents mein save ho rahi thi — band). Never offer or use
 *  these for a slip. */
export function isVirtualPrinterName(name: string | null | undefined): boolean {
  return /print to pdf|microsoft xps|xps document|onenote|send to onenote|\bfax\b|pdfcreator|cutepdf|dopdf|adobe pdf|foxit.*pdf|pdf24|bullzip|primopdf|nitro pdf/i.test(
    String(name || ""),
  );
}

export async function asanPrintPrinters(): Promise<string[] | null> {
  const body = await fetchJson("/printers", { method: "GET" }, STATUS_TIMEOUT_MS);
  if (body?.ok !== true || !Array.isArray(body.printers)) return null;
  return body.printers.filter(
    (p): p is string => typeof p === "string" && !isVirtualPrinterName(p),
  );
}

export interface AsanPrintResult {
  ok: boolean;
  error?: string;
  /** Actual printer the service sent to (it resolves a real
   *  printer itself when the configured name is missing/PDF). */
  printer?: string;
}

/** Send a plain-text slip to a named Windows printer via
 *  AsanPrint. Never throws; { ok: false } means the caller
 *  falls through to QZ / the browser dialog. */
// Persistent serial print queue (owner Dec 16: slip late/ruk/
// miss na, exact once): jobs print one by one in order, an
// identical job already queued/just printed is not sent twice.
let printQueue: Promise<unknown> = Promise.resolve();
const recentPrintJobs = new Map<string, number>();
export function printViaAsanPrint(
  printer: string,
  text: string,
  logoRasterBase64?: string | null,
): Promise<AsanPrintResult> {
  const key = `${printer}\n${text}`;
  const now = Date.now();
  if (now - (recentPrintJobs.get(key) ?? 0) < 10_000) {
    return Promise.resolve({ ok: true, printer });
  }
  recentPrintJobs.set(key, now);
  const job = printQueue.then(async () => {
    let result = await printViaAsanPrintOnce(printer, text, logoRasterBase64);
    if (!result.ok && result.error === "unreachable") {
      clearAsanPrintCache();
      await new Promise((r) => setTimeout(r, 800));
      result = await printViaAsanPrintOnce(printer, text, logoRasterBase64);
    }
    if (!result.ok) recentPrintJobs.delete(key);
    return result;
  });
  printQueue = job.catch(() => undefined);
  return job;
}

async function printViaAsanPrintOnce(
  printer: string,
  text: string,
  logoRasterBase64?: string | null,
): Promise<AsanPrintResult> {
  if (!printer.trim() || !text) {
    return { ok: false, error: "printer-and-text-required" };
  }
  const body = await fetchJson(
    "/print",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        printer,
        text,
        cut: true,
        // ESC/POS raster logo printed before the text (agent
        // v1.2.0+; older agents ignore the field).
        ...(logoRasterBase64
          ? { logo_raster_base64: logoRasterBase64 }
          : {}),
      }),
    },
    PRINT_TIMEOUT_MS,
  );
  if (body?.ok === true)
    return {
      ok: true,
      printer: typeof body.printer === "string" ? body.printer : undefined,
    };
  return {
    ok: false,
    error: typeof body?.error === "string" ? body.error : "unreachable",
  };
}
