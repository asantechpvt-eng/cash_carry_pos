// Retail Counter — Product List popup helpers (Dec 1, Candela
// completion T3). Pure functions behind the on-demand stock-help
// popup (Candela F1/F4/F5/F6 in one list): the catalog is fully
// client-loaded, so the list needs no new API. The popup is a
// lookup opened on demand — the Classic bill grid still starts
// empty and fills only from scan / entry / a pick here.

export interface ProductListUnitLike {
  id: string;
  unit_name: string;
  factor_to_base: number;
}

export interface ProductListProductLike {
  id: string;
  name: string;
  sku?: string | null;
  barcode?: string | null;
  brand?: string | null;
  category?: string | null;
  base_unit: string;
  stock_qty: number;
  units?: readonly ProductListUnitLike[];
  altBarcodes?: readonly string[];
}

/** Distinct non-empty categories in the loaded catalog, sorted —
 *  the popup's category filter options ("All" is the caller's
 *  own first option). */
export function productListCategories(
  products: readonly ProductListProductLike[],
): string[] {
  const seen = new Set<string>();
  for (const p of products) {
    const c = (p.category ?? "").trim();
    if (c) seen.add(c);
  }
  return [...seen].sort((a, b) => a.localeCompare(b));
}

/** The popup's filter: optional exact category + a free-text
 *  query matched (case-insensitive) against name, SKU, barcode,
 *  alternate barcodes, brand and category. An empty query lists
 *  the whole (category-filtered) catalog — browsing is the
 *  point of the popup; the bill grid is untouched either way. */
export function filterProductList<T extends ProductListProductLike>(
  products: readonly T[],
  queryRaw: string,
  category: string | null,
): T[] {
  const q = queryRaw.trim().toLowerCase();
  return products.filter((p) => {
    if (category && (p.category ?? "").trim() !== category) return false;
    if (!q) return true;
    if (p.name.toLowerCase().includes(q)) return true;
    if ((p.sku ?? "").toLowerCase().includes(q)) return true;
    if ((p.barcode ?? "").toLowerCase().includes(q)) return true;
    if ((p.brand ?? "").toLowerCase().includes(q)) return true;
    if ((p.category ?? "").toLowerCase().includes(q)) return true;
    if ((p.altBarcodes ?? []).some((b) => b.toLowerCase().includes(q))) {
      return true;
    }
    return false;
  });
}

/** The pack shown in the popup's Pack Rate / Pack Qty columns:
 *  the product's LARGEST pack unit (greatest factor to base,
 *  above 1 — the base unit itself is not a pack). Null when
 *  the product has no pack units. Every unit still shows in
 *  the cell's title — the columns carry the headline pack,
 *  the line's own unit picker (T1) does the rest. */
export function largestPackUnit<T extends ProductListUnitLike>(
  product: { units?: readonly T[] },
): T | null {
  const packs = (product.units ?? []).filter((u) => u.factor_to_base > 1);
  if (packs.length === 0) return null;
  let best = packs[0];
  for (const u of packs) {
    if (u.factor_to_base > best.factor_to_base) best = u;
  }
  return best;
}
