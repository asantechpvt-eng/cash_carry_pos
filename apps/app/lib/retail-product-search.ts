// Retail product search rule (owner Dec 23, 2026, final).
//
// A digits-only query is a BARCODE query and matches EXACTLY only:
// the full code typed/scanned shows only the item whose SKU,
// barcode, alt barcode or unit barcode EQUALS the typed code.
// Partial digit typing shows NO code suggestions at all — prefix
// suggestions (typing 100000 surfacing 100000xxx items) and
// middle-of-barcode matches are both banned by the owner ("jo
// exact likha h wohi ana chahye").
//
// A NAME query is the opposite: never exact. Name suggestions
// come from the words typed — one word matches by substring, and
// several words match when EVERY word appears somewhere in the
// product's name / brand / category / unit names, in any order
// ("sultan ghee" must surface the Sultan ghee items even when
// another word sits between them, e.g. "Sultan Banaspati Ghee").
// Code fields match by prefix on text queries so an alphanumeric
// code can still be found from its start.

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

/** The words of a name query, lower-cased. Empty for a
 *  digits-only (barcode) query and for a single-word query —
 *  word-wise name matching only kicks in on 2+ words. */
export function productSearchNameWords(queryRaw: string): string[] {
  if (isNumericProductQuery(queryRaw)) return [];
  const words = queryRaw
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  return words.length > 1 ? words : [];
}

/** SQL LIKE patterns for one product search. `contains` is null for
 *  a digits-only code query: name/brand/category must not bring
 *  back middle-of-barcode or number-in-name rows. For a digits-only
 *  query `codePrefix` carries NO wildcard on purpose: every SQL
 *  path feeds it to ILIKE, and a LIKE pattern without wildcards is
 *  an exact match — so numeric searches can only ever return the
 *  item whose code equals the typed code, never prefix rows.
 *  `nameWords` carries one `%word%` pattern per word of a
 *  multi-word name query (empty otherwise): SQL paths AND them
 *  over name/brand/category so "sultan ghee" finds the Sultan
 *  items even when the words are not side by side in the name. */
export function retailProductSearchPatterns(queryRaw: string): {
  numeric: boolean;
  contains: string | null;
  codePrefix: string;
  codeExact: string;
  nameWords: string[];
} {
  const q = escapeProductSearchLike(queryRaw);
  const numeric = isNumericProductQuery(queryRaw);
  return {
    numeric,
    contains: numeric ? null : `%${q}%`,
    codePrefix: numeric ? q : `${q}%`,
    codeExact: queryRaw.trim(),
    nameWords: numeric
      ? []
      : productSearchNameWords(queryRaw).map(
          (w) => `%${escapeProductSearchLike(w)}%`,
        ),
  };
}


/** Display name for a product card/line (owner Dec 23, 2026:
 *  imported rows whose name is literally ".." — or blank, or any
 *  punctuation-only placeholder — must never render as the name;
 *  the card falls back to the product code so the cashier can
 *  still identify the item). Real names pass through untouched. */
export function retailProductDisplayName(product: {
  name?: string | null;
  sku?: string | null;
  barcode?: string | null;
}): string {
  const name = (product.name ?? "").trim();
  if (name && /[\p{L}\p{N}]/u.test(name)) return name;
  return (product.sku ?? "").trim() || (product.barcode ?? "").trim() || "Unnamed product";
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

/** Client-side twin of the SQL rule. A digits-only query matches
 *  ONLY an exact code — no prefix suggestions while typing digits.
 *  Text queries keep prefix code matching plus name substring. */
export function matchesRetailProductSearch(
  product: RetailProductSearchLike,
  queryRaw: string,
): boolean {
  const q = queryRaw.trim().toLowerCase();
  if (!q) return true;

  if (isNumericProductQuery(q)) {
    return isExactRetailProductCode(product, q);
  }

  const codeMatches =
    startsWithQuery(product.sku, q) ||
    startsWithQuery(product.barcode, q) ||
    (product.altBarcodes ?? []).some((b) => startsWithQuery(b, q)) ||
    (product.units ?? []).some((u) => startsWithQuery(u.barcode, q));
  if (codeMatches) return true;

  // Name suggestions are never exact: a multi-word name query
  // matches when EVERY word appears somewhere across the
  // name / brand / category / unit names, in any order — so
  // "sultan ghee" surfaces "Sultan Banaspati Ghee" too, not
  // only a name holding the whole phrase side by side.
  const words = productSearchNameWords(q);
  if (words.length > 0) {
    const haystack = [
      product.name ?? "",
      product.brand ?? "",
      product.category ?? "",
      ...(product.units ?? []).map((u) => u.unit_name ?? ""),
    ]
      .join(" ")
      .toLowerCase();
    if (words.every((w) => haystack.includes(w))) return true;
  }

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

/** Suggestion filter with the exact-code rule. A digits-only query
 *  shows ONLY the items whose code exactly equals the typed code
 *  (100000 -> only the 100000 item, never 100000xxx, and nothing at
 *  all while the code is still partial). Text queries use the
 *  prefix/name rule. */
export function filterRetailProductSearch<T extends RetailProductSearchLike>(
  products: readonly T[],
  queryRaw: string,
): T[] {
  const q = queryRaw.trim();
  if (!q) return [...products];
  if (isNumericProductQuery(q)) {
    return products.filter((p) => isExactRetailProductCode(p, q));
  }
  const exact = products.filter((p) => isExactRetailProductCode(p, q));
  if (exact.length > 0) return exact;
  return products.filter((p) => matchesRetailProductSearch(p, q));
}
