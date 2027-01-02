// Held-bill resume line resolution (owner bug, Jan 2 2027).
//
// The bug: resumeHeld repriced a held bill against the counter's
// in-memory catalog cache and DROPPED every line whose product was
// missing from that cache — but the cache is only the 240-product
// browse shelf plus whatever this till session searched or scanned.
// Leaving the till (opening Products to change a rate) remounts the
// counter and resets the cache to those 240, so a held line whose
// product sits outside them resumed as "no longer available" and
// was dropped — after the server hold had already been claimed
// (deleted), so a single-line bill was lost for good.
//
// The rule now (owner standing rule: a held bill is NEVER
// auto-deleted and a resume returns the whole bill):
//   1. The caller fetches the held lines' missing products from
//      the server by id (see heldResumeMissingIds) and merges
//      them into the lookup map BEFORE claiming the hold, so a
//      rate changed while the bill was held is honoured exactly
//      as the old reprice intended.
//   2. A line whose product is STILL missing after that fetch
//      (genuinely removed / deactivated) is kept VERBATIM at its
//      held price — never dropped. The sale transaction re-reads
//      the product server-side at completion and refuses plainly
//      there if it truly cannot be sold; the cashier can remove
//      the line by hand. The bill itself is never destroyed by a
//      resume.
//   3. A set Price override wins outright, exactly like
//      CounterApp's repriceLine — even when the product cannot be
//      refreshed, the override the cashier typed is the price.

/** The held-line fields the resume resolution reads. Structural —
 *  CounterApp's CartLine satisfies it, extra fields ride through
 *  untouched on the returned lines. */
export interface HeldResumeLine {
  productId: string;
  unitId: string | null;
  qty: number;
  unitPricePaisa: number;
  discountPercent?: number;
  priceOverridePaisa?: number | null;
  rateMode?: string;
  isTierPrice?: boolean;
}

/** The catalog fields the resume resolution reads off a product. */
export interface HeldResumeProduct {
  id: string;
  units: { id: string }[];
}

/** Unique product ids of held lines the lookup map does not hold —
 *  the exact set the caller fetches from the server by id before
 *  claiming the hold. */
export function heldResumeMissingIds<L extends HeldResumeLine>(
  lines: readonly L[],
  byId: ReadonlyMap<string, unknown>,
): string[] {
  const missing: string[] = [];
  const seen = new Set<string>();
  for (const l of lines) {
    if (!byId.has(l.productId) && !seen.has(l.productId)) {
      seen.add(l.productId);
      missing.push(l.productId);
    }
  }
  return missing;
}

export interface ResumedHeldLines<L> {
  lines: L[];
  /** Lines kept verbatim at their held prices because the product
   *  could not be refreshed from the catalog even after the
   *  by-id fetch — the resume reports them plainly. */
  keptAtHeldPrice: number;
}

/**
 * Build the resumed cart lines. `priceFor` is the counter's own
 * tier/customer/branch-aware pricing (CounterApp's priceForMode),
 * passed the resolved product, the line's unit (null when the
 * held unit is gone from the product) and the line itself — the
 * same inputs repriceLine resolves from. Every held line comes
 * back: repriced when its product resolved, at its override when
 * one is set, at its held price when the product is gone. The
 * line count NEVER shrinks here.
 */
export function buildResumedHeldLines<
  L extends HeldResumeLine,
  P extends HeldResumeProduct,
>(
  lines: readonly L[],
  byId: ReadonlyMap<string, P>,
  priceFor: (
    product: P,
    unit: P["units"][number] | null,
    line: L,
  ) => { unitPricePaisa: number; isTierPrice?: boolean },
): ResumedHeldLines<L> {
  let keptAtHeldPrice = 0;
  const out = lines.map((raw) => {
    const l: L = {
      ...raw,
      discountPercent: raw.discountPercent ?? 0,
      priceOverridePaisa: raw.priceOverridePaisa ?? null,
    };
    // A set Price override wins outright — no tier, rate or
    // customer reprice touches the line (repriceLine's rule), and
    // it survives even when the product cannot be refreshed.
    if (l.priceOverridePaisa !== null) {
      return { ...l, unitPricePaisa: l.priceOverridePaisa, isTierPrice: false };
    }
    const product = byId.get(l.productId);
    if (!product) {
      // Never drop: the held line returns exactly as held.
      keptAtHeldPrice += 1;
      return l;
    }
    const unit = product.units.find((u) => u.id === l.unitId) ?? null;
    const priced = priceFor(product, unit, l);
    return {
      ...l,
      unitPricePaisa: priced.unitPricePaisa,
      isTierPrice: priced.isTierPrice,
    };
  });
  return { lines: out, keptAtHeldPrice };
}
