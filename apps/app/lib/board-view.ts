// Pure view rules for the Live Orders board (app/orders/OrdersApp.tsx).
//
// Owner cleanup (Oct 19, 2026): the board exists to show work that is
// still outstanding, so a PAID order's card tells its payment story
// only — the kitchen acknowledgement tag ("In kitchen — awaiting ack"
// and its kin) never renders on a paid card — and a paid order with no
// kitchen work outstanding leaves the board entirely. It stays fully
// findable in Order History, which reads the orders table directly
// and never consults these rules.
//
// "No kitchen work outstanding" uses the product's EXISTING rollup
// notion (lib/kot.ts rollupKitchenState). For a PAID order, three
// rollup states mean nobody in the kitchen owes anything any more:
//   - "served"    — every live (non-cancelled) ticket was served;
//   - "not_sent"  — no kitchen ticket was ever fired for the order,
//                   so no kitchen work exists (extension, Oct 20,
//                   2026: the owner was told these orders leave too);
//   - "cancelled" — every ticket was cancelled (void / cart rewrite),
//                   so no kitchen work remains (same extension).
// States that are deliberately NOT clear for a paid order:
//   - "ready"     — food cooked, handover still outstanding;
//   - "in_kitchen"— the kitchen still holds the order.
// Unpaid orders are NEVER filtered by these rules, whatever their
// kitchen state: an open or held order always has work outstanding
// (at minimum, its payment).

/** The slice of a board row these rules read. BoardOrderRow (client)
 *  and BoardOrder (server) both satisfy it structurally. */
export interface BoardViewOrder {
  status: string;
  kitchen: { state: string };
}

/** Kitchen tags belong to orders the kitchen can still act on. A paid
 *  order is settled business — its card shows no kitchen badge. */
export function showKitchenBadge(order: BoardViewOrder): boolean {
  return order.status !== "paid";
}

/** Paid AND no kitchen work outstanding: the kitchen owes nothing on
 *  this order — every ticket was served, no ticket was ever sent, or
 *  every ticket was cancelled — so nothing remains for anyone to do
 *  and the order's work on the Live board is done. */
export function isPaidNoKitchenWorkOutstanding(order: BoardViewOrder): boolean {
  return (
    order.status === "paid" &&
    (order.kitchen.state === "served" ||
      order.kitchen.state === "not_sent" ||
      order.kitchen.state === "cancelled")
  );
}

/** The orders the Live board renders: everything except the paid
 *  orders with no kitchen work outstanding. Open and held orders are
 *  never filtered, whatever their kitchen state. */
export function liveBoardOrders<T extends BoardViewOrder>(orders: readonly T[]): T[] {
  return orders.filter((o) => !isPaidNoKitchenWorkOutstanding(o));
}
