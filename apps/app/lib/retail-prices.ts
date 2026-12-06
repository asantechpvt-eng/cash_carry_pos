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
// Scope note: the catalog is ONE per tenant (036 products carry no
// branch column) — a bulk update applies to every branch at once.
// The API response and the Price Control screen both state this.

import { isUuidValue } from "./retail-stock.ts";
import { parsePriceField } from "./retail-product-payload.ts";

export const MAX_BULK_PRICE_UPDATES = 200;

export interface BulkPriceUpdate {
  product_id: string;
  /** Only the prices the caller provided are set; the rest are null
   *  here and left untouched by the store query. */
  retail_price_paisa: number | null;
  wholesale_price_paisa: number | null;
  cost_paisa: number | null;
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
  if (
    retail.state === "absent" &&
    wholesale.state === "absent" &&
    cost.state === "absent"
  ) {
    return {
      error: `${label}: provide at least one of retailPrice, wholesalePrice or costPrice`,
    };
  }
  return {
    product_id: productId,
    retail_price_paisa: retail.state === "value" ? retail.paisa : null,
    wholesale_price_paisa:
      wholesale.state === "value" ? wholesale.paisa : null,
    cost_paisa: cost.state === "value" ? cost.paisa : null,
  };
}

/**
 * Parse a POST /api/retail/prices/bulk body:
 *   { updates: [{ productId, retailPrice?, wholesalePrice?, costPrice? }] }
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
