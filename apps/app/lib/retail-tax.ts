// Retail GST computation for bills (Wave 3 i1, settings 040 + 065)
// — pure. Used by the sale store inside the sale transaction when
// the tenant's retail_gst_on_bills_enabled setting is ON; OFF (the
// default) stores tax_paisa = 0 everywhere and bills are unchanged
// by a paisa.
//
// Rates come from the existing retail tax settings
// (lib/retail-tax-settings.ts): retail_gst_rate (percent, with the
// default tax profile fallback) and retail_tax_inclusive.
//
// Method: bill-level discounts are allocated across the lines they
// may actually touch (scheme savings stay on their own lines;
// bill/customer/coupon discounts skip not-for-discount lines;
// loyalty redemption is whole-bill), largest remainder, integer
// paisa, so the allocations sum EXACTLY to the discount,
// giving each line's taxable amount. Then, per line:
//   inclusive — the line amount already contains GST:
//               tax = amount × rate / (100 + rate)
//   exclusive — GST is charged on top:
//               tax = amount × rate / 100
// each rounded to the nearest paisa. The sale tax is the SUM of the
// line taxes (so per-line rows always reconcile to the header), and
// the payable total is subtotal − discount (inclusive / off) or
// subtotal − discount + tax (exclusive). Client-safe.

/** The discount computeRetailTax must receive when its lines enter
 *  at their NET totals (gross minus each line's own manual
 *  discount): only the bill-level discounts still to come off those
 *  nets. Including the manual line discounts here takes them twice
 *  (once in the line net, once in the allocation), understating
 *  both the tax and the payable. */
export function billLevelDiscountPaisa(args: {
  billDiscountPaisa: number;
  schemeDiscountPaisa: number;
  customerDiscountPaisa: number;
  couponDiscountPaisa: number;
  loyaltyRedeemPaisa: number;
}): number {
  return (
    Math.max(Math.trunc(args.billDiscountPaisa), 0) +
    Math.max(Math.trunc(args.schemeDiscountPaisa), 0) +
    Math.max(Math.trunc(args.customerDiscountPaisa), 0) +
    Math.max(Math.trunc(args.couponDiscountPaisa), 0) +
    Math.max(Math.trunc(args.loyaltyRedeemPaisa), 0)
  );
}

export interface RetailTaxResult {
  tax_paisa: number;
  /** Per-line tax in paisa, aligned with the input lines. */
  line_tax_paisa: number[];
  /** What the customer pays: subtotal − discount (+ tax if exclusive). */
  payable_paisa: number;
}

/** Allocate an integer-paisa discount across line totals pro-rata,
 *  largest remainder — the parts sum exactly to the discount. */
export function allocateDiscountPaisa(
  lineTotalsPaisa: readonly number[],
  discountPaisa: number,
): number[] {
  const subtotal = lineTotalsPaisa.reduce((a, b) => a + b, 0);
  const discount = Math.min(Math.max(Math.trunc(discountPaisa), 0), Math.max(subtotal, 0));
  if (discount === 0 || subtotal <= 0) return lineTotalsPaisa.map(() => 0);
  const exact = lineTotalsPaisa.map((t) => (t * discount) / subtotal);
  const parts = exact.map((v) => Math.floor(v));
  let remainder = discount - parts.reduce((a, b) => a + b, 0);
  const order = exact
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac);
  for (const { i } of order) {
    if (remainder <= 0) break;
    parts[i] += 1;
    remainder -= 1;
  }
  return parts;
}

/** Allocate bill-level discounts to the lines they may touch.
 *  Exact per-line scheme savings stay on their own line. Restricted
 *  discounts (bill, customer and coupon) skip not-for-discount
 *  lines. Whole-bill discount (loyalty redemption) may touch every
 *  line. Any restricted excess that cannot fit on eligible lines
 *  is allocated over what remains so the allocation still sums to
 *  the discount used for the payable. */
export function allocateBillLevelDiscountPaisa(args: {
  lineTotalsPaisa: readonly number[];
  discountable?: readonly boolean[];
  exactLineDiscountsPaisa?: readonly number[];
  restrictedDiscountPaisa: number;
  wholeBillDiscountPaisa: number;
}): number[] {
  const totals = args.lineTotalsPaisa.map((total) =>
    Math.max(Math.trunc(total), 0),
  );
  const allocations = totals.map((total, i) =>
    Math.min(
      Math.max(Math.trunc(args.exactLineDiscountsPaisa?.[i] ?? 0), 0),
      total,
    ),
  );
  const addAllocations = (parts: readonly number[]) => {
    for (let i = 0; i < allocations.length; i++) {
      allocations[i] += parts[i] ?? 0;
    }
  };
  const remaining = () =>
    totals.map((total, i) => Math.max(total - allocations[i], 0));

  const restricted = Math.max(Math.trunc(args.restrictedDiscountPaisa), 0);
  if (restricted > 0) {
    const eligibleRemaining = remaining().map((amount, i) =>
      args.discountable?.[i] === false ? 0 : amount,
    );
    const restrictedParts = allocateDiscountPaisa(
      eligibleRemaining,
      restricted,
    );
    addAllocations(restrictedParts);
    const excess =
      restricted - restrictedParts.reduce((sum, part) => sum + part, 0);
    if (excess > 0) {
      addAllocations(allocateDiscountPaisa(remaining(), excess));
    }
  }

  const wholeBill = Math.max(Math.trunc(args.wholeBillDiscountPaisa), 0);
  if (wholeBill > 0) {
    addAllocations(allocateDiscountPaisa(remaining(), wholeBill));
  }
  return allocations;
}

export function computeRetailTax(args: {
  lineTotalsPaisa: readonly number[];
  discountPaisa: number;
  ratePercent: number;
  inclusive: boolean;
  enabled: boolean;
  /** (170, Candela C2) Per-line rate override, aligned with the
   *  lines: a number replaces the tenant rate for that line, null
   *  keeps it, 0 exempts the line. Absent = the tenant rate on
   *  every line, exactly as before. */
  lineRatesPercent?: readonly (number | null)[];
  /** (170, Candela C2) Per-line FIXED tax (value mode), aligned
   *  with the lines: a fixed paisa amount for the whole bill line,
   *  replacing the percent computation for that line. Exclusive
   *  bills add it to the payable; inclusive bills report it as the
   *  tax already inside the price. */
  lineFixedTaxPaisa?: readonly (number | null)[];
  /** Exact discount allocation per line, aligned with the lines.
   *  When supplied, tax is charged on each line after its own
   *  allocation instead of spreading the whole discount pro-rata
   *  across lines the discount may not touch. */
  discountAllocationsPaisa?: readonly number[];
}): RetailTaxResult {
  const subtotal = args.lineTotalsPaisa.reduce((a, b) => a + b, 0);
  const discount = Math.min(Math.max(Math.trunc(args.discountPaisa), 0), Math.max(subtotal, 0));
  const due = subtotal - discount;
  const zeros = args.lineTotalsPaisa.map(() => 0);
  if (!args.enabled) {
    return { tax_paisa: 0, line_tax_paisa: zeros, payable_paisa: due };
  }
  const allocations = args.discountAllocationsPaisa
    ? args.lineTotalsPaisa.map((total, i) =>
        Math.min(
          Math.max(Math.trunc(args.discountAllocationsPaisa?.[i] ?? 0), 0),
          Math.max(total, 0),
        ),
      )
    : allocateDiscountPaisa(args.lineTotalsPaisa, discount);
  const lineTax = args.lineTotalsPaisa.map((total, i) => {
    const taxable = Math.max(total - allocations[i], 0);
    const fixed = args.lineFixedTaxPaisa?.[i] ?? null;
    if (fixed !== null && Number.isFinite(fixed)) {
      // A fixed-value line carries no percent tax at all — the
      // value IS the tax. A line with nothing taxable (free, or
      // fully discounted) carries no tax.
      return taxable > 0 ? Math.max(Math.round(fixed), 0) : 0;
    }
    const rate = args.lineRatesPercent?.[i] ?? null;
    const ratePercent = rate !== null && Number.isFinite(rate) ? rate : args.ratePercent;
    if (!(ratePercent > 0)) return 0;
    const raw = args.inclusive
      ? (taxable * ratePercent) / (100 + ratePercent)
      : (taxable * ratePercent) / 100;
    return Math.round(raw);
  });
  const tax = lineTax.reduce((a, b) => a + b, 0);
  return {
    tax_paisa: tax,
    line_tax_paisa: lineTax,
    payable_paisa: args.inclusive ? due : due + tax,
  };
}

// ---------------------------------------------------------------------------
// Sales-tax report shaping (i3) — pure aggregation of stored sale
// tax rows, per tax rate, labelled by the tenant's tax authority.
// A tax RETURN is filed from stored figures only; nothing here
// recomputes tax from settings.
// ---------------------------------------------------------------------------

export interface TaxSaleRow {
  tax_rate_percent: number | string;
  tax_authority: string;
  /** Taxable sales for the row: the amount the tax was charged on
   *  (total − tax for exclusive sales; the tax-bearing total for
   *  inclusive sales — the store passes the stored figures). */
  taxable_paisa: number | string;
  tax_paisa: number | string;
}

export interface TaxReportGroup {
  tax_rate_percent: number;
  tax_authority: string;
  taxable_paisa: number;
  tax_paisa: number;
  bills: number;
}

export function summarizeTaxReport(rows: readonly TaxSaleRow[]): {
  groups: TaxReportGroup[];
  total_taxable_paisa: number;
  total_tax_paisa: number;
} {
  const byKey = new Map<string, TaxReportGroup>();
  for (const r of rows) {
    const rate = Number(r.tax_rate_percent) || 0;
    const key = `${r.tax_authority}|${rate}`;
    const g = byKey.get(key) ?? {
      tax_rate_percent: rate,
      tax_authority: r.tax_authority,
      taxable_paisa: 0,
      tax_paisa: 0,
      bills: 0,
    };
    g.taxable_paisa += Number(r.taxable_paisa) || 0;
    g.tax_paisa += Number(r.tax_paisa) || 0;
    g.bills += 1;
    byKey.set(key, g);
  }
  const groups = [...byKey.values()].sort(
    (a, b) => a.tax_authority.localeCompare(b.tax_authority) || a.tax_rate_percent - b.tax_rate_percent,
  );
  return {
    groups,
    total_taxable_paisa: groups.reduce((a, g) => a + g.taxable_paisa, 0),
    total_tax_paisa: groups.reduce((a, g) => a + g.tax_paisa, 0),
  };
}
