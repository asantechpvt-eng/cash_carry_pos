// Candela C2 — product-master flag + tax rules (pure, client-safe).
// The counter preview, the checkout modal and the sale transaction
// all share exactly these rules, so a bill the counter shows is the
// bill the server stores.
//
// Flags (migration 170; defaults keep every existing product on
// today's behaviour):
//   not_for_discount     — no discount of any kind on the product:
//                         line Dis% is forced to 0 (including the
//                         near-expiry markdown), the bill discount
//                         is computed only on discountable lines,
//                         and schemes never see the product.
//   allow_price_change   — false refuses a per-line Price override.
//   allow_below_cost_sale — false refuses a sale where the line's
//                         per-base-unit price is below the product's
//                         cost (cost_paisa is per base unit; a pack
//                         unit's price is divided by its factor).
//   floating_price       — the price is set at sale time: a line
//                         without a Price override cannot complete.
//   user_price           — false ignores the attached customer's
//                         per-customer price override for the product
//                         (default true: overrides keep applying).
//   no_barcode_print     — the labels page never prints this product.
//
// Sales tax (per product, #27): mode 'inherit' (default) keeps the
// tenant GST rate; 'percent' uses the product's own rate;
// 'value' is a FIXED tax amount per bill line (not per unit —
// Candela's Value is a flat amount for the product on the bill);
// 'exempt' charges no tax on the product.

export type ProductSalesTaxMode = "inherit" | "percent" | "value" | "exempt";

export interface ProductSalesTaxInput {
  sales_tax_mode?: ProductSalesTaxMode | string | null;
  sales_tax_percent?: number | string | null;
  sales_tax_value_paisa?: number | null;
}

export interface ResolvedProductSalesTax {
  mode: ProductSalesTaxMode;
  /** Percent rate to charge on the line, or null when the tenant
   *  rate applies (inherit) — callers pass the tenant rate then. */
  ratePercent: number | null;
  /** Fixed tax paisa for the whole bill line (value mode only). */
  fixedPaisaPerLine: number | null;
}

/**
 * Resolve one product's sales-tax spec. A 'percent' mode with no
 * percent stored falls back to the tenant rate (a half-filled
 * product must never silently become tax-free); a 'value' mode
 * with no value stored charges 0.
 */
export function resolveProductSalesTax(
  product: ProductSalesTaxInput | null | undefined,
): ResolvedProductSalesTax {
  const mode = (product?.sales_tax_mode ?? "inherit") as ProductSalesTaxMode;
  if (mode === "exempt") return { mode, ratePercent: 0, fixedPaisaPerLine: null };
  if (mode === "value") {
    const v = product?.sales_tax_value_paisa;
    return {
      mode,
      ratePercent: null,
      fixedPaisaPerLine: typeof v === "number" && Number.isFinite(v) ? Math.max(Math.round(v), 0) : 0,
    };
  }
  if (mode === "percent") {
    const p = product?.sales_tax_percent;
    const n = typeof p === "number" ? p : typeof p === "string" ? Number(p) : NaN;
    if (Number.isFinite(n) && n >= 0 && n <= 100) {
      return { mode, ratePercent: n, fixedPaisaPerLine: null };
    }
    return { mode, ratePercent: null, fixedPaisaPerLine: null };
  }
  return { mode: "inherit", ratePercent: null, fixedPaisaPerLine: null };
}

// ---------------------------------------------------------------------------
// Average cost (#28) — qty-weighted cost from the product's batches.
// NULL when there is no stock on hand (nothing to average over).
// ---------------------------------------------------------------------------

export interface CostBatchInput {
  qty_on_hand: number | string;
  cost_paisa: number;
}

export function weightedAverageCostPaisa(
  batches: readonly CostBatchInput[] | null | undefined,
): number | null {
  if (!batches) return null;
  let qtyTotal = 0;
  let costTotal = 0;
  for (const b of batches) {
    const q = typeof b.qty_on_hand === "number" ? b.qty_on_hand : Number(b.qty_on_hand);
    if (!Number.isFinite(q) || q <= 0) continue;
    if (!Number.isFinite(b.cost_paisa)) continue;
    qtyTotal += q;
    costTotal += q * b.cost_paisa;
  }
  if (qtyTotal <= 0) return null;
  return Math.round(costTotal / qtyTotal);
}

// ---------------------------------------------------------------------------
// Not For Discount.
// ---------------------------------------------------------------------------

/** A Not For Discount line never carries a Dis% — the markdown
 *  included. The server forces this even for a direct API call. */
export function effectiveLineDiscountPercent(
  notForDiscount: boolean,
  discountPercent: number,
): number {
  return notForDiscount ? 0 : discountPercent;
}

export interface DiscountableLineInput {
  grossPaisa: number;
  notForDiscount: boolean;
}

/** The bill discount's base: the gross of discountable lines only.
 *  A bill with no Not For Discount line has exactly the old base —
 *  no behaviour change for any existing product. */
export function discountableGrossPaisa(
  lines: readonly DiscountableLineInput[],
): number {
  return lines
    .filter((l) => !l.notForDiscount)
    .reduce((a, l) => a + Math.max(l.grossPaisa, 0), 0);
}

/** Clamp a bill discount (already computed by the client) to what
 *  the discountable lines can carry. The counter computes with the
 *  same base, so this is a no-op for its bills and a backstop for
 *  direct API calls. */
export function clampBillDiscountPaisa(
  discountPaisa: number,
  discountableGross: number,
): number {
  return Math.min(Math.max(discountPaisa, 0), Math.max(discountableGross, 0));
}

// ---------------------------------------------------------------------------
// Below cost + floating price — completion guards.
// ---------------------------------------------------------------------------

export interface PricedLineInput {
  name: string;
  /** The line's unit price in paisa (per SOLD unit). */
  unitPricePaisa: number;
  /** Factor from the sold unit to the base unit (1 for base). */
  factorToBase: number;
  /** The product's CURRENT cost per base unit, integer paisa. */
  costPaisa: number;
  allowBelowCostSale: boolean;
}

/**
 * Lines selling below cost where the product forbids it. The
 * comparison stays in integers: price × 10000 < cost × factor×10000
 * (factor has at most 4 decimals, so factor×10000 is exact).
 * A zero price (free/scheme line) is not a below-cost sale — it is
 * a giveaway the scheme engine already approved.
 */
/** (owner Dec 15: "price cost se kam na likh saken") A TYPED
 *  price (wholesale or retail price edit) can never be below the
 *  item cost for the sold unit. Cost-equal is allowed; one paisa
 *  below is blocked. Integer comparison, factor exact to 4dp.
 *  Zero/unknown cost never blocks (nothing to compare). */
export function typedPriceBelowCost(args: {
  pricePaisa: number;
  factorToBase: number;
  costPaisa: number;
}): boolean {
  if (args.pricePaisa <= 0 || args.costPaisa <= 0) return false;
  const factorScaled = Math.round(args.factorToBase * 10000);
  if (factorScaled <= 0) return false;
  return args.pricePaisa * 10000 < args.costPaisa * factorScaled;
}

export const PRICE_BELOW_COST_ERROR =
  "Price cannot be less than the item cost.";

export function belowCostViolations(
  lines: readonly PricedLineInput[],
): string[] {
  const out: string[] = [];
  for (const l of lines) {
    if (l.allowBelowCostSale) continue;
    if (l.unitPricePaisa <= 0) continue;
    const factorScaled = Math.round(l.factorToBase * 10000);
    if (factorScaled <= 0) continue;
    if (l.unitPricePaisa * 10000 < l.costPaisa * factorScaled) {
      out.push(l.name);
    }
  }
  return out;
}

export interface FloatingLineInput {
  name: string;
  floatingPrice: boolean;
  /** Null = no price was entered at sale time. */
  priceOverridePaisa: number | null;
}

/** Floating-price lines that still have no entered price — the
 *  sale cannot complete until the cashier prices each one. */
export function floatingPriceMissing(
  lines: readonly FloatingLineInput[],
): string[] {
  return lines
    .filter((l) => l.floatingPrice && l.priceOverridePaisa === null)
    .map((l) => l.name);
}
