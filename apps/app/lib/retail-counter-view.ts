// Retail Counter product-view preference (Retail POS, Oct 2026) —
// the counter renders products as the imageless card grid, or as
// the "Classic" dense billing screen (Nov 2026: the client's old
// desktop billing layout — header strip, Item ID entry, bill grid,
// right rail, function bar — rebuilt in the premium AsanTech look).
// (Dec 1, design train, owner order "list wala feature b khtm kr
// do": the compact List shelf view is REMOVED — Cards + Classic
// only. A stored "list" preference falls back to "cards", the
// shelf view List was a variant of.) The choice is a cashier
// convenience held on THIS device only — the same spirit as held
// bills and the counter number, which live in localStorage and
// never reach the server. Default is "cards": the grid every
// existing user already knows. Classic is desktop-only: below lg
// the counter renders the card grid even when "classic" is stored
// (CounterApp guards it).

export type RetailCounterView = "cards" | "classic";

/** localStorage key for the device-local view preference. */
export const RETAIL_COUNTER_VIEW_KEY = "asantech.retail.counter-view.v1";

/** Parse a stored preference. Only the exact "classic" string
 *  opts into Classic — a missing key, the removed "list" value,
 *  or a corrupt / hand-edited value falls back to "cards", so a bad
 *  value can never break the counter or invent a third view. */
export function parseRetailCounterView(value: unknown): RetailCounterView {
  if (value === "classic") return "classic";
  return "cards";
}
