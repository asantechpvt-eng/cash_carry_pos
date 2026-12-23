// Retail product search rule (owner Dec 23, 2026).
//
// Typing a barcode/code must narrow from the START of the code:
// "112" shows codes beginning 112..., never a barcode that merely
// contains 112 in the middle. A digits-only query is therefore a
// code query only. Text queries keep the familiar name search
// (substring), while SKU/barcode fields still match by prefix so a
// partial code cannot surface middle matches.
//
// Owner Dec 23 (100000): once the typed code EXACTLY matches a
// barcode/SKU/alt/unit code, ONLY that item shows — prefix
// suggestions (100000xxx) disappear. Prefix suggestions remain
// only while no exact code exists yet (partial typing).

export interface RetailProductSearchLike {
  name: string;
  sku?: string | null;
  barcode?: string | null;
  brand?: string | null;
  category?: string | null;
  altBarcodes?: readonly string[];
  units?: readonly {
    unit_name?: string | null;
    barcode?: string | null;
  }[];
}

export function isNumericProductQuery(queryRaw: string): boolean {
  return /^\d+$/.test(queryRaw.trim());
}

export function escapeProductSearchLike(queryRaw: string): string {
  return queryRaw.trim().replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** SQL LIKE patterns for one product search. `contains` is null for
 *  a digits-only code query: name/brand/category must not bring
 *  back middle-of-barcode or number-in-name rows. */
export function retailProductSearchPatterns(queryRaw: string): {
  numeric: boolean;
  contains: string | null;
  codePrefix: string;
  codeExact: string;
} {
  const q = escapeProductSearchLike(queryRaw);
  const numeric = isNumericProductQuery(queryRaw);
  return {
    numeric,
    contains: numeric ? null : `%${q}%`,
    codePrefix: `${q}%`,
    codeExact: queryRaw.trim(),
  };
}


function startsWithQuery(
  value: string | null | undefined,
  q: string,
): boolean {
  return (value ?? "").trim().toLowerCase().startsWith(q);
}

function containsQuery(
  value: string | null | undefined,
  q: string,
): boolean {
  return (value ?? "").toLowerCase().includes(q);
}

/** Client-side twin of the SQL rule. Exact codes naturally match
 *  the prefix test; callers that rank exact first keep doing so. */
export function matchesRetailProductSearch(
  product: RetailProductSearchLike,
  queryRaw: string,
): boolean {
  const q = queryRaw.trim().toLowerCase();
  if (!q) return true;

  const codeMatches =
    startsWithQuery(product.sku, q) ||
    startsWithQuery(product.barcode, q) ||
    (product.altBarcodes ?? []).some((b) => startsWithQuery(b, q)) ||
    (product.units ?? []).some((u) => startsWithQuery(u.barcode, q));
  if (codeMatches) return true;
  if (isNumericProductQuery(q)) return false;

  return (
    containsQuery(product.name, q) ||
    containsQuery(product.brand, q) ||
    containsQuery(product.category, q) ||
    (product.units ?? []).some((u) => containsQuery(u.unit_name, q))
  );
}

function equalsQuery(value: string | null | undefined, q: string): boolean {
  return (value ?? "").trim().toLowerCase() === q;
}

/** True when the typed query is exactly this product's code. */
export function isExactRetailProductCode(
  product: RetailProductSearchLike,
  queryRaw: string,
): boolean {
  const q = queryRaw.trim().toLowerCase();
  if (!q) return false;
  return (
    equalsQuery(product.sku, q) ||
    equalsQuery(product.barcode, q) ||
    (product.altBarcodes ?? []).some((b) => equalsQuery(b, q)) ||
    (product.units ?? []).some((u) => equalsQuery(u.barcode, q))
  );
}

/** Suggestion filter with the exact-code rule: if any product's
 *  code exactly equals the typed query, only those exact items
 *  show (100000 -> only 100000, never 100000xxx). Otherwise the
 *  prefix/name rule applies for partial typing. */
export function filterRetailProductSearch<T extends RetailProductSearchLike>(
  products: readonly T[],
  queryRaw: string,
): T[] {
  const q = queryRaw.trim();
  if (!q) return [...products];
  const exact = products.filter((p) => isExactRetailProductCode(p, q));
  if (exact.length > 0) return exact;
  return products.filter((p) => matchesRetailProductSearch(p, q));
}
