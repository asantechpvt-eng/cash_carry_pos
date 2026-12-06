// Per-branch price overrides (Phase 4, migration 168) — the pure core.
// One override is a pair of prices (integer paisa) for one branch ×
// product × sellable unit (unit NULL = the product's base unit), stored
// in retail_branch_prices. The table mirrors retail_customer_prices
// (139) in shape — but with TWO price columns, not one: a branch price
// list mirrors the central list (a retail price AND a wholesale price
// per item), so a branch may override just the retail side, just the
// wholesale side, or both. A missing side falls back to the central
// price for that side.
//
// The override fits the existing pricing model instead of adding a
// second engine: it replaces the catalog price as the line's FALLBACK
// before quantity-break tiers apply, and it sits BELOW the customer
// override in the resolution order — a negotiated customer price is a
// promise to that customer and a branch price must never break it.
// So the resolution order in the sale transaction and the counter
// preview is one line — customer override → branch override → catalog
// → tier — and a tier still breaks below a branch price exactly as it
// does below a catalog price. An override of 0 is a real price (free
// at this branch), never "no override": absence is represented by
// null / no row.
//
// Branch pricing is OFF by default (tenant_settings.
// retail_branch_pricing_enabled = false): with it off, no override is
// ever read and pricing is byte-identical to today.
//
// No DB, no server imports, so lib/retail-branch-prices.test.ts can
// cover this file directly with node --test.

import { asPaisa, rupeesToPaisa } from "./money.ts";

export interface BranchPriceOverride {
  branch_id: string;
  product_id: string;
  unit_id: string | null;
  /** Null = this side is not overridden (central price applies). */
  retail_price_paisa: number | null;
  /** Null = this side is not overridden (central price applies). */
  wholesale_price_paisa: number | null;
}

/** Map key for one override: branch + product + unit (base = "base"). */
export function branchPriceKey(
  branchId: string,
  productId: string,
  unitId: string | null,
): string {
  return `${branchId}:${productId}:${unitId ?? "base"}`;
}

export type BranchPriceMap = ReadonlyMap<
  string,
  { retail: number | null; wholesale: number | null }
>;

/** Build the lookup map the counter preview and the sale
 *  transaction share: later rows win, so a replace-style PUT can
 *  pass rows in order. */
export function buildBranchPriceMap(
  overrides: readonly BranchPriceOverride[],
): Map<string, { retail: number | null; wholesale: number | null }> {
  const map = new Map<string, { retail: number | null; wholesale: number | null }>();
  for (const o of overrides) {
    map.set(branchPriceKey(o.branch_id, o.product_id, o.unit_id), {
      retail: o.retail_price_paisa,
      wholesale: o.wholesale_price_paisa,
    });
  }
  return map;
}

export function lookupBranchPrice(
  map: BranchPriceMap | null | undefined,
  branchId: string | null | undefined,
  productId: string,
  unitId: string | null,
): { retail: number | null; wholesale: number | null } | null {
  if (!map || !branchId) return null;
  const found = map.get(branchPriceKey(branchId, productId, unitId));
  return found === undefined ? null : found;
}

/**
 * Resolve a line's fallback price with the branch override
 * applied: the override wins when present (including 0); otherwise
 * the catalog price stands. The caller then feeds the result into
 * resolveCustomerPricePaisa (customer override above this one) and
 * resolveTierAwarePrice as before — tiers apply on top.
 */
export function resolveBranchPricePaisa(args: {
  fallbackPaisa: number;
  overridePaisa: number | null;
}): number {
  return args.overridePaisa ?? args.fallbackPaisa;
}

// ---------------------------------------------------------------------------
// Request-body parsing (PUT /api/retail/branch-prices)
// ---------------------------------------------------------------------------

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export interface BranchPriceInput {
  product_id: string;
  unit_id: string | null;
  retail_price_paisa: number | null;
  wholesale_price_paisa: number | null;
}

function parsePrice(
  raw: Record<string, unknown>,
  rupeesKey: string,
  paisaKey: string,
  label: string,
): { pricePaisa: number | null } | { error: string } {
  const hasRupees = raw[rupeesKey] !== undefined && raw[rupeesKey] !== null;
  const hasPaisa = raw[paisaKey] !== undefined && raw[paisaKey] !== null;
  if (hasRupees && hasPaisa) {
    return { error: `${label}: provide either ${rupeesKey} or ${paisaKey}, not both` };
  }
  if (!hasRupees && !hasPaisa) return { pricePaisa: null };
  const pricePaisa = hasRupees ? rupeesToPaisa(raw[rupeesKey]) : asPaisa(raw[paisaKey]);
  if (pricePaisa === null) {
    return { error: `${label}: price must be a valid non-negative amount` };
  }
  return { pricePaisa };
}

/**
 * Parse an override replace body:
 *   { branchId, overrides: [{ productId, unitId?, retailPrice? | retailPricePaisa?, wholesalePrice? | wholesalePricePaisa? }] }
 * An empty overrides array is valid (it clears the branch's
 * overrides). A row must set at least one side; duplicate (product,
 * unit) pairs are an error; the unit must be a valid id when given
 * (belonging to the product is checked by the route against the
 * catalog).
 */
export function parseBranchPricesBody(
  body: Record<string, unknown>,
): { branchId: string; overrides: BranchPriceInput[] } | { error: string } {
  const branchId = body.branchId ?? body.branch_id;
  if (!isUuid(branchId)) {
    return { error: "branchId is required" };
  }
  if (!Array.isArray(body.overrides)) {
    return { error: "overrides must be an array" };
  }
  if (body.overrides.length > 500) {
    return { error: "A branch cannot have more than 500 price overrides" };
  }
  const overrides: BranchPriceInput[] = [];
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
    const retail = parsePrice(raw, "retailPrice", "retailPricePaisa", `${label} (retail)`);
    if ("error" in retail) return retail;
    const wholesale = parsePrice(raw, "wholesalePrice", "wholesalePricePaisa", `${label} (wholesale)`);
    if ("error" in wholesale) return wholesale;
    if (retail.pricePaisa === null && wholesale.pricePaisa === null) {
      return { error: `${label}: set a retail price, a wholesale price, or both` };
    }
    const key = branchPriceKey(branchId, productId, unitId);
    if (seen.has(key)) {
      return { error: `${label}: duplicate override for the same product and unit` };
    }
    seen.add(key);
    overrides.push({
      product_id: productId,
      unit_id: unitId,
      retail_price_paisa: retail.pricePaisa,
      wholesale_price_paisa: wholesale.pricePaisa,
    });
  }
  return { branchId, overrides };
}
