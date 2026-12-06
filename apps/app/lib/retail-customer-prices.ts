// Per-customer price overrides (Xona parity, Phase 2, migration
// 088) — the pure core. One override is a single price (integer
// paisa) for one customer × product × sellable unit (unit NULL =
// the product's base unit), stored in retail_customer_prices.
//
// The override fits the existing pricing model instead of adding a
// second engine: it replaces the catalog price as the line's
// FALLBACK before quantity-break tiers apply, so the resolution
// order in the sale transaction and the counter preview is one
// line — override → catalog → tier — and a tier still breaks below
// a customer price exactly as it does below a catalog price. An
// override of 0 is a real price (free for this customer), never
// "no override": absence is represented by null / no row.
//
// No DB, no server imports, so lib/retail-customer-prices.test.ts
// can cover this file directly with node --test.

import { asPaisa, rupeesToPaisa } from "./money.ts";

export interface CustomerPriceOverride {
  customer_id: string;
  product_id: string;
  unit_id: string | null;
  price_paisa: number;
}

/** Map key for one override: product + unit (base unit = "base"). */
export function customerPriceKey(
  productId: string,
  unitId: string | null,
): string {
  return `${productId}:${unitId ?? "base"}`;
}

export type CustomerPriceMap = ReadonlyMap<string, number>;

/** Build the lookup map the counter preview and the sale
 *  transaction share: later rows win, so a replace-style PUT can
 *  pass rows in order. */
export function buildCustomerPriceMap(
  overrides: readonly CustomerPriceOverride[],
): Map<string, number> {
  const map = new Map<string, number>();
  for (const o of overrides) {
    map.set(customerPriceKey(o.product_id, o.unit_id), o.price_paisa);
  }
  return map;
}

export function lookupCustomerPrice(
  map: CustomerPriceMap | null | undefined,
  productId: string,
  unitId: string | null,
): number | null {
  if (!map) return null;
  const found = map.get(customerPriceKey(productId, unitId));
  return found === undefined ? null : found;
}

/**
 * Resolve a line's fallback price with the customer override
 * applied: the override wins when present (including 0); otherwise
 * the catalog price stands. The caller then feeds the result into
 * resolveTierAwarePrice as before — tiers apply on top.
 */
export function resolveCustomerPricePaisa(args: {
  fallbackPaisa: number;
  overridePaisa: number | null;
}): number {
  return args.overridePaisa ?? args.fallbackPaisa;
}

// ---------------------------------------------------------------------------
// Request-body parsing (PUT /api/retail/customers/[id]/prices)
// ---------------------------------------------------------------------------

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export interface CustomerPriceInput {
  product_id: string;
  unit_id: string | null;
  price_paisa: number;
}

/**
 * Parse an override replace body:
 *   { overrides: [{ productId, unitId?, pricePaisa | price }] }
 * An empty overrides array is valid (it clears the customer's
 * overrides). Duplicate (product, unit) pairs are an error; the
 * unit must be a valid id when given (belonging to the product is
 * checked by the route against the catalog).
 */
export function parseCustomerPricesBody(
  body: Record<string, unknown>,
): { overrides: CustomerPriceInput[] } | { error: string } {
  if (!Array.isArray(body.overrides)) {
    return { error: "overrides must be an array" };
  }
  if (body.overrides.length > 500) {
    return { error: "A customer cannot have more than 500 price overrides" };
  }
  const overrides: CustomerPriceInput[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < body.overrides.length; i++) {
    const raw = body.overrides[i] as Record<string, unknown>;
    const label = `Override ${i + 1}`;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { error: `${label}: each override must be an object` };
    }
    const productId = raw.productId ?? raw.product_id;
    if (!isUuid(productId)) {
      return { error: `${label}: productId is required` };
    }
    let unitId: string | null = null;
    const rawUnit = raw.unitId ?? raw.unit_id;
    if (rawUnit !== undefined && rawUnit !== null && rawUnit !== "") {
      if (!isUuid(rawUnit)) {
        return { error: `${label}: unitId must be a valid id` };
      }
      unitId = rawUnit;
    }
    const hasRupees = raw.price !== undefined && raw.price !== null;
    const hasPaisa = raw.pricePaisa !== undefined && raw.pricePaisa !== null;
    if (hasRupees && hasPaisa) {
      return { error: `${label}: provide either price or pricePaisa, not both` };
    }
    if (!hasRupees && !hasPaisa) {
      return { error: `${label}: price is required` };
    }
    const pricePaisa = hasRupees ? rupeesToPaisa(raw.price) : asPaisa(raw.pricePaisa);
    if (pricePaisa === null) {
      return { error: `${label}: price must be a valid non-negative amount` };
    }
    const key = customerPriceKey(productId, unitId);
    if (seen.has(key)) {
      return { error: `${label}: duplicate override for the same product and unit` };
    }
    seen.add(key);
    overrides.push({ product_id: productId, unit_id: unitId, price_paisa: pricePaisa });
  }
  return { overrides };
}
