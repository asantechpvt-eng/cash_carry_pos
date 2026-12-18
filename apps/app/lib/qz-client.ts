"use client";

// QZ Tray connector — the impure half of direct printing
// (paper-kitchen-print, Part B). All decisions live in the pure
// lib/qz-print.ts (routing plans + HTML payloads, unit-tested);
// this file only talks to the QZ Tray app on the cashier PC over
// its localhost websocket and executes a plan.
//
// Failure doctrine (the spec's hard rule): printing must NEVER
// block or lose a sale. Every function here resolves to a plain
// outcome — "sent" | "unconfigured" | "failed" — and never throws;
// the caller falls back to the screen presentation on anything but
// "sent". QZ is probed per print action with a short timeout (a
// missing QZ must not stall the till); a successful connection is
// reused by QZ itself. Unsigned mode: QZ shows a one-time "Allow"
// prompt on the PC for this site — expected; we make ONE connect
// attempt per print action and never retry in a loop.

import type QzTrayType from "qz-tray";
import {
  kotSlipHtml,
  planBillPrint,
  planKitchenPrint,
  receiptHtml,
  type KotHtmlBanner,
  type KotHtmlMeta,
  type KotHtmlTicket,
  type PrinterNames,
} from "./qz-print";
import type { ReceiptData } from "./client";
import { DRAWER_KICK_BYTES } from "./retail-drawer";
import { retailReceiptHtml } from "./retail-slip-html";

type QzModule = typeof QzTrayType;

let qzModule: QzModule | null = null;
let qzLoadFailed = false;

async function loadQz(): Promise<QzModule | null> {
  if (qzModule) return qzModule;
  if (qzLoadFailed) return null;
  try {
    const mod = (await import("qz-tray")) as unknown as {
      default?: QzModule;
    } & QzModule;
    qzModule = mod.default ?? mod;
    return qzModule;
  } catch {
    qzLoadFailed = true;
    return null;
  }
}

const CONNECT_TIMEOUT_MS = 2500;

// (speed Dec 18) Negative cache, like the AsanPrint detection
// cache: on a PC with no QZ Tray every slip used to pay the full
// 2.5s connect timeout before falling back. A failed probe is
// now remembered for 60s; a live connection always short-
// circuits, and starting QZ is picked up within a minute (or at
// once via clearQzAvailabilityCache from a settings test).
const QZ_FAIL_CACHE_MS = 60_000;
let qzFailedAt = 0;
let qzProbeInflight: Promise<boolean> | null = null;

export function clearQzAvailabilityCache(): void {
  qzFailedAt = 0;
}

/** Is QZ Tray reachable from this browser right now? One bounded
 *  connect attempt; a live connection short-circuits. */
export async function qzAvailable(): Promise<boolean> {
  const qz = await loadQz();
  if (!qz) return false;
  try {
    if (qz.websocket.isActive()) {
      qzFailedAt = 0;
      return true;
    }
  } catch {
    qzFailedAt = Date.now();
    return false;
  }
  if (Date.now() - qzFailedAt < QZ_FAIL_CACHE_MS) return false;
  if (qzProbeInflight) return qzProbeInflight;
  qzProbeInflight = (async () => {
    try {
      // Unsigned mode (no site certificate installed): QZ asks the PC
      // user to allow this site once. Resolving the certificate and
      // signature promises empty is the documented unsigned pattern.
      qz.security.setCertificatePromise((resolve) => resolve());
      qz.security.setSignaturePromise(() => (resolve) => resolve());
      await Promise.race([
        qz.websocket.connect(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("qz connect timeout")), CONNECT_TIMEOUT_MS),
        ),
      ]);
      const active = qz.websocket.isActive();
      qzFailedAt = active ? 0 : Date.now();
      return active;
    } catch {
      qzFailedAt = Date.now();
      return false;
    } finally {
      qzProbeInflight = null;
    }
  })();
  return qzProbeInflight;
}

/** Print one HTML document to one named printer. False on any
 *  failure — the caller falls back; nothing here throws. */
export async function qzPrintHtml(printer: string, html: string): Promise<boolean> {
  const qz = await loadQz();
  if (!qz) return false;
  try {
    if (!qz.websocket.isActive()) return false;
    const config = qz.configs.create(printer);
    await qz.print(config, [{ type: "html", format: "plain", data: html }]);
    return true;
  } catch {
    return false;
  }
}

export type QzSendOutcome = "sent" | "unconfigured" | "failed";

/** Send a kitchen-slip document by QZ per the routing plan: every
 *  ticket, to the plan's printers with its copy's label. Any job
 *  failing makes the whole send "failed" (the caller presents the
 *  document on screen instead — a duplicate copy is possible if an
 *  early job already printed, never a silently missing one). */
export async function sendKitchenDocQz(input: {
  meta: KotHtmlMeta;
  tickets: KotHtmlTicket[];
  banner: KotHtmlBanner;
  names: PrinterNames;
  paperMode: boolean;
  onlyTicketIndex?: number;
  /** Fallback REPRINT flag for every copy of the send (used when
   *  no per-ticket flags ride along). */
  reprint?: boolean;
  /** REPRINT criterion v2 (Oct 24, 2026): per-ticket, per-copy
   *  REPRINT flags aligned with `tickets` — the marking is now a
   *  property of the recorded print state of each copy, not of
   *  the producing moment (components/PrintSlips' print record,
   *  via docTicketReprints). Present flags win over `reprint`. */
  ticketReprints?: { kitchen: boolean; cashier: boolean }[];
}): Promise<QzSendOutcome> {
  const pre = planKitchenPrint({
    qzAvailable: true,
    names: input.names,
    paperMode: input.paperMode,
  });
  if (pre.route === "browser") return "unconfigured";
  if (!(await qzAvailable())) return "failed";
  const plan = planKitchenPrint({
    qzAvailable: true,
    names: input.names,
    paperMode: input.paperMode,
  });
  if (plan.route === "browser") return "failed";
  const indices =
    input.onlyTicketIndex != null
      ? [input.onlyTicketIndex]
      : input.tickets.map((_, i) => i);
  let anyTicket = false;
  for (const ti of indices) {
    const ticket = input.tickets[ti];
    if (!ticket) continue;
    anyTicket = true;
    for (const job of plan.jobs) {
      const copy = job.doc === "cashier-copy" ? "cashier" : "kitchen";
      const html = kotSlipHtml(
        input.meta,
        ticket,
        copy === "cashier" ? "CASHIER COPY" : "KITCHEN COPY",
        input.banner,
        input.ticketReprints?.[ti]?.[copy] ?? input.reprint ?? false,
      );
      if (!(await qzPrintHtml(job.printer, html))) return "failed";
    }
  }
  return anyTicket ? "sent" : "failed";
}

/** Send a bill / paid receipt by QZ: the cashier printer only. */
export async function sendBillQz(input: {
  receipt: ReceiptData;
  bill: boolean;
  names: PrinterNames;
}): Promise<QzSendOutcome> {
  const pre = planBillPrint({ qzAvailable: true, names: input.names });
  if (pre.route === "browser") return "unconfigured";
  if (!(await qzAvailable())) return "failed";
  const html = receiptHtml(input.receipt, { bill: input.bill });
  return (await qzPrintHtml(pre.jobs[0].printer, html)) ? "sent" : "failed";
}

/** Send a RETAIL bill / paid receipt by QZ (Dec 2, 2026 — slip
 *  design): the same send as sendBillQz, but the paper renders
 *  through the retail slip builder (lib/retail-slip-html.ts —
 *  the Candela-style layout, no restaurant wording) instead of
 *  the restaurant receiptHtml. The retail counter is the only
 *  caller; the restaurant till keeps sendBillQz untouched. */
export async function sendRetailBillQz(input: {
  receipt: ReceiptData;
  bill: boolean;
  names: PrinterNames;
  /** (Dec 2, Candela rail) "Print Balance" unticked = the
   *  customer's balance lines stay off the paper. Absent/true =
   *  today's slip. */
  printBalance?: boolean;
}): Promise<QzSendOutcome> {
  const pre = planBillPrint({ qzAvailable: true, names: input.names });
  if (pre.route === "browser") return "unconfigured";
  if (!(await qzAvailable())) return "failed";
  const html = retailReceiptHtml(input.receipt, {
    bill: input.bill,
    printBalance: input.printBalance,
  });
  return (await qzPrintHtml(pre.jobs[0].printer, html)) ? "sent" : "failed";
}

/** Open the cash drawer attached to one printer (165, Phase 2):
 *  the ESC/POS pulse command as a raw QZ print. Same failure
 *  doctrine as every other function here — false on any failure,
 *  never throws, never blocks the sale. A shop with no drawer, no
 *  QZ Tray or no printer name simply gets false and the sale
 *  carries on exactly as before. */
export async function kickCashDrawer(printer: string): Promise<boolean> {
  const name = printer.trim();
  if (!name) return false;
  const qz = await loadQz();
  if (!qz) return false;
  try {
    if (!(await qzAvailable())) return false;
    const hex = [...DRAWER_KICK_BYTES]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    const config = qz.configs.create(name);
    await qz.print(config, [{ type: "raw", format: "hex", data: hex }]);
    return true;
  } catch {
    return false;
  }
}
