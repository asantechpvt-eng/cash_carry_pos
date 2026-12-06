// Retail Counter rate toggle (Xona parity, Phase 2) — the
// Retail/Wholesale switch on the counter, persisted per device
// like the existing counter-view preference (lib/
// retail-counter-view.ts) and the counter number: localStorage
// only, never the server. The toggle never invents a price — it
// only selects which of the existing 3-tier catalog prices
// (purchase/sale/wholesale) a line resolves to.
//
// (Nov 30, owner order: "auto wala word hta do" + F7 shortcut.)
// The old third mode "auto" (rate resolved from the attached
// customer) is GONE: the toggle is Retail | Wholesale only,
// default Retail. The customer-following behaviour Auto provided
// now lives in the attach flow (CounterApp): attaching a
// wholesale/distributor customer switches the toggle to
// Wholesale, attaching a retail customer (or detaching) switches
// it to Retail — so the effective pricing of the default flow is
// unchanged, but the toggle always shows the true mode and F7 /
// a click can override it for the bill. A stored legacy "auto"
// parses to Retail (the new default).

export type RetailCounterRate = "retail" | "wholesale";

/** localStorage key for the device-local rate preference. */
export const RETAIL_COUNTER_RATE_KEY = "asantech.retail.counter-rate.v1";

/** Parse a stored preference. Only the exact string "wholesale"
 *  selects wholesale; anything else — a missing key, the legacy
 *  "auto", or a corrupt / hand-edited value — falls back to
 *  "retail", so a bad value can never break the counter or
 *  invent a third rate. */
export function parseRetailCounterRate(value: unknown): RetailCounterRate {
  if (value === "wholesale") return "wholesale";
  return "retail";
}
