/**
 * Human unit entry (Train 39, gaps G3+G4 of the inventory premium
 * audit) — the pure half of the unit switchers on the demand and
 * receive forms. Dependency-free (imports only the pure
 * lib/inventory-custom helpers) so the plain node test runner pins
 * every conversion.
 *
 * The owner's UNIT-CHOICE RULE (Oct 21, 2026): wherever a quantity
 * or a rate is typed, the unit is the USER's choice — grams or kg
 * (ml or L) — and the value is completely free: 800 g and 0.8 kg
 * are the same entry, and nothing ever forces a whole 1 kg. The
 * forms used to demand base-unit arithmetic ("Quantity (g)",
 * placeholder "e.g. 20000"; "Cost (Rs per g)" against a supplier
 * bill written in kg and Rs/kg); this module is the ONE conversion
 * seam those forms now share with the purchase-order form, so the
 * math can never fork.
 *
 * Storage never changes: quantities cross the API in BASE units
 * (g / ml / pcs) and rates as milli-paisa per base unit, exactly as
 * before. These helpers only translate at the form's edge, through
 * the existing inventory-custom conversions (purchaseQtyToBase,
 * rateToBaseMilliPaisa, baseMilliPaisaToRateRupees) — no second
 * formula lives here.
 */

import {
  baseMilliPaisaToRateRupees,
  purchaseQtyToBase,
  rateToBaseMilliPaisa,
} from "./inventory-custom.ts";

/** The ingredient facts a unit switcher needs: its display unit
 *  ("kg", "g", "l", "ml", "pcs") and, when set, the pack it is
 *  bought in (054: label + how many BASE units one pack holds). */
export interface UnitEntryIngredient {
  unit: string;
  purchase_unit_label?: string | null;
  purchase_unit_qty?: number | null;
}

/** Base units per ONE of the ingredient's own display unit:
 *  kg → 1000 g, l → 1000 ml, everything else → 1. (The same
 *  factorOf the screens have always used, named once here.) */
export function entryFactorOf(unit: string): number {
  return unit === "kg" || unit === "l" ? 1000 : 1;
}

/** The base unit an ingredient's stock is kept in. */
export function baseUnitOfEntry(unit: string): "g" | "ml" | "pcs" {
  if (unit === "kg" || unit === "g") return "g";
  if (unit === "l" || unit === "ml") return "ml";
  return "pcs";
}

/* ------------------------------ quantities ------------------------------ */

/** How a typed quantity is measured: in base units, in the
 *  ingredient's entry unit (kg / L / pcs), or in purchase packs. */
export type QtyMode = "base" | "entry" | "pack";

export interface QtyModeOption {
  mode: QtyMode;
  /** The unit word shown on the switcher: "g", "kg", "Pack", … */
  label: string;
}

/** The modes an ingredient actually offers. Entry appears only
 *  when it differs from base (a gram ingredient is already in its
 *  entry unit); pack appears only when the ingredient HAS a
 *  purchase unit with a real factor. Order is entry-first: the
 *  human unit is the one staff reach for. */
export function qtyModesFor(ing: UnitEntryIngredient): QtyModeOption[] {
  const modes: QtyModeOption[] = [];
  if (entryFactorOf(ing.unit) !== 1) {
    modes.push({ mode: "entry", label: ing.unit });
    modes.push({ mode: "base", label: baseUnitOfEntry(ing.unit) });
  } else {
    modes.push({ mode: "base", label: baseUnitOfEntry(ing.unit) });
  }
  if (ing.purchase_unit_label && ing.purchase_unit_qty && ing.purchase_unit_qty > 0) {
    modes.push({ mode: "pack", label: ing.purchase_unit_label });
  }
  return modes;
}

/** The mode a fresh field starts in: the entry unit for weighed /
 *  measured goods (the design's rule), base for the rest — which
 *  for pcs / g / ml IS the only mode. */
export function defaultQtyMode(ing: UnitEntryIngredient): QtyMode {
  return entryFactorOf(ing.unit) !== 1 ? "entry" : "base";
}

/* --------------------- stored-unit families --------------------- */

/** The HUMAN entry unit of a stored unit's family: anything weighed
 *  is entered in kg, anything measured in L — even when the stored
 *  display unit is itself the base unit ("g"), as most imported
 *  ingredients are stored. The owner's kg-default rule (Oct 22,
 *  2026) is about the FAMILY, not the stored label: the purchaser
 *  thinks in kg for every weighed ingredient, whatever its row
 *  says, and a rate is spoken per kg, never as "Rs 0.64 per g". */
export function humanEntryUnit(unit: string): "kg" | "l" | "pcs" {
  if (unit === "kg" || unit === "g") return "kg";
  if (unit === "l" || unit === "ml") return "l";
  return "pcs";
}

/** The switcher view of an ingredient whose stored unit may itself
 *  be a base unit: the switcher is fed the family's human unit, so
 *  qtyModesFor / rateModesFor ALWAYS offer [kg | g] / [L | ml] for
 *  weighed / measured goods (defaulting to the human side) and
 *  every conversion in this module stays exact, because entry and
 *  base are derived from the view's unit alone. Pass base_unit when
 *  the caller has it (it decides the family), else the display
 *  unit — both spellings of a family map to the same human unit. */
export function switcherIngredient(ing: {
  unit: string;
  base_unit?: string | null;
  purchase_unit_label?: string | null;
  purchase_unit_qty?: number | null;
}): UnitEntryIngredient {
  return {
    unit: humanEntryUnit(ing.base_unit ?? ing.unit),
    purchase_unit_label: ing.purchase_unit_label ?? null,
    purchase_unit_qty: ing.purchase_unit_qty ?? null,
  };
}

/** The mode a field prefilled from a STORED base quantity opens in:
 *  the human side when the amount reaches one whole human unit
 *  (1800 g opens as 1.8 kg), the base side below it (250 g stays
 *  250 g) — the cleaner reading either way. A pack is never a
 *  prefill side. */
export function prefillQtyMode(qtyBase: number, ing: UnitEntryIngredient): QtyMode {
  const f = entryFactorOf(ing.unit);
  if (f > 1 && qtyBase >= f) return "entry";
  return qtyModesFor(ing).some((m) => m.mode === "base") ? "base" : defaultQtyMode(ing);
}

/** A typed quantity → BASE units, through the shared helpers.
 *  800 (base, kg ingredient) and 0.8 (entry) both land on exactly
 *  800; pack goes through purchaseQtyToBase like the PO form. */
export function enteredQtyToBase(
  qty: number,
  mode: QtyMode,
  ing: UnitEntryIngredient,
): number {
  if (mode === "pack") {
    return purchaseQtyToBase(qty, ing.purchase_unit_qty ?? 0);
  }
  if (mode === "entry") {
    return Math.round(qty * entryFactorOf(ing.unit) * 1000) / 1000;
  }
  return qty;
}

/** BASE units → the value shown in a field set to `mode` (the
 *  exact inverse of enteredQtyToBase, at the ledger's 3-decimal
 *  precision) — used to prefill forms and to carry a typed value
 *  across a mode switch without the quantity jumping. */
export function baseQtyToEntered(
  qtyBase: number,
  mode: QtyMode,
  ing: UnitEntryIngredient,
): number {
  if (mode === "pack") {
    const per = ing.purchase_unit_qty ?? 0;
    return per > 0 ? Math.round((qtyBase / per) * 1000) / 1000 : qtyBase;
  }
  if (mode === "entry") {
    return Math.round((qtyBase / entryFactorOf(ing.unit)) * 1000) / 1000;
  }
  return qtyBase;
}

/* -------------------------------- rates -------------------------------- */

/** How a typed rate is measured: per entry unit (Rs per kg — the
 *  default, the way a bill is written) or per base unit (Rs per
 *  g). Collapses to a single mode when they are the same unit. */
export type RateMode = "perEntry" | "perBase";

export interface RateModeOption {
  mode: RateMode;
  /** "per kg", "per g", "per pc", … */
  label: string;
}

export function rateModesFor(ing: UnitEntryIngredient): RateModeOption[] {
  if (entryFactorOf(ing.unit) === 1) {
    return [{ mode: "perEntry", label: `per ${baseUnitOfEntry(ing.unit)}` }];
  }
  return [
    { mode: "perEntry", label: `per ${ing.unit}` },
    { mode: "perBase", label: `per ${baseUnitOfEntry(ing.unit)}` },
  ];
}

/** A typed rate (Rs per chosen unit) → milli-paisa per BASE unit,
 *  through rateToBaseMilliPaisa: Rs 495 per kg lands on exactly
 *  49,500 — the figure the ingredient's own standing rate uses, so
 *  a received cost and a rate edit can never disagree. */
export function enteredRateToMilliPaisa(
  rupees: number,
  mode: RateMode,
  ing: UnitEntryIngredient,
): number {
  const per = mode === "perEntry" ? entryFactorOf(ing.unit) : 1;
  return rateToBaseMilliPaisa(rupees, per);
}

/** Milli-paisa per base unit → the Rs figure shown in a field set
 *  to `mode` (exact inverse via baseMilliPaisaToRateRupees — 49,500
 *  reads back as exactly 495 per kg). */
export function milliPaisaToEnteredRate(
  milliPaisa: number,
  mode: RateMode,
  ing: UnitEntryIngredient,
): number {
  const per = mode === "perEntry" ? entryFactorOf(ing.unit) : 1;
  return baseMilliPaisaToRateRupees(milliPaisa, per);
}

/* ------------------------------- display ------------------------------- */

/** A base-unit quantity spoken in human terms — "12 kg", "250 g",
 *  "1.5 L" — the on-hand hint the picker rows show. Mirrors the
 *  fmtQty the section screens have always used. */
export function fmtQtyHuman(qtyBase: number, unit: string): string {
  const f = entryFactorOf(unit);
  const v = f === 1 ? qtyBase : qtyBase / f;
  const s = Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000);
  return `${s} ${f === 1 ? baseUnitOfEntry(unit) : unit}`;
}

/** A typed-field number as a string, at most 3 decimals, no
 *  trailing zeros — what prefills and mode switches write back
 *  into inputs (495 stays "495", 0.8 stays "0.8"). */
export function trimQty(n: number): string {
  return String(Math.round(n * 1000) / 1000);
}
