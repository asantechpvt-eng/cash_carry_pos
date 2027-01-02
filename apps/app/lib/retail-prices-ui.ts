// Product Price screen logic (Retail POS C3) — the pure core for
// /retail/prices: the Default Discount field, the cost + margin %
// method, the raise / lower by % method, round-figure rounding,
// the below-cost warning and the bulk plan → update bodies the
// one-click Update posts to /api/retail/prices/bulk. No React, no
// fetch, so lib/retail-prices-ui.test.ts covers it directly.
//
// Money maths is integer paisa throughout. A percent rides as a
// plain number with up to 2 decimals and is applied in basis
// points (percent × 100), rounding half up to the nearest paisa —
// the same figure every time, on the screen and in the tests.

import { formatPaisa, paisaToRupeesInput, rupeesToPaisa } from "./money.ts";
import type { DefaultDiscountValue } from "./retail-schemes.ts";
import { defaultDiscountValueFromPayload } from "./retail-schemes.ts";

/** Round half up (prices are never negative here). */
function roundHalfUp(x: number): number {
  return Math.floor(x + 0.5);
}

/** A percent number with at most 2 decimals, or null. */
function percentNumber(raw: string): number | null {
  const t = raw.trim();
  if (t === "") return null;
  const n = Number(t);
  if (!Number.isFinite(n)) return null;
  if (Math.abs(n * 100 - Math.round(n * 100)) > 1e-6) return null;
  return n;
}

// ---------------------------------------------------------------------------
// Default Discount field — the same field the Products form carries
// (type Rs / % + value, backed by the product's discount scheme).
// On THIS screen the field states one of three things (owner
// Jan 2, 2027): blank KEEPS the standing discount, a value above
// zero SETS it, and 0 REMOVES it (the product ends with no default
// discount at all). Before this, 0 was an error here and clearing
// was only possible from the Product form.
// ---------------------------------------------------------------------------

export function parseDiscountField(
  type: "flat" | "percent",
  raw: string,
): { value: DefaultDiscountValue | null; clear: boolean } | { error: string } {
  const t = raw.trim();
  if (t === "") return { value: null, clear: false };
  if (type === "flat") {
    const paisa = rupeesToPaisa(t);
    if (paisa === null) {
      return {
        error:
          "Default discount must be a valid amount — above zero to set it, 0 to remove the discount, or blank to keep the current discount.",
      };
    }
    if (paisa === 0) return { value: null, clear: true };
    return { value: { type: "flat_off", amountPaisa: paisa }, clear: false };
  }
  const n = Number(t);
  if (Number.isFinite(n) && n === 0) return { value: null, clear: true };
  if (
    !Number.isFinite(n) ||
    n < 0 ||
    n > 100 ||
    Math.abs(n * 1000 - Math.round(n * 1000)) > 1e-6
  ) {
    return {
      error:
        "Default discount must be a percent above 0 and at most 100 (up to 3 decimals) — 0 removes the discount, or blank keeps the current discount.",
    };
  }
  return { value: { type: "percent_off", percent: n }, clear: false };
}

/** What the bulk form's discount field asks for: null = keep the
 *  standing discount (blank field), "clear" = remove it (the
 *  field's 0), a value = set that discount. */
export type DiscountPlanValue = DefaultDiscountValue | null | "clear";

/** "Rs 5 off" / "10% off" / "None" — how a standing discount reads
 *  next to a price, on the form's current-values line and in the
 *  product rows. */
export function formatDefaultDiscount(
  value: DefaultDiscountValue | null | undefined,
): string {
  if (!value) return "None";
  return value.type === "flat_off"
    ? `${formatPaisa(value.amountPaisa)} off`
    : `${value.percent}% off`;
}

/** The discount type + input text a row editor opens with, from
 *  the catalog payload's default_discount shape. */
export function discountFieldState(
  payload:
    | { type: "flat_off"; amount_paisa: number }
    | { type: "percent_off"; percent: number }
    | null
    | undefined,
): { type: "flat" | "percent"; raw: string } {
  const value = defaultDiscountValueFromPayload(payload);
  if (!value) return { type: "flat", raw: "" };
  return value.type === "flat_off"
    ? { type: "flat", raw: paisaToRupeesInput(value.amountPaisa) }
    : { type: "percent", raw: String(value.percent) };
}

export function sameDiscount(
  a: DefaultDiscountValue | null,
  b: DefaultDiscountValue | null,
): boolean {
  if (a === null || b === null) return a === b;
  if (a.type !== b.type) return false;
  return a.type === "flat_off" && b.type === "flat_off"
    ? a.amountPaisa === b.amountPaisa
    : a.type === "percent_off" &&
        b.type === "percent_off" &&
        a.percent === b.percent;
}

// ---------------------------------------------------------------------------
// Price maths — margin, percent change, rounding.
// ---------------------------------------------------------------------------

/** Cost + margin %: price = cost × (1 + margin/100), in basis
 *  points so the figure is exact to the paisa (half up). A margin
 *  of −10 takes 10% off the cost; 0 returns the cost itself. */
export function priceFromMargin(costPaisa: number, marginPercent: number): number {
  const bp = Math.round(marginPercent * 100);
  return roundHalfUp((costPaisa * (10000 + bp)) / 10000);
}

/** Raise / lower a price by a signed percent: +5 adds 5%, −10
 *  takes 10% off. Same basis-point maths as the margin. */
export function priceAfterPercentChange(
  oldPaisa: number,
  changePercent: number,
): number {
  const bp = Math.round(changePercent * 100);
  return roundHalfUp((oldPaisa * (10000 + bp)) / 10000);
}

/** Round a price to the nearest Rs 5 or Rs 10 (half up) — the
 *  round-figure option for calculated prices. */
export function roundPriceToStep(paisa: number, stepRupees: 5 | 10): number {
  const step = stepRupees * 100;
  return roundHalfUp(paisa / step) * step;
}

/** The below-cost warning: a selling price under the product's
 *  cost. A price of Rs 0 is "not set", not below cost, and a cost
 *  of Rs 0 has nothing to compare against. Warning only — it
 *  never blocks an update. */
export function isBelowCost(retailPaisa: number, costPaisa: number): boolean {
  return costPaisa > 0 && retailPaisa > 0 && retailPaisa < costPaisa;
}

/** Margin field: blank = keep that price; otherwise a percent
 *  above −100 (a −100% margin would zero the price; below that it
 *  would go negative), up to 2 decimals. */
export function parseMarginField(
  raw: string,
): { value: number | null } | { error: string } {
  if (raw.trim() === "") return { value: null };
  const n = percentNumber(raw);
  if (n === null || n <= -100) {
    return {
      error:
        "Margin must be a percent above −100 (up to 2 decimals), or blank to keep the current price.",
    };
  }
  return { value: n };
}

/** Percent-change field: blank = no change; otherwise a signed
 *  percent above −100 and not 0, up to 2 decimals. */
export function parseChangeField(
  raw: string,
): { value: number | null } | { error: string } {
  if (raw.trim() === "") return { value: null };
  const n = percentNumber(raw);
  if (n === null || n <= -100 || n === 0) {
    return {
      error:
        "Enter a percent change above −100 and not 0 (e.g. 5 or −10), or leave it blank.",
    };
  }
  return { value: n };
}

// ---------------------------------------------------------------------------
// The bulk plan — what the top form will do to every selected
// product on the one Update click.
// ---------------------------------------------------------------------------

export type PriceMethod = "fixed" | "margin" | "percent";
export type RoundingStep = 0 | 5 | 10;

export interface BulkPlan {
  method: PriceMethod;
  /** fixed: typed prices (null = keep that price). */
  retailPricePaisa: number | null;
  wholesalePricePaisa: number | null;
  /** margin: per-price margin percent (null = keep that price). */
  retailMarginPercent: number | null;
  wholesaleMarginPercent: number | null;
  /** percent: the signed change and the prices it touches. */
  changePercent: number | null;
  changeRetail: boolean;
  changeWholesale: boolean;
  /** Round calculated prices (margin / percent methods only). */
  rounding: RoundingStep;
  /** The standing Default Discount write (null = keep the field's
   *  blank, "clear" = remove it, a value = set it). */
  discount: DiscountPlanValue;
}

export interface BulkPlanProduct {
  id: string;
  cost_paisa: number;
  retail_price_paisa: number;
  wholesale_price_paisa: number;
}

/** One update body for POST /api/retail/prices/bulk — only the
 *  fields the plan sets ride along; the rest keep their values.
 *  defaultDiscount absent = keep the standing discount; an object
 *  = set it; an explicit null = remove it (the wire spelling the
 *  bulk endpoint shares with the product payload). */
export interface BulkUpdateBody {
  productId: string;
  retailPricePaisa?: number;
  wholesalePricePaisa?: number;
  defaultDiscount?: DefaultDiscountValue | null;
}

function applyRounding(paisa: number, rounding: RoundingStep): number {
  return rounding === 0 ? paisa : roundPriceToStep(paisa, rounding);
}

/** The update body for one product under a plan, or null when the
 *  plan sets nothing for it. */
export function buildBulkUpdate(
  p: BulkPlanProduct,
  plan: BulkPlan,
): BulkUpdateBody | null {
  const u: BulkUpdateBody = { productId: p.id };
  if (plan.method === "fixed") {
    if (plan.retailPricePaisa !== null) u.retailPricePaisa = plan.retailPricePaisa;
    if (plan.wholesalePricePaisa !== null) {
      u.wholesalePricePaisa = plan.wholesalePricePaisa;
    }
  } else if (plan.method === "margin") {
    if (plan.retailMarginPercent !== null) {
      u.retailPricePaisa = applyRounding(
        priceFromMargin(p.cost_paisa, plan.retailMarginPercent),
        plan.rounding,
      );
    }
    if (plan.wholesaleMarginPercent !== null) {
      u.wholesalePricePaisa = applyRounding(
        priceFromMargin(p.cost_paisa, plan.wholesaleMarginPercent),
        plan.rounding,
      );
    }
  } else {
    if (plan.changePercent !== null) {
      if (plan.changeRetail) {
        u.retailPricePaisa = applyRounding(
          priceAfterPercentChange(p.retail_price_paisa, plan.changePercent),
          plan.rounding,
        );
      }
      if (plan.changeWholesale) {
        u.wholesalePricePaisa = applyRounding(
          priceAfterPercentChange(p.wholesale_price_paisa, plan.changePercent),
          plan.rounding,
        );
      }
    }
  }
  if (plan.discount === "clear") u.defaultDiscount = null;
  else if (plan.discount !== null) u.defaultDiscount = plan.discount;
  return u.retailPricePaisa === undefined &&
    u.wholesalePricePaisa === undefined &&
    u.defaultDiscount === undefined
    ? null
    : u;
}

export function buildBulkUpdates(
  products: readonly BulkPlanProduct[],
  plan: BulkPlan,
): BulkUpdateBody[] {
  const out: BulkUpdateBody[] = [];
  for (const p of products) {
    const u = buildBulkUpdate(p, plan);
    if (u) out.push(u);
  }
  return out;
}

/** The retail price a plan would give one product (its current
 *  price when the plan does not touch retail) — for the below-cost
 *  warning count before the Update click. */
export function plannedRetailPaisa(
  p: BulkPlanProduct,
  plan: BulkPlan,
): number {
  const u = buildBulkUpdate(p, plan);
  return u?.retailPricePaisa ?? p.retail_price_paisa;
}

/** Split update bodies into API-sized chunks (the bulk endpoint
 *  accepts at most 200 updates per request). */
export function chunkUpdates<T>(items: readonly T[], size = 200): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Inline row edit — one product's typed prices + discount, saved
// on Enter / the row's Save click through the same bulk endpoint.
// ---------------------------------------------------------------------------

export interface RowEditProduct extends BulkPlanProduct {
  default_discount?:
    | { type: "flat_off"; amount_paisa: number }
    | { type: "percent_off"; percent: number }
    | null;
}

export interface RowEditInput {
  retailRaw: string;
  wholesaleRaw: string;
  discountType: "flat" | "percent";
  discountRaw: string;
}

/** Build the single-product update from a row's fields. Retail and
 *  wholesale ride as typed (both are the product's prices); the
 *  discount rides only when the field states a change — blank keeps
 *  the standing discount, re-typing the same value is a no-op, a
 *  new value sets it, and 0 removes it (only when one stands). */
export function buildRowUpdate(
  p: RowEditProduct,
  input: RowEditInput,
): { update: BulkUpdateBody } | { error: string } {
  const retail = rupeesToPaisa(input.retailRaw.trim());
  if (retail === null) {
    return { error: "Retail price must be a valid amount (e.g. 250 or 250.50)." };
  }
  const wholesale = rupeesToPaisa(input.wholesaleRaw.trim());
  if (wholesale === null) {
    return { error: "Wholesale price must be a valid amount (e.g. 240 or 240.50)." };
  }
  const discount = parseDiscountField(input.discountType, input.discountRaw);
  if ("error" in discount) return { error: discount.error };
  const current = defaultDiscountValueFromPayload(p.default_discount);
  const u: BulkUpdateBody = {
    productId: p.id,
    retailPricePaisa: retail,
    wholesalePricePaisa: wholesale,
  };
  if (discount.clear) {
    if (current !== null) u.defaultDiscount = null;
  } else if (discount.value !== null && !sameDiscount(discount.value, current)) {
    u.defaultDiscount = discount.value;
  }
  return { update: u };
}
