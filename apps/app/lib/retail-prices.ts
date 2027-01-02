// Central price control parsing (Retail POS C3) — the pure core for
// POST /api/retail/prices/bulk. No DB, no server imports, so
// lib/retail-prices.test.ts can cover it directly with node --test.
//
// Price spellings are exactly the product payload's (036): each price
// may arrive in rupees (`retailPrice`) or integer paisa
// (`retailPricePaisa`), never both — parsed by the shared
// parsePriceField from lib/retail-product-payload.ts. Cost uses the
// product payload's own pair: `costPrice` (rupees) / `costPaisa`.
//
// (owner Jan 2, 2027) An update may also carry the product's standing
// Default Discount (`defaultDiscount`, in the product payload's
// scheme units: { type: "flat_off", amountPaisa } |
// { type: "percent_off", percent }). The Price Control screen's
// discount field is blank-to-keep, so an ABSENT key is the only
// "keep" spelling: a present key must be a real discount above
// zero. An explicit null / zero is an error, never a silent clear —
// clearing a standing discount stays a Product-form act, where the
// field always states the discount on save.
//
// Scope note: the catalog is ONE per tenant (036 products carry no
// branch column) — a bulk update applies to every branch at once.
// The API response and the Price Control screen both state this.

import { isUuidValue } from "./retail-stock.ts";
import {
  MAX_PRICE_PAISA,
  parsePriceField,
} from "./retail-product-payload.ts";
import type { DefaultDiscountValue } from "./retail-schemes.ts";

export const MAX_BULK_PRICE_UPDATES = 200;

export interface BulkPriceUpdate {
  product_id: string;
  /** Only the prices the caller provided are set; the rest are null
   *  here and left untouched by the store query. */
  retail_price_paisa: number | null;
  wholesale_price_paisa: number | null;
  cost_paisa: number | null;
  /** The standing Default Discount to set, in scheme units — only
   *  when the caller provided one. Null = not provided (the Price
   *  Control screen's blank field): the product's discount scheme
   *  is left exactly as it stands. */
  default_discount: DefaultDiscountValue | null;
}

type ParsedDefaultDiscount =
  | { state: "absent" }
  | { state: "value"; value: DefaultDiscountValue }
  | { state: "error"; error: string };

/** The bulk update's optional Default Discount, in the product
 *  payload's scheme units. Absent = keep the standing discount;
 *  a present value must be a real discount above zero (a null or
 *  zero here is an error, not a clear — see the header note). */
export function parseBulkDefaultDiscount(
  body: Record<string, unknown>,
): ParsedDefaultDiscount {
  // NB: not `??` — an explicit null must not fall through to the
  // snake_case spelling and read as absent.
  const raw =
    body.defaultDiscount !== undefined
      ? body.defaultDiscount
      : body.default_discount;
  if (raw === undefined) return { state: "absent" };
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      state: "error",
      error:
        "defaultDiscount must be a discount object — omit it to keep the current default discount",
    };
  }
  const dd = raw as Record<string, unknown>;
  if (dd.type === "flat_off") {
    const amt = dd.amountPaisa ?? dd.amount_paisa;
    if (
      typeof amt !== "number" ||
      !Number.isInteger(amt) ||
      amt <= 0 ||
      amt > MAX_PRICE_PAISA
    ) {
      return {
        state: "error",
        error:
          "Default discount amount must be a valid amount above zero — omit defaultDiscount to keep the current default discount",
      };
    }
    return { state: "value", value: { type: "flat_off", amountPaisa: amt } };
  }
  if (dd.type === "percent_off") {
    const pct = dd.percent;
    if (
      typeof pct !== "number" ||
      !Number.isFinite(pct) ||
      pct <= 0 ||
      pct > 100 ||
      Math.abs(pct * 1000 - Math.round(pct * 1000)) > 1e-6
    ) {
      return {
        state: "error",
        error:
          "Default discount percent must be a number above 0 and at most 100 (up to 3 decimal places) — omit defaultDiscount to keep the current default discount",
      };
    }
    return { state: "value", value: { type: "percent_off", percent: pct } };
  }
  return {
    state: "error",
    error: "defaultDiscount type must be 'flat_off' or 'percent_off'",
  };
}

export function parseBulkPriceUpdate(
  raw: unknown,
  index: number,
): BulkPriceUpdate | { error: string } {
  const label = `Update ${index + 1}`;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: `${label}: each update must be an object` };
  }
  const body = raw as Record<string, unknown>;
  const productId = body.productId ?? body.product_id;
  if (!isUuidValue(productId)) {
    return { error: `${label}: productId is required` };
  }
  const retail = parsePriceField(
    body,
    "retailPrice",
    "retailPricePaisa",
    "Retail price",
  );
  if (retail.state === "error") return { error: `${label}: ${retail.error}` };
  const wholesale = parsePriceField(
    body,
    "wholesalePrice",
    "wholesalePricePaisa",
    "Wholesale price",
  );
  if (wholesale.state === "error") {
    return { error: `${label}: ${wholesale.error}` };
  }
  const cost = parsePriceField(body, "costPrice", "costPaisa", "Cost price");
  if (cost.state === "error") return { error: `${label}: ${cost.error}` };
  const discount = parseBulkDefaultDiscount(body);
  if (discount.state === "error") {
    return { error: `${label}: ${discount.error}` };
  }
  if (
    retail.state === "absent" &&
    wholesale.state === "absent" &&
    cost.state === "absent" &&
    discount.state === "absent"
  ) {
    return {
      error: `${label}: provide at least one of retailPrice, wholesalePrice, costPrice or defaultDiscount`,
    };
  }
  return {
    product_id: productId,
    retail_price_paisa: retail.state === "value" ? retail.paisa : null,
    wholesale_price_paisa:
      wholesale.state === "value" ? wholesale.paisa : null,
    cost_paisa: cost.state === "value" ? cost.paisa : null,
    default_discount: discount.state === "value" ? discount.value : null,
  };
}

/**
 * Parse a POST /api/retail/prices/bulk body:
 *   { updates: [{ productId, retailPrice?, wholesalePrice?, costPrice?,
 *                 defaultDiscount? }] }
 * Structural problems (no updates array, too many updates, duplicate
 * products) fail the whole request; a malformed individual update is
 * returned in place as { error } so the route can report it per item
 * alongside the successes.
 */
export function parseBulkPriceBody(
  body: Record<string, unknown>,
): { updates: (BulkPriceUpdate | { error: string })[] } | { error: string } {
  if (
    !Array.isArray(body.updates) ||
    body.updates.length === 0 ||
    body.updates.length > MAX_BULK_PRICE_UPDATES
  ) {
    return {
      error: `updates must be a non-empty array (max ${MAX_BULK_PRICE_UPDATES})`,
    };
  }
  const seen = new Set<string>();
  const updates: (BulkPriceUpdate | { error: string })[] = [];
  for (let i = 0; i < body.updates.length; i++) {
    const parsed = parseBulkPriceUpdate(body.updates[i], i);
    if (!("error" in parsed)) {
      if (seen.has(parsed.product_id)) {
        return {
          error: `Update ${i + 1}: product ${parsed.product_id} appears more than once`,
        };
      }
      seen.add(parsed.product_id);
    }
    updates.push(parsed);
  }
  return { updates };
}
