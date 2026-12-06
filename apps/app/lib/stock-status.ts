// Stock status classification for the Inventory stock table — three
// states, in the owner's words:
//
//   out — nothing left (qty <= 0). Deductions may drive stock negative;
//         that is still "out".
//   low — something left, but at or under the reorder level. This is
//         the same boundary as lib/inventory.ts's `low_stock`
//         (qty <= reorder) MINUS the out state, so the two never
//         double-count: out wins.
//   ok  — comfortably above the reorder level.
//
// Pure and shared: the stock table chips, the summary strip counts and
// the CSV export all classify through here so they can never disagree.
export type StockStatus = "out" | "low" | "ok";

export function stockStatusOf(stockQty: number, reorderLevel: number): StockStatus {
  if (stockQty <= 0) return "out";
  if (stockQty <= reorderLevel) return "low";
  return "ok";
}

export const STOCK_STATUS_LABELS: Record<StockStatus, string> = {
  out: "Out of stock",
  low: "Low",
  ok: "OK",
};
