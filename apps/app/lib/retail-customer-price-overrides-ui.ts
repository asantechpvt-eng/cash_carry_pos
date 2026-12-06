// Per-customer price overrides — POPUP UI logic (Train C, Nov 2026).
// The API (GET/PUT /api/retail/customers/[id]/prices, lib/
// retail-customer-prices.ts) already exists; this file is the pure
// shaping the Customers directory popup builds on, so
// lib/retail-customer-price-overrides-ui.test.ts can cover it
// directly with node --test. No DB, no server imports, no fetch.
//
// POPUP CONTRACT (owner customizability rule: everything via popup
// with a shortcut method — here the per-row "Prices" button on the
// customer list opens the popup on the same screen, no navigation):
//   * The popup works on a LOCAL copy of the override list. Add,
//     inline edit and one-tap delete only change the local list;
//     nothing is written until Save PUTs the whole list (the API
//     is a wholesale replace — an empty list clears the overrides,
//     exactly like Branch Prices). Closing without saving discards.
//   * An override of 0 is a real price (free for this customer),
//     never "no override" — same rule as the API core.
//   * An override whose product has since been removed/inactivated
//     stays visible as "(removed product)" with no catalog price,
//     so the user can still delete it instead of it vanishing.

import { customerPriceKey } from "./retail-customer-prices.ts";

/** One override, as GET /api/retail/customers/[id]/prices returns it. */
export interface CustomerPriceApiOverride {
  productId: string;
  unitId: string | null;
  pricePaisa: number;
}

/** One sellable unit, as GET /api/retail/products returns it. */
export interface OverrideProductUnit {
  id: string;
  unit_name: string;
  retail_price_paisa: number | null;
}

/** One catalog product, as GET /api/retail/products returns it
 *  (only the fields the popup reads). */
export interface OverrideProduct {
  id: string;
  name: string;
  sku?: string | null;
  barcode?: string | null;
  base_unit?: string | null;
  retail_price_paisa: number;
  units: OverrideProductUnit[];
}

/** One row of the popup's override list, resolved against the
 *  catalog so the user sees what they are overriding. */
export interface OverrideDisplayRow {
  key: string;
  productId: string;
  unitId: string | null;
  productName: string;
  unitName: string;
  /** The catalog price this override replaces; null when the
   *  product is gone from the catalog (row still deletable). */
  catalogPricePaisa: number | null;
  overridePricePaisa: number;
}

/** The catalog price an override replaces: the unit's own retail
 *  price when the unit has one, else the product's base price. */
export function catalogPriceFor(
  product: OverrideProduct,
  unitId: string | null,
): number {
  if (unitId) {
    const unit = product.units.find((u) => u.id === unitId);
    if (unit?.retail_price_paisa !== null && unit?.retail_price_paisa !== undefined) {
      return unit.retail_price_paisa;
    }
  }
  return product.retail_price_paisa;
}

/** Unit picker options for one product: the base unit first, then
 *  every sellable unit in catalog order. */
export function unitOptionsFor(
  product: OverrideProduct,
): { id: string | null; label: string }[] {
  return [
    { id: null, label: `Base unit${product.base_unit ? ` (${product.base_unit})` : ""}` },
    ...product.units.map((u) => ({ id: u.id as string | null, label: u.unit_name })),
  ];
}

/**
 * Resolve the stored overrides into display rows, sorted by
 * product name then unit name. Overrides for products missing
 * from the catalog are kept (named "(removed product)") so they
 * can still be deleted from the popup.
 */
export function buildOverrideDisplayRows(
  overrides: readonly CustomerPriceApiOverride[],
  products: readonly OverrideProduct[],
): OverrideDisplayRow[] {
  const byId = new Map(products.map((p) => [p.id, p]));
  const rows: OverrideDisplayRow[] = overrides.map((o) => {
    const product = byId.get(o.productId);
    const unitName =
      product && o.unitId
        ? (product.units.find((u) => u.id === o.unitId)?.unit_name ??
          "(removed unit)")
        : "Base unit";
    return {
      key: customerPriceKey(o.productId, o.unitId),
      productId: o.productId,
      unitId: o.unitId,
      productName: product?.name ?? "(removed product)",
      unitName,
      catalogPricePaisa: product ? catalogPriceFor(product, o.unitId) : null,
      overridePricePaisa: o.pricePaisa,
    };
  });
  rows.sort((a, b) =>
    a.productName.localeCompare(b.productName) ||
    a.unitName.localeCompare(b.unitName),
  );
  return rows;
}

/**
 * Add a new override or replace the price of the existing row for
 * the same product + unit. Returns a NEW list (the popup keeps
 * its working copy immutable per edit).
 */
export function upsertOverrideRow(
  rows: readonly OverrideDisplayRow[],
  product: OverrideProduct,
  unitId: string | null,
  pricePaisa: number,
): OverrideDisplayRow[] {
  const key = customerPriceKey(product.id, unitId);
  const unitName =
    unitId
      ? (product.units.find((u) => u.id === unitId)?.unit_name ?? "(removed unit)")
      : "Base unit";
  const next: OverrideDisplayRow = {
    key,
    productId: product.id,
    unitId,
    productName: product.name,
    unitName,
    catalogPricePaisa: catalogPriceFor(product, unitId),
    overridePricePaisa: pricePaisa,
  };
  const replaced = rows.map((r) => (r.key === key ? next : r));
  if (rows.some((r) => r.key === key)) return replaced;
  return [...replaced, next].sort(
    (a, b) =>
      a.productName.localeCompare(b.productName) ||
      a.unitName.localeCompare(b.unitName),
  );
}

/** One-tap delete from the popup list (local only — Save persists). */
export function removeOverrideRow(
  rows: readonly OverrideDisplayRow[],
  key: string,
): OverrideDisplayRow[] {
  return rows.filter((r) => r.key !== key);
}

/**
 * The PUT body for the working list: the API takes the same
 * camelCase spellings the GET returns, one row per override.
 */
export function overridesPutBody(
  rows: readonly OverrideDisplayRow[],
): {
  overrides: { productId: string; unitId: string | null; pricePaisa: number }[];
} {
  return {
    overrides: rows.map((r) => ({
      productId: r.productId,
      unitId: r.unitId,
      pricePaisa: r.overridePricePaisa,
    })),
  };
}

/**
 * Product search for the popup's Add form: name / SKU / barcode,
 * case-insensitive substring. An empty query lists everything
 * (the catalog is small enough to load whole, as Branch Prices
 * and the GRN wizard already do).
 */
export function searchOverrideProducts(
  products: readonly OverrideProduct[],
  query: string,
): OverrideProduct[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...products];
  return products.filter((p) =>
    [p.name, p.sku ?? "", p.barcode ?? ""]
      .join(" ")
      .toLowerCase()
      .includes(q),
  );
}
