// KDS board, paper mode (schema 050): how the board decides it is
// showing a paper kitchen, and the "today" count for its reassurance
// line. Pure helpers — the board feeds them the tickets it already
// loaded; nothing here fetches or writes.
//
// The mode source is the tickets payload itself: in paper mode every
// ticket is born acknowledged with acknowledged_via = "paper_mode"
// (the same field the ticket cards print "Auto-accepted — paper mode"
// from). A tenant switched back to a kitchen screen is protected by
// the second condition: paper tickets are NEVER born in status "new",
// so any ticket still waiting in "new" means a screen is genuinely
// being worked and the board must stay actionable.

import { tradingDayOf } from "./notification-kinds.ts";

export interface KdsPaperTicket {
  status: string;
  acknowledged_via?: string | null;
  created_at: string;
}

/** True when the loaded board belongs to a paper-mode kitchen: at
 *  least one ticket was auto-accepted via paper mode, and no ticket
 *  is waiting in "new" (which only a live kitchen screen produces). */
export function isPaperModeBoard(
  tickets: Pick<KdsPaperTicket, "status" | "acknowledged_via">[],
): boolean {
  let sawPaper = false;
  for (const t of tickets) {
    if (t.status === "new") return false;
    if (t.acknowledged_via === "paper_mode") sawPaper = true;
  }
  return sawPaper;
}

/** Start of the current trading day as epoch ms. The trading day IS
 *  the Asia/Karachi calendar day (midnight boundary, owner decision
 *  Oct 21, 2026) — the shared definition tradingDayOf in
 *  lib/notification-kinds.ts applies POS-wide, so this helper derives
 *  the day from it rather than keeping a boundary of its own.
 *  Asia/Karachi is UTC+5 year-round (no DST), so the Karachi day
 *  starts at 19:00 UTC the previous day. */
export function tradingDayStartMs(nowMs: number): number {
  const [y, m, d] = tradingDayOf(new Date(nowMs)).split("-").map(Number);
  return Date.UTC(y, m - 1, d) - 5 * 3_600_000;
}

/** How many of the loaded tickets were created in the current
 *  trading day — the paper panel's "tickets today" figure. */
export function countTodaysTickets(
  tickets: Pick<KdsPaperTicket, "created_at">[],
  nowMs: number,
): number {
  const start = tradingDayStartMs(nowMs);
  let n = 0;
  for (const t of tickets) {
    if (new Date(t.created_at).getTime() >= start) n += 1;
  }
  return n;
}

// ---- Paper-mode slip list (owner order Oct 23, 2026) ----------------
// Paper mode has no kitchen screen to work, but the day's slips still
// need to be SEEN — and an unpaid slip is the cashier's shortest path
// to the till: tap the slip, the order opens in the Till, take the
// payment there. The board stays view + jump only: no acknowledge /
// start / ready buttons and no ticking timers (the Oct 21 rule). The
// helpers below shape what the board already loaded into today's
// slip cards; nothing here fetches or writes.

/** The ticket facts a paper slip card reads. A structural subset of
 *  the board's ticket row (lib/client KotTicketRow) — the board
 *  passes its rows straight in. */
export interface PaperSlipTicket {
  status: string;
  order_status: string;
  created_at: string;
}

/** Today's tickets, newest first — the paper list's order. "Today"
 *  is the trading day (see tradingDayStartMs). Ties keep the feed's
 *  relative order (Array.prototype.sort is stable). */
export function todaysTicketsNewestFirst<T extends { created_at: string }>(
  tickets: readonly T[],
  nowMs: number,
): T[] {
  const start = tradingDayStartMs(nowMs);
  return tickets
    .filter((t) => new Date(t.created_at).getTime() >= start)
    .sort(
      (a, b) =>
        new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
    );
}

// ---- Locally queued orders on the kitchen page (Oct 23, 2026) ----
// An order rung offline lives in the till's outbox (lib/outbox.ts)
// until it syncs — the server has never seen it, so it has no
// ticket and cannot arrive through the board's feed. The kitchen
// still cooked it (its slip printed at the till), so the board
// shows it: shaped from the outbox ops on THIS device, marked as
// queued, listed with the day's paper slips. When the op syncs it
// leaves the outbox and its server ticket takes the card's place —
// the same order is never shown twice, because a synced op is no
// longer in the queue these cards are built from.

/** The outbox op facts a local slip card reads — a structural
 *  subset of lib/outbox's OfflineSaleOp (plus its queue record's
 *  failed flag), so the board can feed localStorage-parsed ops
 *  straight in. */
export interface LocalQueueOp {
  clientRef: string;
  soldAt: string;
  branchId: string;
  type: string;
  finalStatus: "open" | "held" | "paid";
  failed?: boolean;
  lines: {
    qty: number;
    name: string;
    variantName: string | null;
    kitchenSection?: string | null;
    addons: { name: string; qty: number }[];
  }[];
  soldTotals: { grandTotalPaisa: number };
}

export interface LocalSlipCard {
  clientRef: string;
  soldAt: string;
  type: string;
  /** "open" (sent to the kitchen, unpaid) / "held" (parked, not
   *  sent) / "paid" (settled at the till, awaiting sync). */
  finalStatus: "open" | "held" | "paid";
  failed: boolean;
  totalPaisa: number;
  items: {
    qty: number;
    name: string;
    variantName: string | null;
    kitchenSection?: string | null;
    addons: { name: string; qty: number }[];
  }[];
}

/** Today's queued ops for one branch as local slip cards, newest
 *  first — the paper list's own order. Held ops are included: the
 *  kitchen page is also where the staff sees what this device is
 *  holding; the card's status line says it is parked, not sent. */
export function localSlipCardsFromOps(
  ops: readonly LocalQueueOp[],
  branchId: string,
  nowMs: number,
): LocalSlipCard[] {
  const start = tradingDayStartMs(nowMs);
  return ops
    .filter(
      (o) =>
        o.branchId === branchId &&
        new Date(o.soldAt).getTime() >= start,
    )
    .map((o) => ({
      clientRef: o.clientRef,
      soldAt: o.soldAt,
      type: o.type,
      finalStatus: o.finalStatus,
      failed: o.failed === true,
      totalPaisa: o.soldTotals.grandTotalPaisa,
      items: o.lines.map((l) => ({
        qty: l.qty,
        name: l.name,
        variantName: l.variantName,
        kitchenSection: l.kitchenSection,
        addons: l.addons.map((a) => ({ name: a.name, qty: a.qty })),
      })),
    }))
    .sort(
      (a, b) => new Date(b.soldAt).getTime() - new Date(a.soldAt).getTime(),
    );
}

export type PaperSlipState =
  /** Unpaid — the card jumps to the till to take the payment. */
  | { kind: "pay"; label: string }
  /** Settled — shown for the record, visibly not actionable. */
  | { kind: "paid"; label: string }
  /** Voided / refunded / cancelled — never a pay jump. */
  | { kind: "closed"; label: string };

/** What a paper slip card says and whether it may jump to the till.
 *  ONLY an open or held order is a pay jump — the till's resume
 *  handoff accepts exactly those two statuses. A paid order reads
 *  PAID; anything else is closed and never navigates. Pending staff
 *  self orders never reach this list at all: they are born without
 *  kitchen tickets and only grow them once confirmed — by which
 *  point the order is already paid. */
export function paperSlipState(
  t: Pick<PaperSlipTicket, "status" | "order_status">,
): PaperSlipState {
  if (t.status === "cancelled") {
    return { kind: "closed", label: "VOID — slip cancelled" };
  }
  switch (t.order_status) {
    case "open":
    case "held":
      return {
        kind: "pay",
        label:
          t.status === "served"
            ? "Served ✓ — waiting for payment"
            : "On paper slip — cooking",
      };
    case "paid":
      return { kind: "paid", label: "PAID" };
    case "voided":
      return { kind: "closed", label: "VOID" };
    case "refunded":
      return { kind: "closed", label: "REFUNDED" };
    default:
      return { kind: "closed", label: t.order_status.toUpperCase() };
  }
}
