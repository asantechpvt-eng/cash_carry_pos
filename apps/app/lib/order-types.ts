// Order types (schema 024): the five ways an order is taken.
// dine_in / takeaway / delivery are the original three; service and
// drive_thru are counter types with takeaway semantics — no table, no
// customer/address requirement, no delivery fee — and, like dine_in
// and takeaway, they may be rung offline. Delivery stays online-only
// (its address + rider flow lives on the server).

export const ORDER_TYPES = [
  "dine_in",
  "takeaway",
  "delivery",
  "service",
  "drive_thru",
] as const;

export type OrderType = (typeof ORDER_TYPES)[number];

/** Types the offline outbox may carry (everything except delivery). */
export const OFFLINE_ORDER_TYPES = [
  "dine_in",
  "takeaway",
  "service",
  "drive_thru",
] as const;

export type OfflineOrderType = (typeof OFFLINE_ORDER_TYPES)[number];

export function isOfflineOrderType(t: string): t is OfflineOrderType {
  return (OFFLINE_ORDER_TYPES as readonly string[]).includes(t);
}

const LABELS: Record<string, string> = {
  dine_in: "Dine-in",
  takeaway: "Takeaway",
  delivery: "🛵 Delivery",
  service: "🛎 Service",
  drive_thru: "🚗 Drive-Thru",
};

/** The one label every surface uses for an order type (till, orders
 *  board, KDS, receipt header, KOT/pre-bill slips). Unknown values fall
 *  back to Takeaway, exactly as the pre-024 ternaries did. */
export function orderTypeLabel(type: string): string {
  return LABELS[type] ?? "Takeaway";
}
