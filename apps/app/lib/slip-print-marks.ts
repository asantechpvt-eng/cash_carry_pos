// Server-side slip print records (083, Oct 24, 2026) — the pure half.
//
// The REPRINT mark's authority is the server now: a copy printed on
// ANY device shows REPRINT on EVERY device. This module holds the
// parts that must be exactly the same on both sides of that wire
// and testable without a browser:
//
//   * the print-state key (moved here verbatim from PrintSlips —
//     the key string the device record already computes, so the
//     server record and the device cache name the same paper),
//   * the mark entries a document produces (one per ticket x copy),
//   * the pending queue for offline prints (queued on the device,
//     drained with the outbox — a print that happens offline still
//     marks once it syncs, never twice: the server dedupes on
//     (tenant, order, print_key) and the queue drops only what the
//     server stored).
//
// The network half (GET/POST /api/till/orders/[id]/print-marks,
// merging server marks into the device cache) lives in
// components/PrintSlips, next to the device record it extends.
// Mere presentation never writes here — the REPRINT criterion (v2:
// PRINTED, not presented) is unchanged.

export type SlipCopyKind = "kitchen" | "cashier";

export type SlipPrintBannerKind = "kot" | "additional" | "updated" | "cancel";

export const SLIP_PRINT_BANNER_KINDS: SlipPrintBannerKind[] = [
  "kot",
  "additional",
  "updated",
  "cancel",
];

export const SLIP_PRINT_COPY_KINDS: SlipCopyKind[] = ["kitchen", "cashier"];

/** One physical copy's print-state key: the ticket's own row id
 *  when the shape carries it (globally unique, shared by every
 *  document built from the same ticket — the send-moment doc and
 *  the bill-view doc are the SAME paper), else the order / round
 *  / fired-at triple. The banner kind is part of the key:
 *  ADDITIONAL / UPDATED / CANCEL documents are their own
 *  documents, with their own print state — a CANCEL's print never
 *  taints the round's cook slip, and vice versa. */
export function slipPrintKey(
  ticket: { ticketId?: string; round: number; firedAt: string },
  banner: { kind: "updated" | "additional" | "cancel" } | null,
  orderNumber: number,
  copy: SlipCopyKind,
): string {
  const id =
    ticket.ticketId ?? `o${orderNumber}r${ticket.round}f${ticket.firedAt}`;
  return `${id}|${banner?.kind ?? "kot"}|${copy}`;
}

/** One server print-mark row, as the client sends it. `key` is the
 *  authority (the string above); the parsed columns ride along for
 *  reading/debugging and are re-derived server-side from the key
 *  when they disagree. */
export interface SlipPrintMarkEntry {
  key: string;
  ticketId: string | null;
  round: number | null;
  bannerKind: SlipPrintBannerKind;
  copyKind: SlipCopyKind;
}

/** The shape buildPrintMarkEntries needs from a slip document —
 *  structural, so the till, Order Detail and the tests can all
 *  build entries without importing the React component file. */
export interface SlipPrintDocLike {
  tickets: { ticketId?: string; round: number; firedAt: string }[];
  banner: { kind: "updated" | "additional" | "cancel" } | null;
  orderNumber: number;
}

/** The mark entries for a whole document: every ticket x the
 *  given copies (a QZ paired send physically prints both copies
 *  of every ticket; a KDS send the kitchen copy only). With
 *  `onlyTicketIdx`, only that ticket's copies — the KOT overlay's
 *  Print prints the active ticket, never the whole document. */
export function buildPrintMarkEntries(
  doc: SlipPrintDocLike,
  copies: SlipCopyKind[] | "both",
  onlyTicketIdx?: number,
): SlipPrintMarkEntry[] {
  const kinds: SlipCopyKind[] =
    copies === "both" ? ["kitchen", "cashier"] : copies;
  const tickets =
    onlyTicketIdx != null
      ? doc.tickets[onlyTicketIdx]
        ? [doc.tickets[onlyTicketIdx]]
        : []
      : doc.tickets;
  const bannerKind = (doc.banner?.kind ?? "kot") as SlipPrintBannerKind;
  const entries: SlipPrintMarkEntry[] = [];
  for (const t of tickets) {
    for (const c of kinds) {
      entries.push({
        key: slipPrintKey(t, doc.banner, doc.orderNumber, c),
        ticketId: t.ticketId ?? null,
        round: t.round,
        bannerKind,
        copyKind: c,
      });
    }
  }
  return entries;
}

/** Parse a print-state key back into its parts. Returns null for
 *  anything that is not a key this module could have produced —
 *  the server refuses such entries (400), the client never sends
 *  them. */
export function parsePrintKey(key: unknown): {
  ticketId: string | null;
  round: number | null;
  bannerKind: SlipPrintBannerKind;
  copyKind: SlipCopyKind;
} | null {
  if (typeof key !== "string") return null;
  const parts = key.split("|");
  if (parts.length !== 3) return null;
  const [id, banner, copy] = parts;
  if (!SLIP_PRINT_BANNER_KINDS.includes(banner as SlipPrintBannerKind)) {
    return null;
  }
  if (!SLIP_PRINT_COPY_KINDS.includes(copy as SlipCopyKind)) return null;
  if (!id) return null;
  const fallback = /^o\d+r(\d+)f/.exec(id);
  return {
    ticketId: fallback ? null : id,
    round: fallback ? Number(fallback[1]) : null,
    bannerKind: banner as SlipPrintBannerKind,
    copyKind: copy as SlipCopyKind,
  };
}

/** A mark entry as the server accepts it: a well-formed key whose
 *  parsed parts agree with the carried columns (when the columns
 *  are present at all — the key is the authority and the server
 *  re-derives from it). */
export function isValidMarkEntry(e: unknown): e is SlipPrintMarkEntry {
  if (!e || typeof e !== "object") return false;
  const m = e as Record<string, unknown>;
  const parsed = parsePrintKey(m.key);
  if (!parsed) return false;
  if (m.bannerKind !== undefined && m.bannerKind !== parsed.bannerKind) {
    return false;
  }
  if (m.copyKind !== undefined && m.copyKind !== parsed.copyKind) {
    return false;
  }
  if (
    m.ticketId !== undefined &&
    m.ticketId !== null &&
    m.ticketId !== parsed.ticketId
  ) {
    return false;
  }
  // The round column rides the ticket, not the key: a ticket-id key
  // carries NO round (parsePrintKey returns null there), so a real
  // round (2, 3, …) must not be refused for disagreeing with null.
  // Only a fallback key speaks a round (o12r1f…) — and there the
  // column must agree with it.
  if (
    parsed.round !== null &&
    m.round !== undefined &&
    m.round !== null &&
    m.round !== parsed.round
  ) {
    return false;
  }
  return true;
}

/** Union of two key sets, order-stable, deduped — the merge the
 *  device cache performs when server marks arrive (and the pending
 *  queue performs when a second offline print of the same copy
 *  queues). A key already present never duplicates: a print that
 *  happens offline still marks once it syncs, never twice. */
export function mergePrintKeys(existing: string[], incoming: string[]): string[] {
  const seen = new Set(existing);
  const out = [...existing];
  for (const k of incoming) {
    if (!seen.has(k)) {
      seen.add(k);
      out.push(k);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Pending queue — offline prints, drained with the outbox.
// ---------------------------------------------------------------------------

export const PENDING_PRINT_MARKS_KEY = "asantech.pendingPrintMarks.v1";

/** One queued entry: the order the print belongs to — a server
 *  order id, or `local:<clientRef>` for a sale that has not synced
 *  yet (the server resolves the ref at drain time and answers
 *  ORDER_NOT_SYNCED until the sale lands, so the entry stays
 *  queued and retries). */
export interface PendingPrintMarksEntry {
  orderRef: string;
  keys: string[];
  queuedAt: string;
}

/** Parse the stored queue; anything malformed reads as empty —
 *  a corrupt queue must never wedge the drain (the marks are
 *  re-derivable: the device cache still holds the prints). */
export function decodePendingQueue(raw: string | null): PendingPrintMarksEntry[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: PendingPrintMarksEntry[] = [];
    for (const e of parsed) {
      if (!e || typeof e !== "object") continue;
      const entry = e as Record<string, unknown>;
      if (typeof entry.orderRef !== "string" || !entry.orderRef) continue;
      if (!Array.isArray(entry.keys)) continue;
      const keys = entry.keys.filter((k): k is string => typeof k === "string" && k.length > 0);
      if (keys.length === 0) continue;
      out.push({
        orderRef: entry.orderRef,
        keys: [...new Set(keys)],
        queuedAt:
          typeof entry.queuedAt === "string" ? entry.queuedAt : new Date().toISOString(),
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function encodePendingQueue(entries: PendingPrintMarksEntry[]): string {
  return JSON.stringify(entries);
}

/** Queue keys for an order (merging into its existing entry when
 *  one is queued — a second offline print of the same copy adds
 *  no duplicate key). */
export function enqueuePendingMarks(
  entries: PendingPrintMarksEntry[],
  orderRef: string,
  keys: string[],
  queuedAt = new Date().toISOString(),
): PendingPrintMarksEntry[] {
  const idx = entries.findIndex((e) => e.orderRef === orderRef);
  if (idx < 0) {
    return [...entries, { orderRef, keys: [...new Set(keys)], queuedAt }];
  }
  const next = [...entries];
  next[idx] = {
    ...next[idx],
    keys: mergePrintKeys(next[idx].keys, keys),
  };
  return next;
}

/** Drop one order's entry (its marks are stored server-side now). */
export function dropPendingMarks(
  entries: PendingPrintMarksEntry[],
  orderRef: string,
): PendingPrintMarksEntry[] {
  return entries.filter((e) => e.orderRef !== orderRef);
}
