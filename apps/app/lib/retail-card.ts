// Retail imageless card helpers (Retail POS, Oct 2026) — the pure
// logic behind components/retail-product-card: the fixed
// category → accent colour map and the hero-price candidate pick.
// Retail products carry no photos (owner decision), so the card's
// left accent strip is colour-coded by category for fast visual
// scanning. Stock thresholds themselves stay in lib/retail-sale.ts
// (stockBadge) — this file only maps them to the card's labels, so
// the counter dialog and the card can never disagree.

import { stockBadge } from "./retail-sale.ts";
import type { NegativeStockMode } from "./retail-counter-settings.ts";

/** Fixed accent colours for the categories a retail shop actually
 *  uses. Keys are lower-cased; lookup is case-insensitive. */
const CATEGORY_COLORS: Record<string, string> = {
  grocery: "#16a34a",
  groceries: "#16a34a",
  "fruits & vegetables": "#65a30d",
  "meat & poultry": "#dc2626",
  beverages: "#0284c7",
  drinks: "#0284c7",
  "dairy & bakery": "#d97706",
  dairy: "#d97706",
  bakery: "#d97706",
  household: "#7c3aed",
  "household items": "#7c3aed",
  cleaning: "#0d9488",
  "personal care": "#db2777",
  "health & beauty": "#db2777",
  snacks: "#ea580c",
  confectionery: "#ea580c",
  frozen: "#0891b2",
  "baby care": "#e11d48",
  stationery: "#4f46e5",
  electronics: "#475569",
};

/** Fallback palette for categories outside the fixed map — picked
 *  deterministically by hashing the category name, so a given
 *  category always lands on the same colour on every screen. */
const FALLBACK_PALETTE = [
  "#16a34a",
  "#0284c7",
  "#d97706",
  "#7c3aed",
  "#db2777",
  "#ea580c",
  "#0891b2",
  "#4f46e5",
  "#0d9488",
  "#65a30d",
] as const;

/** Neutral strip for a product with no category. */
export const RETAIL_CATEGORY_DEFAULT_COLOR = "#94a3b8";

export function retailCategoryColor(category: string | null | undefined): string {
  const key = (category ?? "").trim().toLowerCase();
  if (!key) return RETAIL_CATEGORY_DEFAULT_COLOR;
  const fixed = CATEGORY_COLORS[key];
  if (fixed) return fixed;
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = (hash * 31 + key.charCodeAt(i)) | 0;
  }
  return FALLBACK_PALETTE[Math.abs(hash) % FALLBACK_PALETTE.length];
}

export type RetailStockState = "in" | "low" | "out";

/** Card stock state — thresholds are stockBadge's (<= 0 out,
 *  <= 5 low), only the labels differ ("Available" reads "In Stock"
 *  on the card). */
export function retailStockState(qty: number): RetailStockState {
  const badge = stockBadge(qty);
  if (badge === "Out of Stock") return "out";
  if (badge === "Low") return "low";
  return "in";
}

/** The bare quantity text for a stock count ("50", "2.5") —
 *  integers stay whole, weighted quantities keep their decimals
 *  without trailing float noise. Shared by the card's "In Stock ·
 *  N" label and the list row's quieter "N left". */
export function retailStockCountText(qty: number): string {
  return Number.isInteger(qty)
    ? String(qty)
    : String(Math.round(qty * 1000) / 1000);
}

/** "In Stock · 50" / "Low · 3" / "Out of Stock" — quantities keep
 *  their decimals for weighted goods (2.5 kg) without trailing
 *  float noise. */
export function retailStockLabel(qty: number): string {
  const state = retailStockState(qty);
  if (state === "out") return "Out of Stock";
  const qtyText = retailStockCountText(qty);
  return state === "low" ? `Low · ${qtyText}` : `In Stock · ${qtyText}`;
}

/**
 * (Dec 8 2026, sell without stock) Whether the counter's Cards tile
 * for this product is dead: an out-of-stock tile stays dead only
 * while the tenant blocks oversells. In warn/allow the tile stays
 * tappable — selling short is the point — and the tile keeps its red
 * "Out of Stock" pill, so the cashier still sees the shortage.
 */
export function retailTileDisabled(qty: number, mode: NegativeStockMode): boolean {
  return retailStockState(qty) === "out" && mode === "block";
}

export interface RetailPriceCandidate {
  /** Selling-unit label for the suffix — the base unit's name, or a
   *  pack unit's name when the pack is the cheapest way in. */
  label: string;
  pricePaisa: number;
  /** (owner Dec 6) The pre-discount price when pricePaisa is net
   *  of a Default Discount — the card shows the saving
   *  (grossPaisa − pricePaisa). Absent = no discount in play. */
  grossPaisa?: number;
}

/** The hero price: the cheapest way in across the base unit and the
 *  pack units (the same minimum the old ItemCardText "from" price
 *  showed), with the winning candidate's label for the suffix.
 *  Ties keep the earlier candidate, so the base unit wins a tie. */
export function cheapestPriceCandidate(
  candidates: readonly RetailPriceCandidate[],
): RetailPriceCandidate | null {
  if (candidates.length === 0) return null;
  let best = candidates[0];
  for (const c of candidates.slice(1)) {
    if (c.pricePaisa < best.pricePaisa) best = c;
  }
  return best;
}

/** Display form for a selling-unit label: trimmed, first letter
 *  capitalised ("piece" → "Piece"); pack names already read as
 *  display text and pass through unchanged. */
export function retailUnitLabel(label: string): string {
  const t = label.trim();
  if (!t) return t;
  return t.charAt(0).toUpperCase() + t.slice(1);
}
