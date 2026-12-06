"use client";

// Print slips pack — the paper that is NOT the customer receipt: the
// kitchen KOT, the pre-bill (guest check) and the session-close slip.
// All three render in the receipt's own 80mm white/black style and
// reuse the `.receipt-print` paper class, so the existing print
// stylesheet shows exactly the slip and nothing else. The customer
// receipt's print output is untouched BY CONSTRUCTION: ReceiptView
// and the print CSS are unmodified — these are new components that
// merely carry the same paper class (the Reports Z-report does the
// same). All printing goes through the browser's print path — the
// printer-settings fields (invoice_printer / kot_printer) remain
// stored configuration only; there is no direct-printer engine.
import type { ReactNode } from "react";
import Modal from "./Modal";
import type {
  OrderRow,
  ReceiptData,
  SessionSummaryRow,
  TillSessionRow,
} from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import { groupByKitchenSection } from "@/lib/desi-menu";
import { kotItemsTotalPaisa, slipBillTotalsRows } from "@/lib/qz-print";
import {
  buildPrintMarkEntries,
  decodePendingQueue,
  dropPendingMarks,
  encodePendingQueue,
  enqueuePendingMarks,
  mergePrintKeys,
  parsePrintKey,
  PENDING_PRINT_MARKS_KEY,
  slipPrintKey,
  type SlipCopyKind,
  type SlipPrintMarkEntry,
} from "@/lib/slip-print-marks";

// The print-state key and copy kinds live in lib/slip-print-marks
// (083) — the server record and the device cache must name the
// same paper with the same string, so the algorithm has one home.
// Re-exported here so the till / Order Detail import sites (which
// read them from this component file) keep working unchanged.
export { slipPrintKey };
export type { SlipCopyKind };

function paperWidth(paperWidthMm: number | undefined): string {
  return paperWidthMm === 58 ? "max-w-[260px]" : "max-w-[340px]";
}

const PAPER =
  "receipt-print mx-auto rounded-sm bg-white p-5 font-mono text-[13px] leading-5 text-neutral-900 shadow-2xl shadow-black/40";

/** The dark preview overlay every slip opens in: a no-print header
 *  (title + Print + Close) over the paper slip itself. Renders via
 *  the shared Modal portal, so it centres on the viewport and locks
 *  the background scroll like every other dialog in the app.
 *
 *  Print-logic perfection (Oct 23, 2026): the header is ALWAYS
 *  title + the one-line `printSummary` (what Print will print and
 *  where each document goes) + Print + Close. Only the bill and
 *  receipt views may add an `extraActions` button (their Kitchen
 *  Copy) — a kitchen-slip overlay never offers the action that
 *  opened it, and only ONE slip overlay is ever open at a time:
 *  opening a Kitchen Copy closes the bill/receipt view that
 *  launched it, so documents can never stack or bleed into each
 *  other on screen.
 *
 *  Slip presentation perfection (Oct 23, 2026): the whole sheet —
 *  header bar, summary line and documents — sits on a FULLY OPAQUE
 *  panel. The header used to float directly on the 70% backdrop,
 *  so at laptop widths the page behind showed through it and the
 *  title collided with the menu cards underneath; on the solid
 *  panel the header text can never overlap page content. The print
 *  stylesheet collapses every ancestor of a slip anyway, so the
 *  panel is screen-only by construction. */
export function SlipOverlay({
  title,
  onClose,
  onPrint,
  printSummary,
  extraActions,
  children,
}: {
  title: string;
  onClose: () => void;
  /** Print handler override (paper-kitchen-print: QZ Tray direct
   *  printing hooks in here). Absent = the browser print dialog,
   *  exactly as before. */
  onPrint?: () => void;
  /** The one plain line under the title stating what the Print
   *  action will print (lib/qz-print's printSetSummary). */
  printSummary?: string;
  /** Extra header controls rendered beside Print — ONLY the bill
   *  and receipt views (their "Kitchen Copy" button). */
  extraActions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Modal>
      <div
        className="fixed inset-0 z-50 overflow-y-auto bg-black/70 p-4"
        onClick={onClose}
      >
        <div
          className="mx-auto w-full max-w-xl overflow-hidden rounded-2xl bg-[#10151d] shadow-2xl ring-1 ring-white/15"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="no-print flex items-center justify-between gap-3 border-b border-white/10 bg-[#171e29] px-4 py-3">
            <h2 className="text-lg font-semibold text-white">{title}</h2>
            <div className="flex shrink-0 gap-2">
              {extraActions}
              <button
                onClick={() => (onPrint ? onPrint() : window.print())}
                className="rounded-xl bg-[var(--brand-solid-600)] px-4 py-2 text-sm font-medium text-white shadow-lg brand-sel-shadow transition hover:bg-[var(--brand-solid-500)]"
              >
                Print
              </button>
              <button
                onClick={onClose}
                className="rounded-xl border border-white/25 bg-white/10 px-3.5 py-2 text-sm font-medium text-white transition hover:bg-white/20"
              >
                Close
              </button>
            </div>
          </div>
          {printSummary && (
            <p className="no-print border-b border-white/10 bg-[#171e29] px-4 pb-3 text-sm font-medium text-white/85">
              {printSummary}
            </p>
          )}
          <div className="p-4">{children}</div>
        </div>
      </div>
    </Modal>
  );
}

/** A presented print SET's document switcher (slip presentation
 *  perfection, Oct 23, 2026): one document of the set is on screen
 *  at a time, picked here by its destination label ("Bill — for
 *  the customer", "Kitchen copy — kitchen printer", …). What
 *  Print prints follows the set's routing (per-document browser
 *  printing, Oct 23, 2026): under QZ Tray the whole set routes
 *  silently, each document to its own named printer, whichever
 *  tab is up — the tabs are then pure navigation. In the BROWSER
 *  path (the printer names the set's plan needs are not
 *  configured) one print dialog can only reach one printer, so
 *  Print sends ONLY the selected tab's document — the hosts mark
 *  the inactive documents .slip-print-hidden (SlipDocBlock's
 *  printHidden) and the header summary names the selected
 *  document (lib/qz-print's printBrowserDocSummary). The overlay
 *  stays open after a print, so the cashier switches tabs and
 *  prints the rest — no document is ever lost. */
export function SlipDocTabs({
  tabs,
  active,
  onChange,
}: {
  tabs: { id: string; label: string }[];
  active: string;
  onChange: (id: string) => void;
}) {
  return (
    <div className="no-print mb-4 flex flex-wrap items-center justify-center gap-2">
      {tabs.map((t) => (
        <button
          key={t.id}
          onClick={() => onChange(t.id)}
          aria-pressed={t.id === active}
          className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
            t.id === active
              ? "bg-grad-primary text-white"
              : "border border-white/25 bg-white/10 text-white hover:bg-white/20"
          }`}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

/** The document tab labels of the standard sets — the same words
 *  the header summary line and the destination chips use. */
export const SLIP_TAB_LABELS = {
  bill: "Bill — for the customer",
  receipt: "Receipt — for the customer",
  kitchenCopy: "Kitchen copy — kitchen printer",
  cashierCopy: "Cashier copy — cashier printer",
} as const;

/** One document of a presented print set, as its own clearly
 *  separated block (print-logic perfection, Oct 23, 2026): a
 *  screen-only destination chip above the paper ("KITCHEN COPY ·
 *  goes to the kitchen printer"), a visible gap before every block
 *  after the first, and a print page break so each document starts
 *  on its own slip segment — no document's text ever runs into
 *  another's, on screen or on paper. The chip never prints. */
export function SlipDocBlock({
  chip,
  first,
  screenHidden,
  printHidden,
  printActive,
  screenGap = true,
  children,
}: {
  chip: string;
  /** True for the set's first document (no gap / break before it). */
  first?: boolean;
  /** Slip presentation perfection (Oct 23, 2026): this document is
   *  not the presented set's ACTIVE tab — hidden on screen only
   *  (.slip-screen-hidden); it still prints with the set. */
  screenHidden?: boolean;
  /** Per-document browser printing (Oct 23, 2026): this document
   *  is not the tab the cashier selected AND the set is printing
   *  through the browser (no QZ routing) — hidden from the print
   *  job too (.slip-print-hidden), so one browser job carries
   *  exactly one document to exactly one printer. The document
   *  stays in the overlay, one tab away — never lost. Hosts pass
   *  this only in browser mode; under QZ routing no document of
   *  the set is print-hidden and the whole set prints as before. */
  printHidden?: boolean;
  /** Per-document browser printing: this document IS the selected
   *  tab in a browser-mode set (.slip-print-active) — its print
   *  page break is neutralised, since it is the job's only (and
   *  therefore first) document. */
  printActive?: boolean;
  /** The visible gap before a stacked document (screen-only in
   *  effect — print zeroes ancestor margins and breaks the page
   *  instead). Tabbed sets pass false: the ONE visible document
   *  needs no gap above it. */
  screenGap?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={`${first ? "" : "break-before-page"}${!first && screenGap ? " mt-10" : ""}${screenHidden ? " slip-screen-hidden" : ""}${printHidden ? " slip-print-hidden" : ""}${printActive ? " slip-print-active" : ""}`}
    >
      <p className="no-print mx-auto mb-2 w-fit rounded-full border border-white/30 bg-white/10 px-3 py-1 text-center text-xs font-semibold tracking-wide text-white">
        {chip}
      </p>
      {children}
    </div>
  );
}

/** The destination chips of the standard documents. */
export const SLIP_CHIPS = {
  kitchenCopy: "KITCHEN COPY · goes to the kitchen printer",
  cashierCopy: "CASHIER COPY · stays at the cashier till",
  bill: "BILL · for the customer — prints at the cashier printer",
  receipt: "RECEIPT · for the customer — prints at the cashier printer",
} as const;

// ---------------------------------------------------------------------------
// Kitchen KOT — one slip per (station, round) ticket. Prices ride
// BOTH copies since the owner's decision of Oct 23, 2026 (superseding
// his Oct 22 "kitchen slips never carry prices" rule): each line
// shows its amount from the order line's stored snapshot, and the
// slip foots its own lines' "Items total" — never the bill's grand
// total (service charge / tax / discount stay bill-only). A ticket
// whose lines lack prices prints no amounts at all (the all-or-
// nothing rule, lib/qz-print's kotItemsTotalPaisa) — a price is
// never guessed. (The order model has no per-line note field —
// addons are the modification channel, and they ride along.)
export interface KotSlipItem {
  qty: number;
  name: string;
  variant: string | null;
  addons: { name: string; qty: number }[];
  /** The order line's stored unit-price snapshot (paisa). Absent
   *  when the shaping path cannot know it (see KotTicketItemRow). */
  unitPricePaisa?: number | null;
  /** Desi pack (043): the item's kitchen section. Only ever set by
   *  the callers when the tenant is desi + the sections feature is
   *  on (and the ticket groups — see below); absent otherwise. */
  kitchenSection?: string | null;
}

export interface KotSlipTicket {
  /** The kot_tickets row id when the caller has it (the till uses
   *  it to dedupe realtime slip presentations). Absent on shapes
   *  built away from ticket data. */
  ticketId?: string;
  stationName: string;
  round: number;
  firedAt: string;
  items: KotSlipItem[];
  /** Desi pack (043): when true, the slip groups its items under
   *  kitchen-section headings (unset items under General). Callers
   *  set this ONLY for a desi tenant with desi_kitchen_sections on —
   *  when it is absent/false the slip renders exactly as before. */
  groupByKitchenSection?: boolean;
}

/** Paper-kitchen-print (kitchen print logic, Oct 2026): the banner
 *  a kitchen slip carries so the kitchen can tell at a glance what
 *  kind of paper it is — a fresh round needs none; a top-up round is
 *  ADDITIONAL; a change-save reprints the full corrected order as
 *  UPDATED (with the change time); removed lines / a voided order
 *  arrive as a CANCEL slip ("DO NOT COOK"). */
export type KotSlipBanner =
  | { kind: "updated"; at: string }
  | { kind: "additional" }
  | { kind: "cancel" };

/** One presentable kitchen-slip document: an order's tickets (one
 *  per station) under one banner. The till queues these (a
 *  change-save can produce a CANCEL doc and then an UPDATED doc);
 *  Order Detail's reprint builds one on demand. */
export interface KotSlipDoc {
  orderId: string;
  orderNumber: number;
  /** Waiter attribution (owner order, Oct 24 2026): the picked
   *  waiter, else the creator when the creator is a waiter —
   *  rendered on every slip of the document. Null = no waiter
   *  line, never a blank one. */
  waiterName?: string | null;
  /** Offline-queued sales only: the words the slip prints in place
   *  of an order number (the server assigns the real number at
   *  sync). Absent on every server-order document — renders exactly
   *  as before. */
  orderLabel?: string | null;
  orderType: string;
  tableName: string | null;
  deliveryAddress: string | null;
  tickets: KotSlipTicket[];
  banner: KotSlipBanner | null;
  /** REPRINT criterion v2 (owner correction, Oct 24, 2026): the
   *  mark means PRINTED, not presented — a copy is marked once
   *  this device has actually printed it (see the print record
   *  below), which every render reads for itself. This flag now
   *  only FORCES the mark regardless of the record — its one
   *  remaining producer is the converted self-order exception
   *  (the kitchen already holds that ticket from the original
   *  save, so its confirm-time copies are marked by decision,
   *  not by record). Ordinary documents leave it unset. */
  reprint?: boolean;
  /** Bill totals (owner, Oct 24, 2026 — cashier copy; Oct 24, 2026
   *  kitchen copy too): the order's receipt payload — the same
   *  figures the bill renders — so both copies carry the full
   *  bill picture under their lines. Attached by the doc's
   *  producer when the receipt could be read; absent/null = the
   *  copy renders without the block, never with guessed
   *  figures. The kitchen copy renders it only when its lines
   *  are priced (KotSlip gates on the items total). */
  billTotals?: ReceiptData | null;
}

// ---------------------------------------------------------------------------
// The device print record (REPRINT criterion v2, owner correction,
// Oct 24, 2026 — "a new order whose kitchen copy was never actually
// printed must not say REPRINT"). The mark's criterion is PRINTED,
// not presented: a round's copies are UNMARKED until that copy has
// actually been printed once — the browser Print action invoked
// with the copy as the print job's document, or a QZ job for it
// sent successfully. From the first recorded print onward, every
// later presentation of that copy carries the banner.
//
// Server authority (083, Oct 24, 2026 — owner: "apny hisb sy sb
// logic correct set kr do"): the record below is now only a FAST
// LOCAL CACHE. The server holds the print record
// (POST/GET /api/till/orders/[id]/print-marks); clients merge the
// server's marks for an order into this cache when a slip surface
// opens (refreshServerPrintMarks) and POST new marks at the same
// moments they write the cache (recordSlipPrintServer). A copy
// printed on ANY device therefore shows REPRINT on EVERY device.
// Presentation alone (send overlay shown, bill view opened,
// Kitchen Copy tapped) never writes here — or to the server.
const PRINTED_SLIPS_STORAGE_KEY = "asantech.printedSlips.v1";
const PRINTED_SLIPS_CAP = 1000;

let printedSlipsCache: Set<string> | null = null;

function loadPrintedSlips(): Set<string> {
  if (printedSlipsCache) return printedSlipsCache;
  const set = new Set<string>();
  try {
    const raw = window.localStorage.getItem(PRINTED_SLIPS_STORAGE_KEY);
    if (raw) {
      const arr = JSON.parse(raw) as unknown;
      if (Array.isArray(arr)) {
        for (const k of arr) if (typeof k === "string") set.add(k);
      }
    }
  } catch {
    // Storage unavailable (private mode, quota): the record
    // simply lives in memory for this session.
  }
  printedSlipsCache = set;
  return set;
}

// The print-state key lives in lib/slip-print-marks (083) and is
// re-exported at the top of this file — one algorithm for the
// device cache and the server record, so both name the same paper.
export function isSlipPrinted(key: string): boolean {
  return loadPrintedSlips().has(key);
}

export function markSlipPrinted(key: string): void {
  const set = loadPrintedSlips();
  if (set.has(key)) return;
  set.add(key);
  try {
    let arr = [...set];
    if (arr.length > PRINTED_SLIPS_CAP) {
      arr = arr.slice(arr.length - PRINTED_SLIPS_CAP);
    }
    window.localStorage.setItem(PRINTED_SLIPS_STORAGE_KEY, JSON.stringify(arr));
  } catch {
    // Persisting is best-effort; the in-memory record stands.
  }
}

/** Record prints for a whole document: every ticket × the given
 *  copies (a QZ paired send physically prints both copies of
 *  every ticket; a KDS send the kitchen copy only). */
export function markDocSlipPrinted(
  doc: KotSlipDoc,
  copies: SlipCopyKind[] | "both",
): void {
  const kinds: SlipCopyKind[] =
    copies === "both" ? ["kitchen", "cashier"] : copies;
  for (const t of doc.tickets) {
    for (const c of kinds) {
      markSlipPrinted(slipPrintKey(t, doc.banner, doc.orderNumber, c));
    }
  }
}

// ---------------------------------------------------------------------------
// Server print record (083) — the cross-device half.
//
// The device cache above is the fast local read path (isSlipPrinted
// stays synchronous so every slip render keeps working exactly as
// before). These functions keep it in step with the server:
//   * refreshServerPrintMarks(orderRef) — GET the order's server
//     marks and merge them into the cache (and localStorage), so a
//     copy printed on ANOTHER device shows REPRINT here. Call it
//     when a slip surface opens, before the copies render; returns
//     true when the merge added a key the cache did not have (the
//     caller bumps its render version then).
//   * recordSlipPrintServer(doc, copies, onlyTicketIdx?) — POST
//     the document's marks at the same moment the local record is
//     written (browser Print / QZ send). Best-effort and
//     fire-and-forget: a failed POST (offline, server down, or the
//     order not synced yet) queues the marks in the pending queue
//     instead — the print itself never waits on the network.
//   * drainPendingPrintMarks() — POST every queued entry; an entry
//     drops only once the server stored its marks (a
//     ORDER_NOT_SYNCED answer keeps it queued until the sale
//     lands). Called with the outbox drain, so an offline print
//     still marks once it syncs, never twice.
// ---------------------------------------------------------------------------

const DEVICE_ID_KEY = "asantech.deviceId.v1";

/** This browser's stable device label (display only — who printed,
 *  from which device). Generated once, kept in localStorage. */
function deviceLabel(): string {
  try {
    const existing = window.localStorage.getItem(DEVICE_ID_KEY);
    if (existing) return existing;
    const id =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? `device-${crypto.randomUUID().slice(0, 8)}`
        : `device-${Math.random().toString(36).slice(2, 10)}`;
    window.localStorage.setItem(DEVICE_ID_KEY, id);
    return id;
  } catch {
    return "device-unknown";
  }
}

function mergeIntoCache(keys: string[]): boolean {
  const set = loadPrintedSlips();
  const merged = mergePrintKeys([...set], keys);
  if (merged.length === set.size) return false;
  set.clear();
  for (const k of merged) set.add(k);
  try {
    window.localStorage.setItem(
      PRINTED_SLIPS_STORAGE_KEY,
      JSON.stringify(
        merged.length > PRINTED_SLIPS_CAP
          ? merged.slice(merged.length - PRINTED_SLIPS_CAP)
          : merged,
      ),
    );
  } catch {
    // Persisting is best-effort; the in-memory record stands.
  }
  return true;
}

export async function refreshServerPrintMarks(orderRef: string): Promise<boolean> {
  if (typeof window === "undefined" || !orderRef) return false;
  try {
    const res = await fetch(
      `/api/till/orders/${encodeURIComponent(orderRef)}/print-marks`,
      { method: "GET" },
    );
    if (!res.ok) return false;
    const data = (await res.json()) as {
      marks?: { key?: unknown }[];
    };
    if (!data || !Array.isArray(data.marks)) return false;
    const keys = data.marks
      .map((m) => (typeof m.key === "string" ? m.key : null))
      .filter((k): k is string => k !== null);
    return mergeIntoCache(keys);
  } catch {
    // Offline / server down: the local cache stands; the next
    // refresh (next slip open) retries.
    return false;
  }
}

function loadPendingMarks(): { orderRef: string; keys: string[]; queuedAt: string }[] {
  try {
    return decodePendingQueue(window.localStorage.getItem(PENDING_PRINT_MARKS_KEY));
  } catch {
    return [];
  }
}

function savePendingMarks(
  entries: { orderRef: string; keys: string[]; queuedAt: string }[],
): void {
  try {
    window.localStorage.setItem(PENDING_PRINT_MARKS_KEY, encodePendingQueue(entries));
  } catch {
    // Persisting is best-effort; the in-memory print already
    // stands on this device.
  }
}

async function postPrintMarks(
  orderRef: string,
  entries: SlipPrintMarkEntry[],
): Promise<{ ok: boolean; notSynced: boolean }> {
  const res = await fetch(
    `/api/till/orders/${encodeURIComponent(orderRef)}/print-marks`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ marks: entries, deviceLabel: deviceLabel() }),
    },
  );
  if (res.ok) return { ok: true, notSynced: false };
  if (res.status === 404) {
    try {
      const data = (await res.json()) as { code?: string };
      if (data.code === "ORDER_NOT_SYNCED") return { ok: false, notSynced: true };
    } catch {
      // Fall through to a plain failure.
    }
  }
  return { ok: false, notSynced: false };
}

/** POST a document's marks; on any failure queue them for the
 *  drain instead. Never throws, never blocks the print. */
export async function recordSlipPrintServer(
  doc: KotSlipDoc,
  copies: SlipCopyKind[] | "both",
  onlyTicketIdx?: number,
): Promise<void> {
  if (typeof window === "undefined") return;
  const entries = buildPrintMarkEntries(doc, copies, onlyTicketIdx);
  if (entries.length === 0) return;
  const keys = entries.map((e) => e.key);
  try {
    const { ok } = await postPrintMarks(doc.orderId, entries);
    if (ok) return;
  } catch {
    // Offline / transport failure: queue below.
  }
  savePendingMarks(
    enqueuePendingMarks(loadPendingMarks(), doc.orderId, keys),
  );
}

/** Drain the pending queue (called with the outbox drain): every
 *  queued entry is POSTed; an entry drops only once the server
 *  stored its marks. Returns what synced and what is still
 *  queued. */
export async function drainPendingPrintMarks(): Promise<{
  synced: number;
  remaining: number;
}> {
  if (typeof window === "undefined") return { synced: 0, remaining: 0 };
  const queued = loadPendingMarks();
  if (queued.length === 0) return { synced: 0, remaining: 0 };
  let remaining = [...queued];
  let synced = 0;
  for (const entry of queued) {
    const entries: SlipPrintMarkEntry[] = entry.keys
      .map((key) => {
        // Re-derive the parsed columns from the key (the key is
        // the authority); an unparseable queued key is dropped
        // with its entry rather than wedging the drain.
        const parsed = parsePrintKey(key);
        if (!parsed) return null;
        return {
          key,
          ticketId: parsed.ticketId,
          round: parsed.round,
          bannerKind: parsed.bannerKind,
          copyKind: parsed.copyKind,
        } satisfies SlipPrintMarkEntry;
      })
      .filter((e): e is SlipPrintMarkEntry => e !== null);
    if (entries.length === 0) {
      remaining = dropPendingMarks(remaining, entry.orderRef);
      continue;
    }
    try {
      const { ok } = await postPrintMarks(entry.orderRef, entries);
      if (ok) {
        remaining = dropPendingMarks(remaining, entry.orderRef);
        synced += 1;
      }
      // Not-ok (incl. ORDER_NOT_SYNCED): the entry stays queued
      // and the next drain retries it.
    } catch {
      // Transport failure: keep queued, retry next drain.
    }
  }
  savePendingMarks(remaining);
  return { synced, remaining: remaining.length };
}

/** Per-ticket REPRINT flags for a QZ send of this document,
 *  computed BEFORE the send records its own print: a copy sends
 *  marked when the document forces it (the converted self-order
 *  exception) or this device already printed that copy once. */
export function docTicketReprints(
  doc: KotSlipDoc,
): { kitchen: boolean; cashier: boolean }[] {
  return doc.tickets.map((t) => ({
    kitchen:
      (doc.reprint ?? false) ||
      isSlipPrinted(slipPrintKey(t, doc.banner, doc.orderNumber, "kitchen")),
    cashier:
      (doc.reprint ?? false) ||
      isSlipPrinted(slipPrintKey(t, doc.banner, doc.orderNumber, "cashier")),
  }));
}

export interface KotSlipProps {
  tenantName: string;
  branchName: string;
  paperWidthMm?: number;
  orderNumber: number;
  /** Offline-queued sales only: printed in place of the order
   *  number (see KotSlipDoc.orderLabel). */
  orderLabel?: string | null;
  /** Invoice Studio (027): the counter-pickup token, when the order
   *  carries one — the kitchen calls the token, the customer holds
   *  the receipt with the same number. Absent = slip unchanged. */
  tokenNo?: number | null;
  orderType: string;
  tableName: string | null;
  deliveryAddress: string | null;
  /** Waiter attribution (owner order, Oct 24 2026) — see
   *  KotSlipDoc.waiterName. */
  waiterName?: string | null;
  ticket: KotSlipTicket;
  /** Which physical copy this is — "KITCHEN COPY" (the default, the
   *  pre-paper-print rendering) or "CASHIER COPY" (the second copy
   *  of a paper-mode two-copy job). */
  copyLabel?: string;
  /** The document's banner (UPDATED / ADDITIONAL / CANCEL). */
  banner?: KotSlipBanner | null;
  /** This copy is a REPRINT (produced outside its send moment):
   *  the slip carries the REPRINT box under its copy label. */
  reprint?: boolean;
  /** This slip is the topmost print document on the page (it is
   *  presented OVER another slip — e.g. over the receipt view): the
   *  print CSS then prints ONLY the .print-top slips, so two
   *  documents never mix in one print job. */
  printTop?: boolean;
  /** Bill totals: the order's receipt payload (see
   *  KotSlipDoc.billTotals). Rendered on the CASHIER COPY whenever
   *  present, and on the KITCHEN COPY when its lines are priced. */
  billTotals?: ReceiptData | null;
}

export function KotSlip({
  tenantName,
  branchName,
  paperWidthMm,
  orderNumber,
  orderLabel,
  tokenNo,
  orderType,
  tableName,
  deliveryAddress,
  waiterName,
  ticket,
  copyLabel = "KITCHEN COPY",
  banner,
  reprint,
  printTop,
  billTotals,
}: KotSlipProps) {
  // REPRINT criterion v2 (Oct 24, 2026): this copy carries the
  // mark when it was PRINTED once before on this device (the
  // print record above) — the producer's `reprint` flag only
  // forces it (the converted self-order exception). A copy that
  // was merely presented, however many times, stays unmarked.
  const showReprint =
    (reprint ?? false) ||
    isSlipPrinted(
      slipPrintKey(
        ticket,
        banner ?? null,
        orderNumber,
        copyLabel === "CASHIER COPY" ? "cashier" : "kitchen",
      ),
    );
  // Slip prices (owner decision, Oct 23, 2026): the ticket is
  // priced only when EVERY line carries its stored snapshot (the
  // all-or-nothing rule shared with the QZ payload) — then each
  // line shows its amount and the slip foots its own Items total.
  const itemsTotalPaisa = kotItemsTotalPaisa(ticket.items);
  const renderItem = (item: KotSlipItem, i: number) => (
    <div key={i} className="mb-1.5">
      <div className="flex justify-between text-sm font-bold">
        <span>
          {item.qty} × {item.name}
          {item.variant ? ` (${item.variant})` : ""}
        </span>
        {itemsTotalPaisa != null && (
          <span>{formatPaisa(item.qty * (item.unitPricePaisa ?? 0), "")}</span>
        )}
      </div>
      {item.addons.map((a, j) => (
        <div key={j} className="pl-4 text-xs text-neutral-700">
          + {a.name} ×{a.qty}
        </div>
      ))}
    </div>
  );
  return (
    <div className={`${PAPER} ${paperWidth(paperWidthMm)}${printTop ? " print-top" : ""}`}>
      <div className="text-center">
        <p className="text-base font-bold">{tenantName}</p>
        <p>{branchName}</p>
        <p className="mt-2 border-y-2 border-neutral-900 py-1 text-lg font-extrabold tracking-widest">
          {copyLabel}
        </p>
        {showReprint && (
          <p className="mt-2 border-2 border-neutral-900 px-1 py-1 text-sm font-extrabold tracking-wide">
            ↻ REPRINT
            <span className="block text-xs font-bold">
              This order was already sent to the kitchen — do not cook it again.
            </span>
          </p>
        )}
        {banner?.kind === "updated" && (
          <p className="mt-2 border-2 border-neutral-900 px-1 py-1 text-sm font-extrabold tracking-wide">
            ⚠ UPDATED — ORDER CHANGED
            <span className="block text-xs font-bold">
              Changed at {new Date(banner.at).toLocaleString("en-PK")}
            </span>
          </p>
        )}
        {banner?.kind === "additional" && (
          <p className="mt-2 border-2 border-neutral-900 px-1 py-1 text-sm font-extrabold tracking-wide">
            ADDITIONAL — MORE ITEMS
          </p>
        )}
        {banner?.kind === "cancel" && (
          <p className="mt-2 border-2 border-neutral-900 px-1 py-1 text-sm font-extrabold tracking-wide">
            ✖ CANCELLED — DO NOT COOK
          </p>
        )}
        <p className="mt-1 text-sm font-bold">{ticket.stationName}</p>
      </div>
      <div className="my-3 border-t border-dashed" />
      {/* Owner, Oct 25, 2026 — the daily order sequence appears
          on NO printed slip, kitchen and cashier copies included.
          Only a label renders here — e.g. an offline ticket's
          "OFFLINE · QUEUED". The Token row below stays: it is the
          ticket's identifier for matching the paper slip to its
          KDS ticket. */}
      {orderLabel && (
        <div className="flex justify-between">
          <span>Order</span>
          <span className="text-base font-bold">{orderLabel}</span>
        </div>
      )}
      {tokenNo != null && (
        <div className="flex justify-between">
          <span>Token</span>
          <span className="text-base font-bold">{tokenNo}</span>
        </div>
      )}
      <div className="flex justify-between text-xs">
        <span>
          {orderType === "dine_in"
            ? "Dine-in"
            : orderType === "delivery"
              ? "🛵 Delivery"
              : orderType === "service"
                ? "🛎 Service"
                : orderType === "drive_thru"
                  ? "🚗 Drive-Thru"
                  : "Takeaway"}
          {tableName ? ` · Table ${tableName}` : ""}
        </span>
        <span>Round {ticket.round}</span>
      </div>
      <div className="flex justify-between text-xs">
        <span>Fired</span>
        <span>{new Date(ticket.firedAt).toLocaleString("en-PK")}</span>
      </div>
      {waiterName && (
        <div className="flex justify-between text-xs font-bold">
          <span>Waiter</span>
          <span>{waiterName}</span>
        </div>
      )}
      {orderType === "delivery" && deliveryAddress && (
        <div className="mt-1 text-xs">
          <span>📍 Deliver to: </span>
          <span className="font-bold">{deliveryAddress}</span>
        </div>
      )}
      <div className="my-3 border-t border-dashed" />
      {ticket.groupByKitchenSection ? (
        // Desi pack (043): items grouped under kitchen-section
        // headings in canonical section order; unset items land
        // under General (groupByKitchenSection, lib/desi-menu.ts).
        groupByKitchenSection(ticket.items, (item) => item.kitchenSection).map(
          (group) => (
            <div key={group.section} className="mb-2">
              <p className="mb-1 border-b border-neutral-300 pb-0.5 text-xs font-extrabold uppercase tracking-widest">
                {group.label}
              </p>
              {group.items.map((item, i) => renderItem(item, i))}
            </div>
          ),
        )
      ) : (
        ticket.items.map((item, i) => renderItem(item, i))
      )}
      {itemsTotalPaisa != null && (
        <div className="flex justify-between text-sm font-bold">
          <span>Items total</span>
          <span>{formatPaisa(itemsTotalPaisa)}</span>
        </div>
      )}
      {(copyLabel === "CASHIER COPY" || itemsTotalPaisa != null) && billTotals && (
        // The full bill picture (owner, Oct 24, 2026 — cashier
        // copy; Oct 24, 2026 kitchen copy too) — the order's own
        // totals from its receipt payload, row for row as the bill
        // presents them (lib/qz-print's slipBillTotalsRows is the
        // one source both renderers share). The kitchen copy
        // renders it only when its lines are priced.
        <div className="mt-1">
          {slipBillTotalsRows(billTotals).map((r, i) => (
            <div key={i}>
              {r.strong && <div className="my-2 border-t border-double" />}
              <div
                className={
                  r.strong
                    ? "flex justify-between text-base font-bold"
                    : "flex justify-between"
                }
              >
                <span>{r.label}</span>
                <span>{r.amount}</span>
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="my-3 border-t border-dashed" />
      <p className="text-center text-xs text-neutral-600">
        {itemsTotalPaisa != null || (copyLabel === "CASHIER COPY" && billTotals)
          ? `— ${copyLabel.toLowerCase()} —`
          : `— ${copyLabel.toLowerCase()} · no prices —`}
      </p>
    </div>
  );
}

/** An order's tickets → slip tickets, with the presentation
 *  filters: one round only, live tickets only, or a subset of order
 *  lines (a CANCEL slip's removed lines). The one shaping every
 *  kitchen-slip surface shares (till queue, Order Detail reprint). */
export function slipTicketsForOrder(
  order: OrderRow,
  opts?: {
    round?: number | null;
    includeCancelled?: boolean;
    onlyOrderItemIds?: ReadonlySet<string>;
  },
): KotSlipTicket[] {
  // Slip prices (Oct 23, 2026): a ticket line's price is the order
  // line's stored unit-price snapshot. The ticket payload carries
  // it (lib/kot joins order_items); the order detail's own lines
  // are the fallback join — both read the same snapshot column,
  // never the live menu.
  const priceByLineId = new Map(
    (order.items ?? []).map((li) => [li.id, li.unit_price_paisa]),
  );
  return (order.tickets ?? [])
    .filter(
      (t) =>
        (opts?.round == null || t.kot_round === opts.round) &&
        (opts?.includeCancelled === true || t.status !== "cancelled"),
    )
    .map<KotSlipTicket>((t) => ({
      ticketId: t.id,
      stationName: t.station_name,
      round: t.kot_round,
      firedAt: t.created_at,
      // Desi pack (043): group by kitchen section only when the
      // API actually sent the field (desi tenant + feature on).
      groupByKitchenSection: (t.items ?? []).some(
        (i) => i.kitchen_section !== undefined,
      ),
      items: (t.items ?? [])
        .filter(
          (i) =>
            !opts?.onlyOrderItemIds || opts.onlyOrderItemIds.has(i.order_item_id),
        )
        .map((i) => ({
          qty: i.qty,
          name: i.name_snapshot,
          variant: i.variant_name_snapshot,
          addons: (i.addons ?? []).map((a) => ({ name: a.name, qty: a.qty })),
          kitchenSection: i.kitchen_section,
          unitPricePaisa:
            i.unit_price_paisa ?? priceByLineId.get(i.order_item_id) ?? null,
        })),
    }))
    .filter((t) => t.items.length > 0);
}

/** Paper mode's two-copy job (kitchen print logic, Oct 2026): the
 *  kitchen slip exists in TWO places — one copy for the kitchen, one
 *  for the cashier — so one Print tap (or one QZ job pair) yields
 *  both. copies = 1 renders the single KITCHEN COPY (KDS tenants,
 *  and every pre-paper-print caller).
 *
 *  Print-logic perfection (Oct 23, 2026): each copy renders as its
 *  own SlipDocBlock — destination chip on screen, a visible gap,
 *  and a print page break before the second copy — instead of two
 *  papers running together in one scroll. `first` says whether
 *  this set's first copy leads the whole presented set (false when
 *  a bill document leads it — the unpaid-bill pairing). */
export function KotSlipCopies({
  copies,
  first = true,
  activeCopy,
  printCopy,
  ...slip
}: KotSlipProps & {
  copies: 1 | 2;
  first?: boolean;
  /** Slip presentation perfection (Oct 23, 2026): when a caller
   *  tabs the presented set (SlipDocTabs), only the active copy is
   *  on screen — "kitchen" / "cashier" show that copy, "none" hides
   *  both (another document of the set is the active tab). Absent =
   *  both copies stack on screen, exactly as before. */
  activeCopy?: "kitchen" | "cashier" | "none";
  /** Per-document browser printing (Oct 23, 2026): in the BROWSER
   *  path (no QZ routing for this set), the ONE copy a browser
   *  print job may carry — the copy whose tab is selected
   *  ("none" when another document of the set is selected: both
   *  copies then stay out of the job). The other copy is
   *  print-hidden, not removed — it prints when its tab is
   *  picked. Absent = QZ routing (or a single-copy presentation):
   *  both copies print with the set, exactly as before. */
  printCopy?: "kitchen" | "cashier" | "none";
}) {
  if (copies !== 2) {
    return (
      <SlipDocBlock
        chip={SLIP_CHIPS.kitchenCopy}
        first={first}
        printHidden={printCopy !== undefined && printCopy !== "kitchen"}
        printActive={printCopy === "kitchen"}
      >
        <KotSlip {...slip} />
      </SlipDocBlock>
    );
  }
  const tabbed = activeCopy !== undefined;
  return (
    <>
      <SlipDocBlock
        chip={SLIP_CHIPS.kitchenCopy}
        first={first}
        screenGap={!tabbed}
        screenHidden={tabbed && activeCopy !== "kitchen"}
        printHidden={printCopy !== undefined && printCopy !== "kitchen"}
        printActive={printCopy === "kitchen"}
      >
        <KotSlip {...slip} copyLabel="KITCHEN COPY" />
      </SlipDocBlock>
      <SlipDocBlock
        chip={SLIP_CHIPS.cashierCopy}
        screenGap={!tabbed}
        screenHidden={tabbed && activeCopy !== "cashier"}
        printHidden={printCopy !== undefined && printCopy !== "cashier"}
        printActive={printCopy === "cashier"}
      >
        <KotSlip {...slip} copyLabel="CASHIER COPY" />
      </SlipDocBlock>
    </>
  );
}

// ---------------------------------------------------------------------------
// Pre-bill / guest check — the receipt's figures for an UNPAID order,
// rendered from the same stored engine output the receipt uses
// (GET /api/till/orders/[id]/receipt), but stamped as a bill: no
// payments, no change, no PAID badge and NO FBR block. FBR invoice
// numbers are assigned at payment time only; printing a bill is a
// read — it can never consume one.
export function PreBillSlip({
  receipt,
  printTop,
}: {
  receipt: ReceiptData;
  /** The bill leads a presented print SET (the unpaid-bill pairing:
   *  bill + the kitchen slip's copies): the print CSS then prints
   *  only the set's .print-top documents. */
  printTop?: boolean;
}) {
  const width = paperWidth(receipt.paper_width_mm);
  const includedTaxPaisa = (receipt.tax_breakdown ?? []).reduce(
    (a, g) => a + (g.included_paisa ?? 0),
    0,
  );
  const baseTaxLabel =
    includedTaxPaisa > 0 && includedTaxPaisa >= receipt.tax_total_paisa
      ? "Tax (included)"
      : includedTaxPaisa > 0
        ? "Tax (part included)"
        : "Tax";
  // Schema 044: same applied-rate labelling as the receipt — an
  // override order's pre-bill names the percent it was rung at.
  const pct = (v: number) => String(Math.round(v * 1000) / 1000);
  const taxLabel =
    receipt.tax_percent_override != null
      ? baseTaxLabel === "Tax"
        ? `Tax (${pct(receipt.tax_percent_override)}%)`
        : `${baseTaxLabel.slice(0, -1)}, ${pct(receipt.tax_percent_override)}%)`
      : baseTaxLabel;
  return (
    <div className={`${PAPER} ${width}${printTop ? " print-top" : ""}`}>
      <div className="text-center">
        <p className="text-base font-bold">{receipt.tenant_name}</p>
        <p>{receipt.branch_name}</p>
        {receipt.branch_address && <p className="text-xs">{receipt.branch_address}</p>}
        {receipt.branch_phone && <p className="text-xs">{receipt.branch_phone}</p>}
        {receipt.header && <p className="mt-1 whitespace-pre-line text-xs">{receipt.header}</p>}
      </div>
      <p className="mt-3 border-y-2 border-neutral-900 py-1.5 text-center text-sm font-extrabold tracking-wide">
        BILL — NOT A PAID RECEIPT
      </p>
      {/* Owner, Oct 25, 2026 — the daily order sequence never
          shows on the customer bill: a customer reading "#1" or
          "#347" learns how many orders the day has done. The number
          stays internal — KDS screen, Orders board, order detail,
          records, APIs — and appears on NO printed slip. Only a
          label renders here — e.g. an offline bill's
          "OFFLINE · QUEUED". */}
      {receipt.order_label && (
        <div className="mt-3 flex justify-between">
          <span>Order</span>
          <span className="text-base font-bold">{receipt.order_label}</span>
        </div>
      )}
      <div className="flex justify-between text-xs">
        <span>
          {receipt.type === "dine_in"
            ? "Dine-in"
            : receipt.type === "delivery"
              ? "🛵 Delivery"
              : receipt.type === "service"
                ? "🛎 Service"
                : receipt.type === "drive_thru"
                  ? "🚗 Drive-Thru"
                  : "Takeaway"}
          {receipt.table_name ? ` · Table ${receipt.table_name}` : ""}
        </span>
        <span>{new Date(receipt.created_at).toLocaleString("en-PK")}</span>
      </div>
      {receipt.cashier_name && (
        <div className="flex justify-between text-xs">
          <span>Cashier</span>
          <span>{receipt.cashier_name}</span>
        </div>
      )}
      {receipt.waiter_name && (
        <div className="flex justify-between text-xs">
          <span>Waiter</span>
          <span>{receipt.waiter_name}</span>
        </div>
      )}
      {receipt.type === "delivery" && (
        <>
          {receipt.customer && (
            <div className="flex justify-between text-xs">
              <span>Customer</span>
              <span>{receipt.customer.name} · {receipt.customer.phone}</span>
            </div>
          )}
          {receipt.delivery_address && (
            <div className="mt-1 text-xs">
              <span>📍 Deliver to: </span>
              <span className="font-bold">{receipt.delivery_address}</span>
            </div>
          )}
        </>
      )}
      <div className="my-3 border-t border-dashed" />
      {receipt.lines.map((line, i) => (
        <div key={i} className="mb-1">
          <div className="flex justify-between">
            <span>
              {line.qty} × {line.name}
              {line.variant ? ` (${line.variant})` : ""}
            </span>
            <span>{formatPaisa(line.line_total_paisa, "")}</span>
          </div>
          {line.addons
            .filter((a) => !a.deal_component)
            .map((a, j) => (
              <div key={j} className="flex justify-between pl-4 text-xs text-neutral-600">
                <span>+ {a.qty} × {a.name}</span>
                <span>{formatPaisa(a.price_paisa * a.qty, "")}</span>
              </div>
            ))}
          {line.addons.some((a) => a.deal_component) && (
            <div className="pl-4 text-xs text-neutral-500">
              includes: {line.addons.filter((a) => a.deal_component).map((a) => `${a.qty} × ${a.name}`).join(", ")}
            </div>
          )}
          {line.line_discount_paisa > 0 && (
            <div className="flex justify-between pl-4 text-xs text-neutral-600">
              <span>line discount</span>
              <span>−{formatPaisa(line.line_discount_paisa, "")}</span>
            </div>
          )}
        </div>
      ))}
      <div className="my-3 border-t border-dashed" />
      <div className="flex justify-between">
        <span>Subtotal</span>
        <span>{formatPaisa(receipt.subtotal_paisa, "")}</span>
      </div>
      {receipt.discount && (
        <div className="flex justify-between">
          <span>
            Discount{receipt.discount.name ? ` (${receipt.discount.name})` : ""}
            {receipt.discount.reason ? ` — ${receipt.discount.reason}` : ""}
          </span>
          <span>−{formatPaisa(receipt.discount.amount_paisa, "")}</span>
        </div>
      )}
      {receipt.service_charges.map((c, i) => (
        <div key={i} className="flex justify-between">
          <span>
            {c.rate_percent != null ? `${c.name} (${pct(c.rate_percent)}%)` : c.name}
          </span>
          <span>{formatPaisa(c.amount_paisa, "")}</span>
        </div>
      ))}
      {receipt.type === "delivery" && (
        <div className="flex justify-between">
          <span>Delivery fee</span>
          <span>
            {(receipt.delivery_fee_paisa ?? 0) > 0
              ? formatPaisa(receipt.delivery_fee_paisa ?? 0, "")
              : "FREE"}
          </span>
        </div>
      )}
      <div className="flex justify-between">
        <span>{taxLabel}</span>
        <span>{formatPaisa(receipt.tax_total_paisa, "")}</span>
      </div>
      <div className="my-2 border-t border-double" />
      <div className="flex justify-between text-base font-bold">
        <span>TOTAL</span>
        <span>{formatPaisa(receipt.grand_total_paisa, receipt.currency_symbol)}</span>
      </div>
      <div className="my-3 border-t border-dashed" />
      <p className="text-center text-xs text-neutral-600">
        Please pay at the counter. This bill is not a paid receipt.
      </p>
      {receipt.footer && (
        <p className="mt-2 whitespace-pre-line text-center text-xs">{receipt.footer}</p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Session-close slip — the Z-trail the cashier takes home. Every figure
// is the close response's own number (the same summary the close
// screen showed): nothing is recomputed here.
export function SessionSlip({
  tenantName,
  branchName,
  cashierName,
  currencySymbol,
  session,
  summary,
}: {
  tenantName: string;
  branchName: string;
  cashierName: string;
  currencySymbol: string;
  session: TillSessionRow;
  summary: SessionSummaryRow;
}) {
  const sym = currencySymbol || "";
  return (
    <div className={`${PAPER} max-w-[340px]`}>
      <div className="text-center">
        <p className="text-base font-bold">{tenantName}</p>
        <p>{branchName}</p>
        <p className="mt-2 border-y-2 border-neutral-900 py-1 text-lg font-extrabold tracking-widest">
          SESSION CLOSE
        </p>
      </div>
      <div className="my-3 border-t border-dashed" />
      <div className="flex justify-between text-xs">
        <span>Cashier</span>
        <span>{cashierName}</span>
      </div>
      <div className="flex justify-between text-xs">
        <span>Opened</span>
        <span>{new Date(session.opened_at).toLocaleString("en-PK")}</span>
      </div>
      {session.closed_at && (
        <div className="flex justify-between text-xs">
          <span>Closed</span>
          <span>{new Date(session.closed_at).toLocaleString("en-PK")}</span>
        </div>
      )}
      <div className="flex justify-between">
        <span>Opening float</span>
        <span>{formatPaisa(session.opening_float_paisa, sym)}</span>
      </div>
      <div className="my-3 border-t border-dashed" />
      <div className="flex justify-between">
        <span>Paid orders</span>
        <span>{summary.paid_orders}</span>
      </div>
      <div className="flex justify-between text-xs text-neutral-600">
        <span>Open / held / voided</span>
        <span>{summary.open_orders} / {summary.held_orders} / {summary.voided_orders}</span>
      </div>
      <div className="flex justify-between">
        <span>Gross (paid)</span>
        <span>{formatPaisa(summary.gross_paisa, sym)}</span>
      </div>
      <div className="flex justify-between">
        <span>Refunds</span>
        <span>{summary.refunds} · {formatPaisa(summary.refunds_paisa, sym)}</span>
      </div>
      <div className="my-3 border-t border-dashed" />
      {summary.payments_by_method.map((m) => (
        <div key={`${m.name}-${m.type}`} className="flex justify-between">
          <span>{m.name} × {m.payments}</span>
          <span>{formatPaisa(m.amount_paisa, sym)}</span>
        </div>
      ))}
      <div className="my-3 border-t border-dashed" />
      <div className="flex justify-between">
        <span>Expected cash</span>
        <span>{formatPaisa(summary.expected_paisa, sym)}</span>
      </div>
      <div className="flex justify-between">
        <span>Counted cash</span>
        <span>
          {session.blind_count_paisa !== null
            ? formatPaisa(session.blind_count_paisa, sym)
            : "—"}
        </span>
      </div>
      <div className="flex justify-between text-base font-bold">
        <span>Variance</span>
        <span>
          {session.variance_paisa !== null
            ? formatPaisa(session.variance_paisa, sym)
            : "—"}
        </span>
      </div>
    </div>
  );
}
