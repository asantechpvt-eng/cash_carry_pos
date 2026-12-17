// Retail line return (Candela C5, audit §7 batch C5) — the pure maths
// behind returning individual lines of a completed bill. No DB, no
// server imports, so lib/retail-sale-returns.test.ts covers this file
// directly with node --test, and the return API + the counter UI share
// exactly one set of rules.
//
// Money is integer paisa everywhere. Quantities are numeric with at
// most 3 decimal places (the numeric(14,3) columns).
//
// The stored sale, in one place (see createRetailSale):
//   * retail_sales.subtotal_paisa = SUM of line GROSSES
//     (unit price x qty, per line).
//   * retail_sales.discount_paisa = bill + per-line + scheme +
//     loyalty discounts COMBINED.
//   * retail_sales.total_paisa = subtotal - discount (+ tax when
//     the tenant charges GST exclusive of the price).
//   * retail_sale_items.line_total_paisa = the line NET (gross -
//     per-line discount); retail_sale_items.discount_paisa = the
//     per-line discount; retail_sale_items.tax_paisa = the line's
//     stored tax (computed at sale time on the line net minus its
//     share of the combined discount — see computeRetailTax).
//
// A return of qty q of a line's qty Q refunds the line's share of
// what the customer actually paid for it:
//   gross share      = round(gross x q/Q)
//   line-disc share  = round(line discount x q/Q)
//   scheme share     = round(line's scheme saving x q/Q) — (194)
//                      the scheme / Default-Discount saving is
//                      the line's OWN discount, taken off this
//                      line only, never pooled
//   bill-disc share  = round(line's bill-pool allocation x q/Q)
//   tax share        = exclusive GST only: round(line tax x q/Q)
//                      (inclusive GST is inside the price —
//                      returning it adds nothing back)
//   amount           = gross - line-disc - scheme - bill-disc + tax
// The bill-level pool is header discount minus the SUM of per-line
// discounts (manual + scheme) and the loyalty redemption, allocated across
// DISCOUNTABLE lines only, pro-rata by line net, with
// allocateBillDiscount — the same rule the C7 reports use, and the
// same base the discount itself was computed on (Candela C2: the
// bill discount clamps to the discountable gross, schemes never see
// a Not-For-Discount line). Allocating across ALL lines spread the
// discount onto lines that never got any, so a discountable line's
// return carried too little discount and OVER-refunded (Rs 135.00
// paid per unit, Rs 139.53 refunded). The LOYALTY redemption inside
// the header discount is the exception: it is capped by the amount
// due on ALL lines, so it allocates across ALL lines pro-rata by
// line net (allocateDiscountPaisa) — otherwise a redemption on an
// all-Not-For-Discount bill would vanish from the refund entirely.
// A FULL return of every line reconciles exactly: SUM amounts =
// subtotal - discount + tax = total_paisa.
//
// The refund splits against the sale's payment (decided by the
// store, which knows the live outstanding): a credit sale reverses
// outstanding first (credit_reversed_paisa), the rest is cash
// refunded (refund_paisa). total = refund + credit_reversed.

import { allocateBillDiscount } from "./retail-reports-c7.ts";
import { allocateDiscountPaisa } from "./retail-tax.ts";

/** One stored sale line, as the return math needs it. */
export interface ReturnableSaleLine {
  /** retail_sale_items.id. */
  id: string;
  /** Sold qty (numeric, up to 3 decimals). */
  qty: number;
  /** Line net: gross - per-line discount (stored line_total_paisa). */
  lineTotalPaisa: number;
  /** Per-line discount (stored discount_paisa). */
  lineDiscountPaisa: number;
  /** (194, owner Dec 6) The line's scheme / Default-Discount
   *  saving (stored scheme_discount_paisa). It belongs to THIS
   *  line exactly like the manual discount — the customer paid
   *  gross − manual − scheme for it — so the refund takes it off
   *  this line, never spread across the bill pool. Absent = 0
   *  (sales before 194 carry no per-line scheme figure). */
  schemeDiscountPaisa?: number;
  /** Stored per-line tax (0 when GST is off / the line is exempt). */
  taxPaisa: number;
  /** Qty already returned from this line by earlier returns. */
  alreadyReturnedQty: number;
  /** (176, DoE money train A) Whether the line's product counted
   *  towards the bill discount at sale time — the snapshot stored
   *  on retail_sale_items, NOT the product's current flag. Absent
   *  = discountable (every caller before 176, and every test that
   *  builds lines without it): the old all-lines allocation. */
  discountable?: boolean;
}

export interface ReturnSaleInput {
  /** Stored header discount (bill + line + scheme + loyalty). */
  headerDiscountPaisa: number;
  /** Stored header tax (0 when GST is off). */
  headerTaxPaisa: number;
  /** True when the tenant charges GST inclusive of the price. */
  taxInclusive: boolean;
  /** (176) The loyalty redemption paisa inside the header
   *  discount (retail_sales.loyalty_redeem_paisa). Unlike the bill
   *  + scheme discount — which the sale computed on the
   *  discountable base only — a redemption is capped by the amount
   *  due on ALL lines, so it is a whole-bill discount and allocates
   *  across ALL lines pro-rata by line net. Absent = 0. */
  loyaltyRedeemPaisa?: number;
  /** The sale's signed receipt adjustment. It was part of what the
   *  customer paid, so a return refunds its share too; absent = 0
   *  (sales before the adjustment existed). */
  receiptAdjustmentPaisa?: number;
  lines: readonly ReturnableSaleLine[];
}

export interface ReturnLineRequest {
  /** retail_sale_items.id. */
  saleItemId: string;
  /** Qty to return now (must be > 0 and <= remaining). */
  qty: number;
}

export interface ReturnLineResult {
  saleItemId: string;
  qty: number;
  grossPaisa: number;
  discountPaisa: number;
  taxPaisa: number;
  /** What the customer gets back for this line. */
  amountPaisa: number;
}

export interface ReturnComputation {
  lines: ReturnLineResult[];
  grossPaisa: number;
  discountPaisa: number;
  taxPaisa: number;
  totalPaisa: number;
}

/** Remaining qty on a line (never negative — data that says a line
 *  was over-returned reads as 0 remaining, never a negative). */
export function remainingReturnQty(line: ReturnableSaleLine): number {
  const remaining = line.qty - line.alreadyReturnedQty;
  return remaining > 0 ? remaining : 0;
}

/** Validate one return request against the sale's lines. Returns a
 *  plain-English error, or null when the request is valid. */
export function validateReturnRequest(
  input: ReturnSaleInput,
  requests: readonly ReturnLineRequest[],
): string | null {
  if (requests.length === 0) return "Choose at least one line to return";
  const seen = new Set<string>();
  for (const req of requests) {
    if (seen.has(req.saleItemId)) {
      return "Each line can be returned only once per return";
    }
    seen.add(req.saleItemId);
    const line = input.lines.find((l) => l.id === req.saleItemId);
    if (!line) return "One of the lines does not belong to this sale";
    if (!Number.isFinite(req.qty) || req.qty <= 0) {
      return "Return quantity must be more than 0";
    }
    const remaining = remainingReturnQty(line);
    if (req.qty > remaining + 1e-9) {
      return "Return quantity is more than what is left on that line";
    }
  }
  return null;
}

/** The refund for a set of line returns. Callers must have run
 *  validateReturnRequest first (this function trusts its input). */
export function computeSaleReturn(
  input: ReturnSaleInput,
  requests: readonly ReturnLineRequest[],
): ReturnComputation {
  const lineNets = input.lines.map((l) => l.lineTotalPaisa);
  const lineDiscountTotal = input.lines.reduce(
    (a, l) => a + l.lineDiscountPaisa,
    0,
  );
  // (194, owner Dec 6) The per-line scheme / Default-Discount
  // saving is part of the header discount too, but it belongs to
  // its own line (the customer paid gross − manual − scheme) —
  // it comes out of the pool here and is taken off its own line
  // below, exactly like the manual line discount. Before this,
  // the scheme saving spread across every line pro-rata, so a
  // discounted line refunded MORE than the customer paid for it
  // (Rs 440 paid, Rs 444 refunded).
  const schemeDiscountTotal = input.lines.reduce(
    (a, l) => a + Math.max(Math.trunc(l.schemeDiscountPaisa ?? 0), 0),
    0,
  );
  // The header discount splits in two: the loyalty redemption (a
  // whole-bill discount — see ReturnSaleInput) and the bill pool
  // (a discountable-base discount). Each allocates on the base
  // its own discount was computed on.
  const loyaltyPaisa = Math.max(
    Math.trunc(input.loyaltyRedeemPaisa ?? 0),
    0,
  );
  const billPool = Math.max(
    input.headerDiscountPaisa -
      lineDiscountTotal -
      schemeDiscountTotal -
      loyaltyPaisa,
    0,
  );
  const billAllocations = allocateBillDiscount(
    input.lines.map((l) => ({
      line_total_paisa: l.lineTotalPaisa,
      discountable: l.discountable !== false,
    })),
    billPool,
  );
  const loyaltyAllocations = allocateDiscountPaisa(lineNets, loyaltyPaisa);
  const adjustmentPaisa = Math.trunc(input.receiptAdjustmentPaisa ?? 0);
  const adjustmentAllocations = allocateDiscountPaisa(
    lineNets,
    Math.abs(adjustmentPaisa),
  ).map((share) => (adjustmentPaisa < 0 ? -share : share));
  // Cumulative rounding: each return takes the rounded share up
  // to its quantity minus the rounded share already returned, so
  // returning a line in pieces reconciles to the paisa with
  // returning it whole (three returns of a 101-paisa, 3-unit line
  // refund 34 + 33 + 34, never 34 three times).
  const cumulativeShare = (
    totalPaisa: number,
    alreadyQty: number,
    reqQty: number,
    lineQty: number,
  ): number => {
    if (!(lineQty > 0)) return 0;
    return (
      Math.round((totalPaisa * (alreadyQty + reqQty)) / lineQty) -
      Math.round((totalPaisa * alreadyQty) / lineQty)
    );
  };

  const results: ReturnLineResult[] = requests.map((req) => {
    const idx = input.lines.findIndex((l) => l.id === req.saleItemId);
    const line = input.lines[idx];
    const alreadyQty = Math.min(
      Math.max(line.alreadyReturnedQty, 0),
      Math.max(line.qty, 0),
    );
    const share = (totalPaisa: number) =>
      cumulativeShare(totalPaisa, alreadyQty, req.qty, line.qty);
    const gross = line.lineTotalPaisa + line.lineDiscountPaisa;
    // The adjustment share rides in the gross figure so the stored
    // return identity (total = gross - discount + tax) and the
    // return slip keep reconciling without a new column.
    const grossShare = share(gross) + share(adjustmentAllocations[idx]);
    const lineDiscShare = share(line.lineDiscountPaisa);
    // (194, owner Dec 6) This line's own scheme saving share.
    const schemeDiscShare = share(
      Math.max(Math.trunc(line.schemeDiscountPaisa ?? 0), 0),
    );
    const billDiscShare = share(billAllocations[idx]);
    const loyaltyShare = share(loyaltyAllocations[idx]);
    // Inclusive GST lives inside the price: the refund is the
    // inclusive amount, so no tax is added back. Exclusive GST was
    // charged on top, so its share comes back too.
    const taxShare = input.taxInclusive ? 0 : share(line.taxPaisa);
    return {
      saleItemId: req.saleItemId,
      qty: req.qty,
      grossPaisa: grossShare,
      discountPaisa:
        lineDiscShare + schemeDiscShare + billDiscShare + loyaltyShare,
      taxPaisa: taxShare,
      amountPaisa:
        grossShare -
        lineDiscShare -
        schemeDiscShare -
        billDiscShare -
        loyaltyShare +
        taxShare,
    };
  });

  return {
    lines: results,
    grossPaisa: results.reduce((a, r) => a + r.grossPaisa, 0),
    discountPaisa: results.reduce((a, r) => a + r.discountPaisa, 0),
    taxPaisa: results.reduce((a, r) => a + r.taxPaisa, 0),
    totalPaisa: results.reduce((a, r) => a + r.amountPaisa, 0),
  };
}

// ----------------------------------------------------------------------------
// (192) Manual (bill-less) returns — owner order Dec 2, 2026:
// "Return m ham khud b koi item add kr k return kr skyn bill k
// bgr b". A manual return names its items directly (product +
// unit + qty + rate); there is no original bill, so there is no
// stored line to pro-rate from. The entered rate IS the refund
// rate (it defaults to the product's current retail price and
// edits ride the T4 price-edit rules, enforced by the store):
//
//   amount = round(qty x rate)          per line
//   total  = SUM amounts                (no discount, no tax —
//                                        the rate already is what
//                                        the customer gets back)
//
// The settlement (khata-first, then cash) is the store's job,
// exactly like the standalone bill-referenced return.
// ----------------------------------------------------------------------------

export interface ManualReturnLineRequest {
  /** products.id. */
  productId: string;
  /** product_units.id, or null/absent for the base unit. */
  unitId?: string | null;
  /** Qty to return, in the chosen sell unit (> 0, ≤ 3 decimals). */
  qty: number;
  /** Refund rate per sell unit, paisa (>= 0). */
  ratePaisa: number;
  /** (Dec 3, negative-qty return lines) The line's discount
   *  percent, 0–100 — a return line typed on a bill carries the
   *  same Dis% its sale line would, so the customer gets back
   *  what the discounted line was worth, never the full rate.
   *  Absent = no discount, exactly as before. */
  discountPercent?: number;
  /** Offline-sync snapshot fields: stored product/unit identity
   *  used only by trusted replay when live rows have changed. */
  productName?: string | null;
  unitLabel?: string | null;
  factorToBase?: number;
}

export interface ManualReturnLineResult {
  productId: string;
  unitId: string | null;
  qty: number;
  ratePaisa: number;
  /** qty x rate before the line discount. */
  grossPaisa: number;
  /** The line discount taken off the gross (0 without a Dis%). */
  discountPaisa: number;
  /** What the customer gets back for this line. */
  amountPaisa: number;
}

export interface ManualReturnComputation {
  lines: ManualReturnLineResult[];
  grossPaisa: number;
  discountPaisa: number;
  taxPaisa: number;
  totalPaisa: number;
}

/** Validate one manual return request. Returns a plain-English
 *  error, or null when the request is valid. Product/unit
 *  existence and the price-edit gates are the store's job (they
 *  need the database); this checks only the shape. */
export function validateManualReturnRequest(
  requests: readonly ManualReturnLineRequest[],
): string | null {
  if (requests.length === 0) return "Add at least one item to return";
  const seen = new Set<string>();
  for (const req of requests) {
    if (!req.productId) return "Each returned item needs a product";
    const key = `${req.productId}::${req.unitId ?? ""}`;
    if (seen.has(key)) {
      return "Each item can be returned only once per return — combine its quantity";
    }
    seen.add(key);
    if (!Number.isFinite(req.qty) || req.qty <= 0) {
      return "Return quantity must be more than 0";
    }
    if (!Number.isFinite(req.ratePaisa) || req.ratePaisa < 0) {
      return "Return rate cannot be less than 0";
    }
    if (
      req.discountPercent !== undefined &&
      (!Number.isFinite(req.discountPercent) ||
        req.discountPercent < 0 ||
        req.discountPercent > 100)
    ) {
      return "Return discount percent must be between 0 and 100";
    }
  }
  return null;
}

/** The refund for a manual return. Callers must have run
 *  validateManualReturnRequest first (this function trusts its
 *  input). (Dec 3) A line's discount percent comes off its gross
 *  the same way a sale line's Dis% does (computeCheckoutLinePaisa
 *  on the positive qty), so a discounted return line refunds the
 *  discounted value; without a percent the figures are exactly
 *  as before (gross = total, discount 0). */
export function computeManualReturn(
  requests: readonly ManualReturnLineRequest[],
): ManualReturnComputation {
  const lines: ManualReturnLineResult[] = requests.map((req) => {
    const ratePaisa = Math.trunc(req.ratePaisa);
    const grossPaisa = Math.round(req.qty * ratePaisa);
    const pct =
      req.discountPercent === undefined
        ? 0
        : Math.min(Math.max(req.discountPercent, 0), 100);
    const discountPaisa = Math.min(
      Math.round((grossPaisa * pct) / 100),
      grossPaisa,
    );
    return {
      productId: req.productId,
      unitId: req.unitId ?? null,
      qty: req.qty,
      ratePaisa,
      grossPaisa,
      discountPaisa,
      amountPaisa: grossPaisa - discountPaisa,
    };
  });
  const grossPaisa = lines.reduce((a, l) => a + l.grossPaisa, 0);
  const discountPaisa = lines.reduce((a, l) => a + l.discountPaisa, 0);
  const totalPaisa = lines.reduce((a, l) => a + l.amountPaisa, 0);
  return {
    lines,
    grossPaisa,
    discountPaisa,
    taxPaisa: 0,
    totalPaisa,
  };
}
