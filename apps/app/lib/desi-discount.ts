// Pure helpers for the Desi till's totals-card discount editor
// (owner order, Oct 19 2026: "discount b add krny ka option ho or
// adjust krny ka" — a discount must be addable AND adjustable from
// the totals card, exactly like the per-bill Service Charge %).
//
// The editor edits the till's EXISTING manual-discount state — the
// same { type, value } the standard till's Discount modal writes,
// persisted by the same order path (discount_source 'manual').
// No new storage, no new money rules: these helpers only validate
// the typed value with the bounds the till's discountSelection and
// the server (lib/till.ts prepareOrder) already enforce, and format
// a percent the way the panel shows it.

import { rupeesToPaisa } from "./money.ts";

export type ManualDiscountType = "percent" | "fixed";

export interface ManualDiscountValue {
  type: ManualDiscountType;
  /** The value as typed: a percent ("10", "12.5") or rupees ("200"). */
  value: string;
}

/**
 * Validate a manual-discount value exactly as the existing paths
 * do: percent must be above 0 and at most 100 (the engine's manual
 * branch and prepareOrder both refuse anything outside); a fixed
 * amount must be a valid rupee amount above 0. A fixed amount
 * larger than the bill is NOT an error — the billing engine caps
 * the discount at the discounted subtotal, as it always has.
 * Returns the message to show, or null when the value is valid.
 */
export function manualDiscountValueError(
  type: ManualDiscountType,
  rawValue: string,
): string | null {
  const value = rawValue.trim();
  if (value === "") return "Enter a discount value";
  if (type === "percent") {
    const p = Number(value);
    if (!Number.isFinite(p)) return "Enter a valid percent";
    if (p <= 0) return "Percent must be above 0";
    if (p > 100) return "Percent cannot be above 100";
    return null;
  }
  const paisa = rupeesToPaisa(value);
  if (paisa === null) return "Enter a valid amount";
  if (paisa <= 0) return "Amount must be above Rs 0";
  return null;
}

/** An applied percent as the panel shows it — "8", "12.5"
 *  (the same trimming DesiTill's pctText applies). */
export function discountPercentText(v: number): string {
  return String(Math.round(v * 1000) / 1000);
}

/**
 * The order-level part of a stored order's discount, in paisa. The
 * order's discount_total_paisa carries line + order-level discounts
 * together (lib/till.ts storedDiscountTotal), so the lines' own
 * share comes off; what remains is the bill-level selection's amount
 * plus any campaign part, exactly as the engine totalled it.
 */
export function storedOrderLevelDiscountPaisa(
  discountTotalPaisa: number,
  lineDiscountTotalPaisa: number,
): number {
  return Math.max(0, discountTotalPaisa - lineDiscountTotalPaisa);
}

/**
 * The manual-discount state a RESUMED order restores, or null when
 * the stored order carries no manual discount to restore.
 *
 * A stored manual discount keeps NO structure on the order — the
 * schema records only the amount it took (discount_total_paisa),
 * its source ('manual') and its reason; the percent or fixed value
 * the cashier typed is not kept (the server's own re-price treats a
 * manual discount the same way: an amount with no structure to
 * re-evaluate). The panel therefore restores it as a FIXED discount
 * of exactly the stored order-level amount: an untouched resume
 * prices paisa-identical to the stored order, and on an edited cart
 * the amount carries (the engine caps it at the subtotal) while
 * service and tax re-derive on the discounted subtotal — the rule a
 * fresh fixed discount follows. Rule discounts need no such
 * reconstruction: their kind and value live on the rule itself,
 * which the resume re-selects.
 */
export function restoredManualDiscount(input: {
  discountRuleId: string | null;
  discountSource: string | null;
  discountTotalPaisa: number;
  lineDiscountTotalPaisa: number;
}): ManualDiscountValue | null {
  if (input.discountRuleId) return null;
  if (input.discountSource !== "manual") return null;
  const amountPaisa = storedOrderLevelDiscountPaisa(
    input.discountTotalPaisa,
    input.lineDiscountTotalPaisa,
  );
  if (amountPaisa <= 0) return null;
  const whole = Math.floor(amountPaisa / 100);
  const frac = amountPaisa % 100;
  return {
    type: "fixed",
    value: frac === 0 ? String(whole) : `${whole}.${String(frac).padStart(2, "0")}`,
  };
}
