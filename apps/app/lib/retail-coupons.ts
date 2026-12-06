// Retail gift coupons (190, Candela completion T7 — Candela
// J24) — pure evaluation logic. No DB, no server imports, so
// lib/retail-coupons.test.ts covers it with node --test, and the
// counter preview, the coupons manager and the sale store all
// share exactly one rule set (the retail-schemes pattern):
//
//   * A coupon is ACTIVE when is_active is true and `now` falls
//     inside its optional window [starts_at, ends_at).
//   * The coupon applies AFTER per-line discounts, the bill
//     discount, schemes and the customer % — on the REMAINING
//     discountable net (Not-For-Discount lines never enter the
//     base), before loyalty. Its paisa joins the sale's
//     discount_paisa, so total = subtotal − discount holds.
//   * percent coupons round DOWN to whole paisa (the schemes
//     rule); flat coupons are capped at the remaining net.
//   * The minimum-bill check reads the same remaining net the
//     coupon would act on — what the customer is still paying
//     for discountable items after every other discount.
//   * The usage cap is enforced here for the preview and AGAIN
//     atomically in the sale transaction (the store's guarded
//     increment) — the preview is never trusted.
//
// Money is integer paisa.

export const COUPON_TYPES = ["percent", "flat"] as const;
export type CouponType = (typeof COUPON_TYPES)[number];

export function isCouponType(value: unknown): value is CouponType {
  return typeof value === "string" && (COUPON_TYPES as readonly string[]).includes(value);
}

export interface RetailCoupon {
  id: string;
  code: string;
  type: CouponType;
  /** Percent off (type 'percent'), 0 < p ≤ 100. Null for flat. */
  percent: number | null;
  /** Flat amount off in paisa (type 'flat'). Null for percent. */
  amount_paisa: number | null;
  /** Minimum remaining discountable net before the coupon applies. */
  min_bill_paisa: number;
  starts_at: string | null;
  ends_at: string | null;
  /** How many bills may redeem it; null = unlimited. */
  usage_cap: number | null;
  used_count: number;
  is_active: boolean;
}

/** The typed code, normalised for lookup: trimmed; matching is
 *  case-insensitive (the unique index is on lower(btrim(code))),
 *  so "eid100" finds "EID100". */
export function normalizeCouponCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed.length > 40) return null;
  return trimmed;
}

export function isCouponActiveAt(coupon: RetailCoupon, now: Date): boolean {
  if (!coupon.is_active) return false;
  if (coupon.starts_at && now.getTime() < Date.parse(coupon.starts_at)) return false;
  if (coupon.ends_at && now.getTime() >= Date.parse(coupon.ends_at)) return false;
  return true;
}

export function isCouponExhausted(coupon: RetailCoupon): boolean {
  return coupon.usage_cap !== null && coupon.used_count >= coupon.usage_cap;
}

export type CouponEvaluation =
  | { discountPaisa: number }
  | { error: string };

/**
 * The coupon's discount on a bill, or the plain reason it cannot
 * apply. `discountableNetPaisa` is the bill's discountable lines
 * at their NET totals (after their own Dis%); `alreadyDiscountedPaisa`
 * is what the bill discount + schemes + customer % already took
 * off that base. The coupon acts on what remains and can never
 * exceed it, so the stored bill's total identity is preserved.
 */
export function computeCouponDiscountPaisa(args: {
  coupon: RetailCoupon;
  discountableNetPaisa: number;
  alreadyDiscountedPaisa: number;
  now: Date;
}): CouponEvaluation {
  const { coupon, now } = args;
  if (!isCouponActiveAt(coupon, now)) {
    return { error: `Coupon "${coupon.code}" is not active right now` };
  }
  if (isCouponExhausted(coupon)) {
    return { error: `Coupon "${coupon.code}" has already been fully used` };
  }
  const remaining = Math.max(
    Math.floor(args.discountableNetPaisa) - Math.max(Math.floor(args.alreadyDiscountedPaisa), 0),
    0,
  );
  if (remaining < coupon.min_bill_paisa) {
    return {
      error: `Coupon "${coupon.code}" needs a bill of at least Rs ${(coupon.min_bill_paisa / 100).toLocaleString("en-PK")} after other discounts`,
    };
  }
  if (coupon.type === "percent") {
    const pct = coupon.percent ?? 0;
    if (pct <= 0) return { error: `Coupon "${coupon.code}" is not set up correctly` };
    return { discountPaisa: Math.min(Math.floor((remaining * pct) / 100), remaining) };
  }
  const amount = coupon.amount_paisa ?? 0;
  if (amount <= 0) return { error: `Coupon "${coupon.code}" is not set up correctly` };
  return { discountPaisa: Math.min(amount, remaining) };
}

// ---------------------------------------------------------------------------
// Request-body parsing (POST/PATCH /api/retail/coupons)
// ---------------------------------------------------------------------------

function isPaisa(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0;
}

export interface CouponInput {
  code: string;
  type: CouponType;
  percent: number | null;
  amount_paisa: number | null;
  min_bill_paisa: number;
  starts_at: string | null;
  ends_at: string | null;
  usage_cap: number | null;
  is_active: boolean;
}

export function parseCouponBody(
  body: Record<string, unknown>,
  partial = false,
): { coupon: Partial<CouponInput> } | { error: string } {
  const out: Partial<CouponInput> = {};
  if (body.code !== undefined || !partial) {
    const code = normalizeCouponCode(body.code);
    if (code === null) {
      return { error: "Coupon code is required (up to 40 characters)" };
    }
    out.code = code;
  }
  if (body.type !== undefined || !partial) {
    if (!isCouponType(body.type)) {
      return { error: "type must be percent or flat" };
    }
    out.type = body.type;
  }
  const type = out.type;
  // Value: exactly one of percent / amountPaisa, matching the type
  // (on a partial patch the pair is only re-checked when either
  // field is present — the store re-validates the merged row).
  const hasPercent = body.percent !== undefined && body.percent !== null;
  const hasAmount =
    (body.amountPaisa !== undefined && body.amountPaisa !== null) ||
    (body.amount_paisa !== undefined && body.amount_paisa !== null);
  if (!partial || hasPercent || hasAmount || body.type !== undefined) {
    if (type === "percent") {
      if (typeof body.percent !== "number" || body.percent <= 0 || body.percent > 100) {
        return { error: "A percent coupon needs a percent above 0 and at most 100" };
      }
      out.percent = body.percent;
      out.amount_paisa = null;
    } else if (type === "flat") {
      const amount = body.amountPaisa ?? body.amount_paisa;
      if (!isPaisa(amount) || amount === 0) {
        return { error: "A flat coupon needs amountPaisa above 0" };
      }
      out.amount_paisa = amount;
      out.percent = null;
    } else if (!partial) {
      return { error: "type must be percent or flat" };
    }
  }
  const minBill = body.minBillPaisa ?? body.min_bill_paisa;
  if (minBill !== undefined) {
    if (!isPaisa(minBill)) {
      return { error: "minBillPaisa must be a non-negative whole amount in paisa" };
    }
    out.min_bill_paisa = minBill;
  } else if (!partial) out.min_bill_paisa = 0;
  const cap = body.usageCap ?? body.usage_cap;
  if (cap !== undefined) {
    if (cap === null) out.usage_cap = null;
    else if (typeof cap !== "number" || !Number.isInteger(cap) || cap <= 0) {
      return { error: "usageCap must be a whole number above 0, or empty for unlimited" };
    } else out.usage_cap = cap;
  } else if (!partial) out.usage_cap = null;
  for (const key of ["starts_at", "ends_at"] as const) {
    const raw = body[key === "starts_at" ? "startsAt" : "endsAt"] ?? body[key];
    if (raw !== undefined) {
      if (raw === null || raw === "") out[key] = null;
      else if (typeof raw === "string" && !Number.isNaN(Date.parse(raw))) out[key] = new Date(raw).toISOString();
      else return { error: `${key} must be a valid date/time or empty` };
    } else if (!partial) out[key] = null;
  }
  if (out.starts_at && out.ends_at && Date.parse(out.ends_at) <= Date.parse(out.starts_at)) {
    return { error: "ends_at must be after starts_at" };
  }
  const active = body.is_active ?? body.isActive;
  if (active !== undefined) {
    if (typeof active !== "boolean") return { error: "is_active must be a boolean" };
    out.is_active = active;
  } else if (!partial) out.is_active = true;
  return { coupon: out };
}
