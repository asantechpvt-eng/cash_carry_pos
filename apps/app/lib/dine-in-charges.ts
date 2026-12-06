// Dine-in only charges (schema 068): the pure decision + scoping
// helpers behind tenant_settings.charges_dine_in_only.
//
// The tenant setting says: service charges and tax belong to the
// dine-in experience at this restaurant. When it is ON, any order
// whose type is not dine_in (takeaway, delivery, service,
// drive_thru) prices with NO service charges and NO tax:
//
//   · scopeBillingConfig empties the charge list (percent AND fixed
//     charges — a percent override of 0 alone could never waive a
//     fixed charge) and zeroes every tax rate (the default rate and
//     every per-profile rate, so lib/till.ts taxForProfile falls back
//     to 0 for every line);
//   · scopeOverridesForOrder forces any per-bill percent override
//     (schema 044) to 0, so a submitted override can never price the
//     charges back in — and the % stored on the order reads 0, the
//     engine truth the receipt and reports then follow.
//
// When the setting is OFF — the default for every tenant — both
// helpers return their inputs untouched, and every order type prices
// exactly as it always has. Dine-in orders are untouched either way.
//
// The shared billing engine (@asantech/billing) knows nothing of
// this: the rule is tenant policy, applied by the tenant-aware
// layer (loadBillingConfig / prepareOrder / appendRoundToOrder in
// lib/till.ts, and the till's own preview + offline snapshot) before
// the engine ever sees the bill. Orders rung before the setting was
// switched on keep their stored figures — nothing here rewrites
// history.

/** The one order type charges and tax may apply to when the
 *  dine-in-only rule is on. Every other type (ORDER_TYPES in
 *  lib/order-types.ts) is scoped out. */
export const DINE_IN_ORDER_TYPE = "dine_in";

/** Do service charges and tax apply to an order of this type under
 *  the tenant's dine-in-only setting? True for every order when the
 *  setting is off; only for dine-in when it is on. */
export function chargesApplyForOrder(
  chargesDineInOnly: boolean,
  orderType: string,
): boolean {
  return !chargesDineInOnly || orderType === DINE_IN_ORDER_TYPE;
}

/** The structural part of lib/till.ts BillingConfig this scoping
 *  rewrites. Kept structural so the helper (and its tests) need no
 *  database types. */
export interface ScopableBillingConfig {
  serviceCharges: unknown[];
  defaultTaxRate: string;
  taxRateByProfileId: Map<string, string>;
}

/** Apply the dine-in-only scope to a loaded billing config for one
 *  order. Returns the SAME object when charges apply (setting off,
 *  or a dine-in order) — callers can rely on reference equality to
 *  mean "unscoped". When scoped out, returns a copy with no service
 *  charges and every tax rate at 0; the input is never mutated.
 *  Tax-INCLUSIVE flags are deliberately not part of the scope: at a
 *  0 rate nothing is extracted and nothing is added, so an inclusive
 *  line simply reports 0 tax at its menu price. */
export function scopeBillingConfig<T extends ScopableBillingConfig>(
  config: T,
  chargesDineInOnly: boolean,
  orderType: string,
): T {
  if (chargesApplyForOrder(chargesDineInOnly, orderType)) return config;
  return {
    ...config,
    serviceCharges: [],
    defaultTaxRate: "0",
    taxRateByProfileId: new Map<string, string>(),
  };
}

/** Force a bill's per-bill percent overrides (schema 044) to the
 *  engine truth under the dine-in-only scope: when charges do not
 *  apply to this order, both overrides read 0 — a cashier-submitted
 *  (or previously stored) percent can never resurrect a charge or a
 *  tax the tenant has scoped out, and the % persisted on the order
 *  says so. When charges apply, the submitted values pass through
 *  untouched (null stays null: tenant defaults ruled). */
export function scopeOverridesForOrder(
  chargesDineInOnly: boolean,
  orderType: string,
  servicePercentOverride: number | null,
  taxPercentOverride: number | null,
): {
  servicePercentOverride: number | null;
  taxPercentOverride: number | null;
} {
  if (chargesApplyForOrder(chargesDineInOnly, orderType)) {
    return { servicePercentOverride, taxPercentOverride };
  }
  return { servicePercentOverride: 0, taxPercentOverride: 0 };
}
