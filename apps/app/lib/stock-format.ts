/**
 * Human-unit stock display (owner order, Oct 22, 2026) — the ONE
 * formatter every CURRENT-STOCK display speaks through. The owner
 * read Mutton's stock as "152000 g" on the Ingredients list and
 * could not tell at a glance how much that is; his rule: "jo item
 * kg wala h, us k sath stock m kg m b stock ay k kitny kg
 * available h" — a weighed ingredient's stock reads in kg first.
 *
 * The shape every surface renders:
 *   - weight (base unit g), |qty| ≥ 1000: primary in kg — "152 kg",
 *     "75.62 kg", "2.98 kg" (at most 2 decimals, trailing zeros
 *     trimmed) — with the EXACT grams as the secondary: "152,000 g".
 *   - volume (base unit ml): the same with L / ml.
 *   - under 1000 base units, and zero: base units only — "850 g",
 *     "500 ml", "0 g" — no secondary.
 *   - pcs: passthrough — "12 pcs".
 *
 * Exactness is sacred: the secondary always carries the exact
 * stored figure (grouped thousands, the ledger's 3-decimal
 * precision, no rounding beyond it); the kg/L primary is display
 * rounding only and never feeds a calculation. This module is
 * display-only — storage, the movement ledger's signed deltas and
 * recipe-line quantities do NOT pass through here.
 */

export type StockBaseUnit = "g" | "ml" | "pcs";

export interface StockQtyDisplay {
  /** The glanceable figure — "152 kg", "850 g", "12 pcs". */
  primary: string;
  /** The exact base-unit figure when the primary was converted —
   *  "152,000 g" — otherwise null. */
  secondary: string | null;
}

const HUMAN_OF: Record<string, { human: string; base: string }> = {
  g: { human: "kg", base: "g" },
  ml: { human: "L", base: "ml" },
};

/** A number grouped in thousands with its decimals kept (at the
 *  ledger's 3-decimal precision, trailing zeros trimmed): 152000 →
 *  "152,000", 2977.51 → "2,977.51", 850 → "850". Sign preserved. */
function exactNumber(n: number): string {
  const rounded = Math.round(n * 1000) / 1000;
  const neg = rounded < 0;
  const abs = Math.abs(rounded);
  const int = Math.floor(abs);
  const frac = abs - int;
  const grouped = String(int).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  let out = (neg ? "-" : "") + grouped;
  if (frac > 0) {
    // frac came from a 3-decimal rounding, so 3 places always
    // suffice; trim trailing zeros ("2.980" never happens — the
    // value is exact to the stored figure).
    const digits = String(Math.round(frac * 1000)).padStart(3, "0").replace(/0+$/, "");
    if (digits) out += `.${digits}`;
  }
  return out;
}

/** The kg/L primary: at most 2 decimals, trailing zeros trimmed —
 *  152 → "152", 75.62 → "75.62", 2.97751 → "2.98". */
function humanNumber(qtyBase: number): string {
  const v = Math.round((qtyBase / 1000) * 100) / 100;
  const neg = v < 0;
  const abs = Math.abs(v);
  const int = Math.floor(abs);
  const grouped = String(int).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const frac = Math.round((abs - int) * 100);
  return (neg ? "-" : "") + grouped + (frac > 0 ? `.${String(frac).padStart(2, "0").replace(/0+$/, "")}` : "");
}

/** A base-unit stock quantity → its human display pair. `baseUnit`
 *  is the unit stock is KEPT in ("g" | "ml" | "pcs"); any other
 *  word passes through untouched, spoken in itself. */
export function formatStockQty(qtyBase: number, baseUnit: string): StockQtyDisplay {
  const pair = HUMAN_OF[baseUnit];
  if (!pair) {
    return { primary: `${exactNumber(qtyBase)} ${baseUnit}`, secondary: null };
  }
  if (Math.abs(qtyBase) >= 1000) {
    return {
      primary: `${humanNumber(qtyBase)} ${pair.human}`,
      secondary: `${exactNumber(qtyBase)} ${pair.base}`,
    };
  }
  return { primary: `${exactNumber(qtyBase)} ${pair.base}`, secondary: null };
}

/** The pair as one line of text — "152 kg (152,000 g)", "850 g" —
 *  for hints, cards and confirmation messages where a component
 *  can't render the two-tone pair. */
export function formatStockQtyText(qtyBase: number, baseUnit: string): string {
  const d = formatStockQty(qtyBase, baseUnit);
  return d.secondary ? `${d.primary} (${d.secondary})` : d.primary;
}
