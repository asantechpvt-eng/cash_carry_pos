/* Days-of-stock forecast (Train 43 / G16).
 *
 * The design's definition, verbatim in spirit: "≈ N days at the last
 * 7 days' use" — on-hand ÷ average daily usage, where usage is what
 * the ledger recorded as deductions (net of their reversals, the
 * codebase's one usage expression: SUM(-qty_delta) over
 * stock_movements kinds 'deduction' + 'reversal') over the last 7
 * days. The server half (lib/inventory.ts fetchUsageLast7d) produces
 * the usage figure; everything presentational lives here so the
 * arithmetic is pinned by unit tests.
 *
 * Edge rules: no usage in the window means there is nothing to
 * forecast FROM — the answer is null ("no recent use"), never
 * Infinity. Zero on-hand with real usage is a true 0 days. The
 * figure is rounded half-up to one decimal for display; the label
 * keeps the design's "≈" because it is an estimate by construction. */

/** Round half-up to one decimal (quantities are never negative here,
 *  so Math.round's half-towards-+∞ is exactly half-up). */
export function roundDays(value: number): number {
  return Math.round(value * 10) / 10;
}

/** Days of stock left: onHand ÷ (usageLast7d / 7). Returns null when
 *  there was no usage in the last 7 days (nothing to forecast from). */
export function daysOfStock(onHand: number, usageLast7d: number): number | null {
  if (!Number.isFinite(onHand) || !Number.isFinite(usageLast7d)) return null;
  if (usageLast7d <= 0) return null;
  const safeHand = Math.max(0, onHand);
  return roundDays((safeHand * 7) / usageLast7d);
}

/** The design's hint text for a computed figure, or null when there
 *  is no forecast (callers decide their own "no recent use" copy). */
export function daysOfStockText(days: number | null): string | null {
  if (days === null || !Number.isFinite(days)) return null;
  if (days === 0) return "≈ 0 days at the last 7 days' use";
  if (days < 1) return "Less than a day at the last 7 days' use";
  const shown = Number.isInteger(days) ? String(days) : days.toFixed(1);
  return `≈ ${shown} day${days === 1 ? "" : "s"} at the last 7 days' use`;
}
