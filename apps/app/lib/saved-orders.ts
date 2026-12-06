// Saved Orders (Desi till) — the pure list logic behind the till's
// "Saved Orders" view: which rung orders count as SAVED (unpaid and
// parked for later), in what order they are listed, and the labels
// each row shows. No new order state lives here — a saved order is a
// perfectly ordinary order row: status 'open' (rung, unpaid) or
// 'held' (parked via Hold), created by the same POST the till has
// always used, edited through the same PUT, printed through the same
// receipt path and deleted through the same void route. This module
// only decides how the till's already-loaded order summaries are
// filtered, sorted and labelled for the Saved Orders list.
import type { OrderRow } from "./client.ts";

/** A rung order is "saved" while it is unpaid and still actionable:
 *  'open' (saved / still being served) or 'held' (parked with Hold).
 *  PENDING STAFF SELF ORDERS are NOT saved orders for this list —
 *  they wait in the Staff Self Orders queue for a cashier decision,
 *  and the server refuses to resume/pay/void them through the
 *  ordinary paths (lib/staff-self-orders). Paid, voided, refunded
 *  and rejected orders are record, not saved bills. */
export function isSavedOrder(order: OrderRow): boolean {
  return (
    (order.status === "open" || order.status === "held") &&
    order.self_status !== "pending"
  );
}

/** Human label for the order-type fallback when a row has no table. */
const TYPE_PLACE_LABELS: Record<string, string> = {
  dine_in: "Dine-in",
  takeaway: "Takeaway",
  delivery: "Delivery",
  service: "Counter service",
  drive_thru: "Drive-thru",
};

export interface SavedOrderView {
  order: OrderRow;
  /** Where the bill belongs: the table's name when it has one,
   *  otherwise the order type's label. */
  placeLabel: string;
  /** The attached customer's name, or "No customer". */
  customerLabel: string;
  /** Total item quantity on the bill (sum of line quantities);
   *  0 when the summary carries no count. */
  itemsCount: number;
  /** "Saved" for an open order, "Held" for a parked one. */
  statusLabel: "Saved" | "Held";
  /** True when this row IS the order currently loaded on the
   *  panel. The row stays in the list (the owner looked for his
   *  just-printed bill here and concluded it had never saved when
   *  it was missing) and is tagged "On this panel"; its actions
   *  are the panel-safe ones (see the dialog in DesiTill). */
  onPanel: boolean;
}

export interface SavedOrdersOptions {
  /** The order currently loaded in the panel, if any. It is NOT
   *  excluded — it is flagged `onPanel` instead, so the list (and
   *  its count) tells the whole truth about the branch's unpaid
   *  saved bills, the one on screen included. */
  panelOrderId?: string | null;
  /** table_id → display name, from the till's loaded tables. */
  tableNameById?: Map<string, string>;
}

/** The Saved Orders list: saved (unpaid, actionable) orders only,
 *  NEWEST FIRST — created_at descending, order number descending as
 *  the tie-break so the order is total and stable. */
export function buildSavedOrders(
  orders: OrderRow[],
  options: SavedOrdersOptions = {},
): SavedOrderView[] {
  const tableNameById = options.tableNameById ?? new Map<string, string>();
  return orders
    .filter(isSavedOrder)
    .slice()
    .sort((a, b) => {
      const byTime = Date.parse(b.created_at) - Date.parse(a.created_at);
      if (byTime !== 0) return byTime;
      return b.order_number - a.order_number;
    })
    .map((order) => ({
      order,
      placeLabel:
        (order.table_id ? tableNameById.get(order.table_id) : undefined) ??
        (order.table_id ? "Table" : (TYPE_PLACE_LABELS[order.type] ?? "Takeaway")),
      customerLabel: order.customer_name?.trim() || "No customer",
      itemsCount:
        typeof order.items_count === "number" && order.items_count > 0
          ? Math.floor(order.items_count)
          : 0,
      statusLabel: order.status === "held" ? "Held" : "Saved",
      onPanel: options.panelOrderId != null && order.id === options.panelOrderId,
    }));
}

/** The Desi panel's saved-state chip: the words that tell the
 *  cashier the bill on screen is safely parked on the record —
 *  shown whenever the panel holds a saved (unpaid) order, whatever
 *  put it there (Save Order, a draft Print bill's auto-save, a
 *  resume, an arming PUT). null for a fresh unsaved draft (no chip
 *  — the absence IS the signal) and for any settled status, so the
 *  chip never appears on the paid receipt view. */
export function savedStateChipLabel(
  order: Pick<OrderRow, "status" | "order_number"> | null,
): string | null {
  if (!order) return null;
  if (order.status === "open") {
    return `Saved · Order #${order.order_number} — Not paid`;
  }
  if (order.status === "held") {
    return `Held · Order #${order.order_number}`;
  }
  return null;
}
