// Coupon / loyalty re-validation on resume-edit (Audit #20, owner
// decision Oct 24, 2026): a saved order carrying a coupon or loyalty
// discount is editable — the promotion re-validates and re-derives
// against the edited cart. When it no longer applies it is dropped
// with a plain notice and the order re-prices. This module is the
// pure half of that rule: which prepareOrder failures mean "the
// promotion no longer applies" (drop, don't refuse the edit), and
// the plain-language notice the till shows for each. No codes, no
// figures the cashier cannot act on, and no database access — so it
// is unit-tested directly (lib/promotion-resume.test.ts).
//
// Everything NOT in this set is a real failure of the edit itself
// (bad lines, a total mismatch, a second discount) and stays loud:
// the PUT returns it unchanged and the order is not re-priced.

export type PromotionSource = "coupon" | "loyalty";

/** prepareOrder failure codes that mean the stored promotion no
 *  longer applies to the edited cart — the edit goes ahead without
 *  it. Coupon and loyalty gates (COUPON_* / LOYALTY_*), the loyalty
 *  feature switch (FEATURE_DISABLED), and the engine's own
 *  min-bill rejection of the re-derived selection
 *  (MIN_BILL_NOT_MET). APPROVAL_REQUIRED is deliberately absent: a
 *  promotion never needs approval, so a 402 here is a real failure,
 *  not a drop. */
export const PROMOTION_DROP_CODES: ReadonlySet<string> = new Set([
  "COUPON_NOT_FOUND",
  "COUPON_INACTIVE",
  "COUPON_NOT_YET_VALID",
  "COUPON_EXPIRED",
  "COUPON_MIN_BILL_NOT_MET",
  "COUPON_USAGE_EXHAUSTED",
  "COUPON_CUSTOMER_LIMIT_REACHED",
  "COUPON_CUSTOMER_REQUIRED",
  "COUPON_INVALID",
  "LOYALTY_INVALID_POINTS",
  "LOYALTY_CUSTOMER_REQUIRED",
  "LOYALTY_DISABLED",
  "LOYALTY_MIN_REDEEM",
  "LOYALTY_INSUFFICIENT_POINTS",
  "LOYALTY_BILL_TOO_SMALL",
  "FEATURE_DISABLED",
  "MIN_BILL_NOT_MET",
]);

export function isPromotionDropFailure(code: unknown): boolean {
  return typeof code === "string" && PROMOTION_DROP_CODES.has(code);
}

/** Plain-language notice for a dropped promotion. The coupon code is
 *  named when the order still knows it; a coupon whose record is
 *  gone (or a loyalty drop) is named without one. Never a code. */
export function promotionDropNotice(
  source: PromotionSource,
  code: unknown,
  couponCode?: string | null,
): string {
  if (source === "coupon") {
    const name = couponCode ? `Coupon ${couponCode}` : "The coupon on this order";
    if (code === "COUPON_MIN_BILL_NOT_MET" || code === "MIN_BILL_NOT_MET") {
      return `${name} needs a bigger bill, so it was removed and the bill was re-priced.`;
    }
    return `${name} no longer applies, so it was removed and the bill was re-priced.`;
  }
  if (code === "LOYALTY_BILL_TOO_SMALL" || code === "LOYALTY_MIN_REDEEM") {
    return "The bill is now too small for the loyalty points, so the points were returned to the customer and the bill was re-priced.";
  }
  if (code === "LOYALTY_CUSTOMER_CHANGED") {
    return "The customer on this order changed, so the loyalty points were returned to the previous customer and the bill was re-priced.";
  }
  return "The loyalty points no longer apply, so they were returned to the customer and the bill was re-priced.";
}
