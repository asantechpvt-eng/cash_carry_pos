// Purchase suggestions (167, Phase 1 stock truth) — pure rules.
// Completes S17: the rule-based reorder math already exists
// (lib/retail-stock-health.ts buildReorderSuggestions — average
// daily sales × lead days − stock on hand). This module turns those
// suggestions into a BUY LIST the owner can act on in a minute:
//   * a product is suggested when the velocity math says to buy,
//     OR when stock has fallen to/below its own reorder point
//     (the per-product low-stock alert) even with no recent sales;
//   * suggestions group by last supplier, so one tap raises one PO
//     per supplier with the last paid cost carried over as the
//     starting price (the owner can still change it on the PO).
// The switch is tenant-customizable: when retail_reorder_enabled is
// off, the list is empty. Client-safe (no server imports).
import {
  buildReorderSuggestions,
  type ProductSalesFact,
  type ReorderSuggestion,
} from "./retail-stock-health.ts";

export interface SuggestionFact extends ProductSalesFact {
  /** Per-product reorder point (low_stock_alert); null = the tenant
   *  default does not apply here — only the velocity math suggests. */
  lowStockAlert: number | null;
  /** Shelf life in days (null = none) — a raised PO defaults its
   *  expiry to today + this, so baked goods get a real date. */
  shelfLifeDays: number | null;
  lastSupplierId: string | null;
  lastSupplierName: string | null;
  /** Last paid cost per base unit (paisa), for the PO draft price. */
  lastCostPaisa: number | null;
}

export interface PurchaseSuggestion extends ReorderSuggestion {
  lowStockAlert: number | null;
  shelfLifeDays: number | null;
  lastSupplierId: string | null;
  lastSupplierName: string | null;
  lastCostPaisa: number | null;
  /** Why this product is on the list, in plain words. */
  reason: string;
  /** Estimated cost of the suggested buy (qty × last cost). */
  estimatedCostPaisa: number;
}

export interface SupplierSuggestionGroup {
  supplierId: string | null;
  supplierName: string;
  suggestions: PurchaseSuggestion[];
  estimatedCostPaisa: number;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/**
 * The suggested buy list. Velocity suggestions come first (fewest
 * days of stock left first — the most urgent), then reorder-point
 * suggestions with no recent sales. `reorderEnabled` off → [].
 */
export function buildPurchaseSuggestions(
  facts: readonly SuggestionFact[],
  leadDays: number,
  reorderEnabled: boolean,
  windowDays = 30,
): PurchaseSuggestion[] {
  if (!reorderEnabled) return [];
  const velocity = buildReorderSuggestions(facts, leadDays, windowDays);
  const byId = new Map(velocity.map((v) => [v.product_id, v]));
  const out: PurchaseSuggestion[] = [];
  for (const v of velocity) {
    const f = facts.find((x) => x.product_id === v.product_id);
    if (!f) continue;
    out.push({
      ...v,
      lowStockAlert: f.lowStockAlert,
      shelfLifeDays: f.shelfLifeDays,
      lastSupplierId: f.lastSupplierId,
      lastSupplierName: f.lastSupplierName,
      lastCostPaisa: f.lastCostPaisa,
      reason:
        v.days_of_stock_left !== null && v.days_of_stock_left <= leadDays
          ? `Only ${v.days_of_stock_left} days of stock left at recent sales`
          : "Selling faster than stock on hand",
      estimatedCostPaisa: (f.lastCostPaisa ?? 0) * v.suggested_reorder_qty,
    });
  }
  // Reorder-point suggestions: stock at/below the product's own
  // alert level, with no velocity suggestion (no recent sales to
  // learn from). Buy back up to the alert level — never less than 1.
  for (const f of facts) {
    if (byId.has(f.product_id)) continue;
    if (f.lowStockAlert === null || f.lowStockAlert <= 0) continue;
    if (f.stock_qty > f.lowStockAlert) continue;
    const qty = Math.max(1, Math.ceil(f.lowStockAlert - f.stock_qty));
    out.push({
      ...f,
      avg_daily_sales: 0,
      days_of_stock_left: null,
      suggested_reorder_qty: qty,
      lowStockAlert: f.lowStockAlert,
      lastSupplierId: f.lastSupplierId,
      lastSupplierName: f.lastSupplierName,
      lastCostPaisa: f.lastCostPaisa,
      reason: `Stock (${round3(f.stock_qty)}) is at or below its reorder point (${f.lowStockAlert})`,
      estimatedCostPaisa: (f.lastCostPaisa ?? 0) * qty,
    });
  }
  return out;
}

/** Group a buy list by last supplier for one-tap PO creation.
 *  Products with no known supplier group under "No supplier yet" —
 *  the PO still raises, with the supplier name typed on the form. */
export function groupSuggestionsBySupplier(
  suggestions: readonly PurchaseSuggestion[],
): SupplierSuggestionGroup[] {
  const groups = new Map<string, SupplierSuggestionGroup>();
  for (const s of suggestions) {
    const key = s.lastSupplierId ?? `name:${s.lastSupplierName ?? ""}`;
    const g =
      groups.get(key) ??
      ({
        supplierId: s.lastSupplierId,
        supplierName: s.lastSupplierName ?? "No supplier yet",
        suggestions: [],
        estimatedCostPaisa: 0,
      } as SupplierSuggestionGroup);
    g.suggestions.push(s);
    g.estimatedCostPaisa += s.estimatedCostPaisa;
    groups.set(key, g);
  }
  return [...groups.values()].sort(
    (a, b) => b.estimatedCostPaisa - a.estimatedCostPaisa,
  );
}

/** The PO create payload for one supplier group (lib/retail-
 *  purchase-orders.ts parsePoBody accepts this shape). */
export function poPayloadFromGroup(group: SupplierSuggestionGroup): {
  supplierId: string | null;
  supplierName: string;
  items: {
    productId: string;
    qty: number;
    costPaisa: number;
  }[];
} {
  return {
    supplierId: group.supplierId,
    supplierName: group.supplierName,
    items: group.suggestions.map((s) => ({
      productId: s.product_id,
      qty: s.suggested_reorder_qty,
      costPaisa: s.lastCostPaisa ?? 0,
    })),
  };
}
