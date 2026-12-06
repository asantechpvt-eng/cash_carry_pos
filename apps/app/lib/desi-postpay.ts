// Desi till — the post-payment experience (owner report, Oct 21
// 2026): paying a bill used to end with the panel silently blank —
// the only receipt was a full-screen page the till swapped to, and
// the Desi till carried no trace of what had just been paid. These
// pure helpers shape the two things the panel now shows instead:
//
//   1. the PAID CONFIRMATION — built from the order's stored receipt
//      payload (GET /api/till/orders/[id]/receipt), so the figures
//      on the card are the figures on the slip, by construction;
//   2. the RECENT ORDERS strip under the panel — shaped from the
//      till's already-loaded order window (lib/till loadOrders: the
//      30 most recent orders merged with the full open/held sets),
//      filtered to the current trading day.
//
// No state lives here and nothing fetches: TillApp owns the data,
// DesiTill renders what these functions return.
import type { OrderRow, ReceiptData } from "./client.ts";
import { orderTypeLabel } from "./order-types.ts";

// ---------------------------------------------------------------------------
// The paid confirmation card
// ---------------------------------------------------------------------------

export interface PaidTender {
  /** The payment method's name as stored on the payment row
   *  ("Cash", "Card", "Owner Khata", …). */
  name: string;
  /** What this tender APPLIED to the bill (tendered minus change
   *  lives on the receipt payload, never recomputed here). */
  amountPaisa: number;
}

export interface PaidSummary {
  orderNumber: number;
  /** Offline-queued sales only: the words the card shows in place
   *  of an order number (the server assigns the real number at
   *  sync). Absent on every server-paid order — renders exactly as
   *  before. */
  orderLabel?: string | null;
  /** The paid order's grand total — the amount the card headlines. */
  totalPaisa: number;
  /** One entry per payment row: a split bill lists each tender. */
  tenders: PaidTender[];
  /** Change due back to the customer (cash overtender); 0 = the
   *  card shows no change row at all. */
  changePaisa: number;
  /** The attached customer's name, when the order carries one. */
  customerName: string | null;
  /** The table's name for a dine-in order, else null. */
  tableName: string | null;
}

/** Shape the confirmation card from the order's stored receipt
 *  payload — the same payload the printed slip renders, so the card
 *  and the slip can never disagree. */
export function paidSummaryFromReceipt(receipt: ReceiptData): PaidSummary {
  return {
    orderNumber: receipt.order_number,
    orderLabel: receipt.order_label ?? null,
    totalPaisa: receipt.grand_total_paisa,
    tenders: (receipt.payments ?? []).map((p) => ({
      name: p.method,
      amountPaisa: p.amount_paisa,
    })),
    changePaisa: receipt.change_paisa ?? 0,
    customerName: receipt.customer?.name ?? null,
    tableName: receipt.table_name ?? null,
  };
}

// ---------------------------------------------------------------------------
// The Recent Orders strip
// ---------------------------------------------------------------------------

export type RecentStatusKind =
  | "paid"
  | "pending"
  | "held"
  | "voided"
  | "refunded"
  | "rejected"
  | "other";

export interface RecentRow {
  id: string;
  orderNumber: number;
  statusKind: RecentStatusKind;
  /** The chip's words: PAID / Pending / Held / VOIDED / REFUNDED /
   *  REJECTED — colour is never the only signal. */
  statusLabel: string;
  totalPaisa: number;
  /** When it happened: the payment moment for a paid order, the
   *  creation moment otherwise ("7:42 PM"). */
  timeLabel: string;
  /** The tender(s) that paid the bill ("Cash", "Cash + Card"),
   *  from the list summary's additive tender_label; null for an
   *  unpaid order or a payload from before the field existed. */
  tenderLabel: string | null;
  /** Where/who: "GH4 · Ahmed", "Takeaway · Ahmed", "Takeaway". */
  hint: string;
  /** Waiter attribution (owner order, Oct 24 2026): the order's
   *  waiter_name from the list payload — the strip renders
   *  "Waiter: <name>" so the cashier sees at a glance whose
   *  order it is. Null = no waiter line, never a blank one. */
  waiterName: string | null;
}

const STATUS_SHAPE: Record<string, { kind: RecentStatusKind; label: string }> = {
  paid: { kind: "paid", label: "PAID" },
  // Desi language (Train 14): a saved, unpaid bill is PENDING.
  open: { kind: "pending", label: "Pending" },
  held: { kind: "held", label: "Held" },
  voided: { kind: "voided", label: "VOIDED" },
  refunded: { kind: "refunded", label: "REFUNDED" },
  rejected: { kind: "rejected", label: "REJECTED" },
};

function timeLabelOf(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** The strip's rows: today's orders only (the order's trading_day
 *  IS the calendar day since the midnight rule), newest first,
 *  capped at `limit`. The input window is already newest-first;
 *  the sort is repeated here so the helper is honest standalone.
 *  NOTE the payload shape: the list API serializes the date column
 *  as an ISO timestamp ("2026-10-21T00:00:00.000Z"), so the day is
 *  compared on its first 10 chars, never by strict equality. */
export function shapeRecentRows(
  orders: OrderRow[],
  today: string,
  tableNameById: Map<string, string>,
  limit = 8,
): RecentRow[] {
  return orders
    .filter((o) => o.trading_day.slice(0, 10) === today)
    .slice()
    .sort((a, b) =>
      a.created_at !== b.created_at
        ? a.created_at < b.created_at
          ? 1
          : -1
        : b.order_number - a.order_number,
    )
    .slice(0, limit)
    .map((o) => {
      const shape = STATUS_SHAPE[o.status] ?? {
        kind: "other" as RecentStatusKind,
        label: o.status.toUpperCase(),
      };
      const tableName = o.table_id ? (tableNameById.get(o.table_id) ?? null) : null;
      const place = tableName ?? orderTypeLabel(o.type);
      const customer = (o.customer_name ?? "").trim();
      return {
        id: o.id,
        orderNumber: o.order_number,
        statusKind: shape.kind,
        statusLabel: shape.label,
        totalPaisa: o.grand_total_paisa,
        timeLabel: timeLabelOf(o.status === "paid" && o.paid_at ? o.paid_at : o.created_at),
        tenderLabel: o.status === "paid" ? (o.tender_label ?? null) : null,
        hint: customer ? `${place} · ${customer}` : place,
        waiterName: o.waiter_name ?? null,
      };
    });
}
