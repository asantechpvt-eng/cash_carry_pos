// Retail quantity-break (tier) pricing — pure logic (056, Wave 1 b3).
// No DB, no server imports, so lib/retail-tiers.test.ts covers it with
// node --test and the counter UI, the sale store and the tier editor
// all share one rule:
//
//   When a bill line's qty reaches a tier's min_qty, the line unit
//   price becomes that tier's price. The applicable tier is the one
//   with the highest min_qty <= qty. Tiers specific to the line's
//   sellable unit are considered first; only when the unit has no
//   tier of its own do the product-wide tiers (unit_id NULL) apply.
//   For the wholesale rate, a tier whose wholesale_price_paisa is
//   NULL falls back to the normal product/unit wholesale price —
//   the caller passes that fallback in.
//
// Money is integer paisa; quantities are numeric with at most 3dp.

import { asPaisa, rupeesToPaisa } from "./money.ts";
import type { RateType } from "./retail-sale.ts";

export interface PriceTier {
  id?: string;
  product_id: string;
  unit_id: string | null;
  min_qty: number;
  retail_price_paisa: number;
  wholesale_price_paisa: number | null;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

function roundQty(qty: number): number {
  return Math.round(qty * 1000) / 1000;
}

export function isValidTierQty(value: unknown): value is number {
  if (typeof value !== "number" || !Number.isFinite(value)) return false;
  if (value <= 0 || value > 1_000_000) return false;
  return Math.abs(value * 1000 - Math.round(value * 1000)) <= 1e-6;
}

/** Sort tiers for display/resolution: by scope (unit tiers after
 *  product tiers is irrelevant — callers group), then min_qty asc. */
export function sortTiers<T extends PriceTier>(tiers: readonly T[]): T[] {
  return [...tiers].sort((a, b) => a.min_qty - b.min_qty);
}

/**
 * The tier that applies to a line: among the tiers for the line's
 * scope (unit-specific when unitId is set and that unit has tiers,
 * otherwise product-wide), the highest min_qty that is <= qty.
 * Returns null when no tier is reached.
 */
export function pickTier(
  tiers: readonly PriceTier[],
  unitId: string | null,
  qty: number,
): PriceTier | null {
  const unitTiers = unitId
    ? tiers.filter((t) => t.unit_id === unitId)
    : [];
  const scope = unitTiers.length > 0
    ? unitTiers
    : tiers.filter((t) => t.unit_id === null);
  let best: PriceTier | null = null;
  for (const tier of scope) {
    if (tier.min_qty <= qty + 1e-9) {
      if (!best || tier.min_qty > best.min_qty) best = tier;
    }
  }
  return best;
}

/** The price a tier gives for one rate. Wholesale falls back to
 *  `fallbackWholesalePaisa` when the tier's wholesale price is NULL. */
export function tierPricePaisa(
  tier: PriceTier,
  rateType: RateType,
  fallbackWholesalePaisa: number,
): number {
  if (rateType === "wholesale") {
    return tier.wholesale_price_paisa ?? fallbackWholesalePaisa;
  }
  return tier.retail_price_paisa;
}

export interface TierAwarePrice {
  unitPricePaisa: number;
  tier: PriceTier | null;
  isTierPrice: boolean;
}

/**
 * Resolve a bill line's unit price with tiers applied on top of the
 * normal product/unit resolution. `fallbackPaisa` is the price from
 * resolveUnitPricePaisa for the active rate; `fallbackWholesalePaisa`
 * is the same resolution for the wholesale rate (used only when a
 * tier's wholesale price is NULL). When tiers are disabled or no
 * tier is reached, the fallback is returned untouched.
 */
export function resolveTierAwarePrice(args: {
  fallbackPaisa: number;
  fallbackWholesalePaisa: number;
  tiers: readonly PriceTier[];
  unitId: string | null;
  qty: number;
  rateType: RateType;
  enabled: boolean;
}): TierAwarePrice {
  if (!args.enabled || args.tiers.length === 0) {
    return { unitPricePaisa: args.fallbackPaisa, tier: null, isTierPrice: false };
  }
  const tier = pickTier(args.tiers, args.unitId, args.qty);
  if (!tier) {
    return { unitPricePaisa: args.fallbackPaisa, tier: null, isTierPrice: false };
  }
  const price = tierPricePaisa(tier, args.rateType, args.fallbackWholesalePaisa);
  return { unitPricePaisa: price, tier, isTierPrice: true };
}

// ---------------------------------------------------------------------------
// Request-body parsing (PUT /api/retail/products/[id]/tiers)
// ---------------------------------------------------------------------------

export interface TierInput {
  unit_id: string | null;
  min_qty: number;
  retail_price_paisa: number;
  wholesale_price_paisa: number | null;
}

function parsePrice(
  raw: Record<string, unknown>,
  rupeesKey: string,
  paisaKey: string,
  label: string,
  required: boolean,
): { value: number | null } | { error: string } {
  const hasRupees = raw[rupeesKey] !== undefined && raw[rupeesKey] !== null;
  const hasPaisa = raw[paisaKey] !== undefined && raw[paisaKey] !== null;
  if (hasRupees && hasPaisa) {
    return { error: `${label}: provide either ${rupeesKey} or ${paisaKey}, not both` };
  }
  if (!hasRupees && !hasPaisa) {
    return required ? { error: `${label} is required` } : { value: null };
  }
  const paisa = hasRupees ? rupeesToPaisa(raw[rupeesKey]) : asPaisa(raw[paisaKey]);
  if (paisa === null) return { error: `${label} must be a valid non-negative amount` };
  return { value: paisa };
}

/**
 * Parse a tier replace body: { tiers: [{ unitId?, minQty,
 * retailPricePaisa|retailPrice, wholesalePricePaisa?|wholesalePrice? }] }.
 * An empty tiers array is valid (it clears the product's tiers).
 * Duplicate (unit, min_qty) pairs and unsorted input are handled:
 * duplicates are an error, output is sorted by min_qty.
 */
export function parseTiersBody(
  body: Record<string, unknown>,
  validUnitIds?: ReadonlySet<string>,
): { tiers: TierInput[] } | { error: string } {
  if (!Array.isArray(body.tiers)) return { error: "tiers must be an array" };
  if (body.tiers.length > 50) return { error: "A product cannot have more than 50 price tiers" };
  const tiers: TierInput[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < body.tiers.length; i++) {
    const raw = body.tiers[i] as Record<string, unknown>;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { error: `Tier ${i + 1}: each tier must be an object` };
    }
    let unit_id: string | null = null;
    const rawUnit = raw.unitId ?? raw.unit_id;
    if (rawUnit !== undefined && rawUnit !== null && rawUnit !== "") {
      if (!isUuid(rawUnit)) return { error: `Tier ${i + 1}: unitId must be a valid id` };
      if (validUnitIds && !validUnitIds.has(rawUnit)) {
        return { error: `Tier ${i + 1}: unitId does not belong to this product` };
      }
      unit_id = rawUnit;
    }
    const minQty = raw.minQty ?? raw.min_qty;
    if (!isValidTierQty(minQty)) {
      return { error: `Tier ${i + 1}: minQty must be above 0 (up to 3 decimals)` };
    }
    const retail = parsePrice(raw, "retailPrice", "retailPricePaisa", `Tier ${i + 1}: retail price`, true);
    if ("error" in retail) return { error: retail.error };
    const wholesale = parsePrice(raw, "wholesalePrice", "wholesalePricePaisa", `Tier ${i + 1}: wholesale price`, false);
    if ("error" in wholesale) return { error: wholesale.error };
    const key = `${unit_id ?? "product"}:${minQty}`;
    if (seen.has(key)) {
      return { error: `Tier ${i + 1}: duplicate tier for the same unit and quantity` };
    }
    seen.add(key);
    tiers.push({
      unit_id,
      min_qty: minQty as number,
      retail_price_paisa: retail.value as number,
      wholesale_price_paisa: wholesale.value,
    });
  }
  tiers.sort((a, b) => a.min_qty - b.min_qty);
  return { tiers };
}

export { roundQty as roundTierQty };
