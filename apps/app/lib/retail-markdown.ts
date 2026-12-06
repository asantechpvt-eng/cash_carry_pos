// Near-expiry markdown (167, Phase 1 stock truth) — pure rules.
// A batch can carry a MANUAL markdown percent (set on the stock
// screen, stored on stock_batches.markdown_percent). The tenant RULE
// (settings: enabled / percent / hours-before-expiry) is computed at
// read time and never stored, so switching the rule off un-marks
// every rule markdown at once. A manual percent always wins over
// the rule. Default is manual-only: the rule is OFF until the owner
// turns it on. Client-safe (no server imports).

export interface MarkdownRule {
  enabled: boolean;
  /** Discount percent the rule applies, 0–100. */
  percent: number;
  /** Batches expiring within this many hours qualify. */
  hoursBeforeExpiry: number;
}

export interface MarkdownBatchInput {
  /** Manual percent on the batch (NULL = none). */
  manualPercent: number | null;
  /** Batch expiry date YYYY-MM-DD (NULL = no expiry, never marked). */
  expiryDate: string | null;
  /** Quantity on hand — only batches with stock can be marked. */
  qtyOnHand: number;
}

/**
 * The markdown percent that applies to one batch, or null for none.
 * `now` is a Date (PKT on the server); expiry is a calendar date —
 * a batch expiring today is inside any window of >= 0 hours.
 */
export function effectiveMarkdownPercent(
  batch: MarkdownBatchInput,
  rule: MarkdownRule,
  now: Date = new Date(),
): number | null {
  if (batch.manualPercent !== null && batch.manualPercent !== undefined) {
    const p = Math.round(batch.manualPercent);
    if (p > 0 && p <= 100 && batch.qtyOnHand > 0) return p;
    return null;
  }
  if (!rule.enabled) return null;
  if (batch.qtyOnHand <= 0) return null;
  if (!batch.expiryDate) return null;
  const expiryMs = Date.parse(`${batch.expiryDate}T23:59:59+05:00`);
  if (!Number.isFinite(expiryMs)) return null;
  const hoursLeft = (expiryMs - now.getTime()) / 3_600_000;
  if (hoursLeft < 0) return null; // already expired — waste, not a sale
  if (hoursLeft > rule.hoursBeforeExpiry) return null;
  const p = Math.round(rule.percent);
  return p > 0 && p <= 100 ? p : null;
}

/** The FEFO batch a sale will draw from is the nearest-expiry batch
 *  with stock — so the product's counter markdown is the effective
 *  markdown of that one batch. */
export function productMarkdownPercent(
  batches: readonly MarkdownBatchInput[],
  rule: MarkdownRule,
  now: Date = new Date(),
): number | null {
  const withStock = batches
    .filter((b) => b.qtyOnHand > 0 && b.expiryDate !== null)
    .sort((a, b) => (a.expiryDate as string).localeCompare(b.expiryDate as string));
  for (const b of withStock) {
    const p = effectiveMarkdownPercent(b, rule, now);
    if (p !== null) return p;
  }
  // A manual markdown on a batch with no expiry still counts (the
  // owner marked it by hand) — check those last.
  for (const b of batches) {
    if (b.expiryDate === null && b.qtyOnHand > 0) {
      const p = effectiveMarkdownPercent(b, rule, now);
      if (p !== null) return p;
    }
  }
  return null;
}
