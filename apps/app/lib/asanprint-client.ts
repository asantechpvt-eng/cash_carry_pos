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

/** Where the printer service lives for THIS page (owner Dec 21,
 *  2026: main installed, 2 counters connected, counter printers
 *  dead): ALWAYS this PC's own embedded printer service on
 *  localhost. A counter loads the POS page from the main
 *  computer over the LAN, but its POS-80 is plugged into the
 *  counter PC and the counter app starts the service locally —
 *  targeting the page host sent every counter slip to the MAIN
 *  computer's :8080 (firewall-dropped / wrong printer), so the
 *  screen said "AsanPrint is not running" while the local
 *  service was up. The hostname is accepted only so callers and
 *  tests can pin that LAN hosts still resolve to localhost. */
export function asanPrintBaseUrl(_hostname: string): string {
  return ASANPRINT_BASE_URL;
}

function printerBaseUrl(): string {
  if (typeof window === "undefined") return ASANPRINT_BASE_URL;
  return asanPrintBaseUrl(window.location.hostname);
}

const DETECTION_CACHE_TTL_MS = 5 * 60_000;
const DETECTION_FAIL_TTL_MS = 5_000;
const STATUS_TIMEOUT_MS = 2_000;
const PRINT_TIMEOUT_MS = 8_000;

let cachedRunning: boolean | null = null;
let cachedAt = 0;
let detectionInflight: Promise<boolean> | null = null;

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
    const body = (await res.json().catch(() => null)) as { ok?: unknown } | null;
    if (!res.ok) return body;
    return body;
  } catch (e) {
    // Timeout != refused: the spool may still accept the job, so
    // callers must not retry/fall back (duplicate slip).
    if ((e as Error)?.name === "AbortError") return { ok: false, error: "timeout-unknown" };
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** True when AsanPrint answers on this PC right now (success
 *  cached 5 min, failure only 5s, single-flight). Never throws. */
export function isAsanPrintRunning(): Promise<boolean> {
  const now = Date.now();
  const ttl = cachedRunning ? DETECTION_CACHE_TTL_MS : DETECTION_FAIL_TTL_MS;
  if (cachedRunning !== null && now - cachedAt < ttl) return Promise.resolve(cachedRunning);
  if (detectionInflight) return detectionInflight;
  detectionInflight = (async () => {
    const body = await fetchJson("/status", { method: "GET" }, STATUS_TIMEOUT_MS);
    cachedRunning = body?.ok === true;
    cachedAt = Date.now();
    detectionInflight = null;
    return cachedRunning;
  })();
  return detectionInflight;
}

/** Warm the printer path at till load so the first End never
 *  pays detection. Fire-and-forget. */
export function warmAsanPrint(): void { void isAsanPrintRunning().catch(() => {}); }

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
const inflightJobs = new Map<string, Promise<AsanPrintResult>>();
let jobSeq = 0;
export function printViaAsanPrint(
  printer: string,
  text: string,
  logoRasterBase64?: string | null,
  jobSalt?: string,
  opts?: {
    cut?: boolean;
    rasterBase64?: string | null;
    /** Text variant resent when an old bridge rejects the
     *  raster job (see the retry in printViaAsanPrintOnce):
     *  the same slip with the shop name as a plain text line
     *  (logo off), because the old bridge ignores the separate
     *  logo raster and the logo-variant text starts at the
     *  branch name — the shop name never reached the paper
     *  (owner Dec 25, 2026, Invoice #20 photo). */
    fallbackText?: string | null;
  },
): Promise<AsanPrintResult> {
  // Exact-once: an identical job still in flight is shared, but a
  // finished job never suppresses a later reprint/copy (salt
  // distinguishes intended copies of the same slip).
  const key = `${printer}\n${jobSalt ?? ""}\n${text}\n${opts?.rasterBase64 ? "raster" : ""}`;
  const existing = inflightJobs.get(key);
  if (existing) return existing;
  const jobId = `slip-${Date.now()}-${++jobSeq}-${jobSalt ?? "1"}`;
  const job = printQueue.then(async () => {
    let result = await printViaAsanPrintOnce(printer, text, logoRasterBase64, jobId, opts?.cut, opts?.rasterBase64, opts?.fallbackText);
    if (!result.ok && result.error === "unreachable") {
      // The embedded service may be mid-restart (app watchdog
      // self-heal, sleep/resume — owner Dec 22: printer band ho
      // jata hai aksar). Wait for it to answer again (up to ~6s)
      // and retry the SAME job_id: the service dedupes a job it
      // already printed, so the slip can never print twice, and
      // a restarting service no longer loses the slip.
      clearAsanPrintCache();
      for (let i = 0; i < 12; i++) {
        await new Promise((r) => setTimeout(r, 500));
        if (await isAsanPrintRunning()) break;
        clearAsanPrintCache();
      }
      result = await printViaAsanPrintOnce(printer, text, logoRasterBase64, jobId, opts?.cut, opts?.rasterBase64, opts?.fallbackText);
    }
    if (result.ok) { cachedRunning = true; cachedAt = Date.now(); }
    return result;
  });
  printQueue = job.catch(() => undefined);
  inflightJobs.set(key, job);
  void job.finally(() => inflightJobs.delete(key));
  return job;
}

async function printViaAsanPrintOnce(
  printer: string,
  text: string,
  logoRasterBase64?: string | null,
  jobId?: string,
  cut = true,
  rasterBase64?: string | null,
  fallbackText?: string | null,
): Promise<AsanPrintResult> {
  if (!printer.trim() || (!text && !rasterBase64)) {
    return { ok: false, error: "printer-and-text-required" };
  }
  const attempt = async (
    payloadText: string,
    payloadRaster: string | null | undefined,
    payloadLogo: string | null | undefined,
  ): Promise<AsanPrintResult> => {
    const body = await fetchJson(
      "/print",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          printer,
          text: payloadText,
          cut,
          ...(jobId ? { job_id: jobId } : {}),
          // ESC/POS raster logo printed before the text (agent
          // v1.2.0+; older agents ignore the field).
          ...(payloadLogo
            ? { logo_raster_base64: payloadLogo }
            : {}),
          // Full-slip raster (Dec 25, 2026): the slip as a 1-bit
          // bitmap — the service prints ONLY the bitmap, exactly
          // like the preview, never the native text.
          ...(payloadRaster ? { raster_base64: payloadRaster } : {}),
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
      error: typeof body?.error === "string" ? body.error : body ? "print-failed" : "unreachable",
    };
  };
  const first = await attempt(
    rasterBase64 ? "" : text,
    rasterBase64,
    rasterBase64 ? null : logoRasterBase64,
  );
  if (first.ok || !rasterBase64 || !text) return first;
  // Old standalone AsanPrint (every version up to v2.2.7) knows
  // ONLY {printer, text, cut}: it rejects a raster job BEFORE
  // printing with "text is required" (owner Dec 25, 2026: live
  // par printer laga hua, AsanPrint running, phir bhi har bill
  // "Printer not connected — slip not printed"). That rejection
  // happens before a single dot prints, so resending the SAME
  // job_id as plain text can never double-print — it is the
  // only way a live-web slip reaches a PC whose print bridge
  // predates the raster path. A timeout is NEVER retried here
  // (the spool state is unknown; a retry could duplicate).
  if (!/text is required|printer-and-text-required/i.test(first.error ?? "")) {
    return first;
  }
  // The caller-supplied fallbackText is the same slip with the
  // shop name as a text line (logo off): the old bridge ignores
  // the logo raster, so the logo-variant text would start the
  // paper at the branch name and the shop name would never
  // print (owner Dec 25, 2026, Invoice #20). The logo is dropped
  // with it so a bridge that DOES honour the logo never prints
  // the shop identity twice.
  if (fallbackText && fallbackText !== text) {
    return attempt(fallbackText, null, null);
  }
  return attempt(text, null, logoRasterBase64);
}
