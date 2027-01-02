// Retail Counter — "Classic" entry resolution (Nov 2026).
//
// Pure helpers for the Classic entry row, shared by the view and its
// tests. The matching rules mirror the counter's own addByCode
// (CounterApp) exactly, so the preview and the add can never
// disagree: an exact barcode / pack-unit barcode / SKU resolves to
// the same product both places. Name matching is the entry field's
// own lookup (≥2 chars, top 8) — it never opens a catalog; the
// bill grid still starts empty and fills only from scan / entry /
// a name pick.
import {
  codeLookupCandidates,
  filterRetailProductSearch,
} from "./retail-product-search.ts";

export interface EntryProductLike {
  barcode?: string | null;
  sku?: string | null;
  name: string;
  units?: readonly { barcode?: string | null; unit_name?: string | null }[];
  /** (171, Candela C3) Alternate barcodes — they scan and match
   *  in name lookup exactly like the primary barcode. */
  altBarcodes?: readonly string[];
}

/** Exact-code match with the code that actually resolved:
 *  product barcode, then a pack-unit barcode, then an alternate
 *  barcode, then the SKU as the Item ID. Barcode matches win
 *  globally — the same order as CounterApp's addByCode.
 *  (Owner Jan 2, 2027) The shared scan candidates run in order —
 *  the full typed code first, then its digits-only fallback for
 *  a letter-prefixed box barcode (FN368463427505 ->
 *  368463427505). The matched candidate rides along so the
 *  caller adds by the code that resolved: a pack-unit digits hit
 *  adds the PACK, exactly as a typed pack barcode does. */
export function findExactEntryMatch<T extends EntryProductLike>(
  products: readonly T[],
  codeRaw: string,
): { product: T; code: string } | null {
  for (const code of codeLookupCandidates(codeRaw)) {
    for (const p of products) {
      if (p.barcode === code) return { product: p, code };
    }
    for (const p of products) {
      if ((p.units ?? []).some((u) => u.barcode === code)) {
        return { product: p, code };
      }
    }
    for (const p of products) {
      if ((p.altBarcodes ?? []).includes(code)) return { product: p, code };
    }
    for (const p of products) {
      if (p.sku === code) return { product: p, code };
    }
  }
  return null;
}

/** Exact-code match: see findExactEntryMatch. */
export function findExactEntryProduct<T extends EntryProductLike>(
  products: readonly T[],
  codeRaw: string,
): T | null {
  return findExactEntryMatch(products, codeRaw)?.product ?? null;
}

/** Entry lookup: ≥2 chars. Digits match SKU/barcode/alternate/unit
 *  codes by exact-or-prefix only; text matches names by substring
 *  and codes by prefix. Best 8 first. An exact code match is NOT
 *  a name result — the caller checks exact first. */
export function findNameEntryProducts<T extends EntryProductLike>(
  products: readonly T[],
  queryRaw: string,
  limit = 8,
): T[] {
  const q = queryRaw.trim().toLowerCase();
  if (q.length < 2) return [];
  // (speed-2000, owner Dec 6) Early exit: the old filter walked
  // the whole catalog then sliced — at 2000 products that is
  // ~8000 lowercases per keystroke for an 8-row dropdown. The
  // first `limit` matches in catalog order are exactly what
  // filter().slice(0, limit) returned.
  // Owner Dec 23: exact barcode (100000) shows ONLY that item;
  // partial codes keep prefix suggestions, middle matches never.
  return filterRetailProductSearch(products, q).slice(0, limit);
}

/** The pack unit a typed code matched, if any. A pack barcode must
 *  add the PACK at the pack price — handing addByCode the product's
 *  own barcode instead would silently add one base unit (Classic
 *  audit, Nov 14). Base barcodes and SKUs match no unit: null. */
export function findExactEntryUnit<U extends { barcode?: string | null }>(
  products: readonly { units?: readonly U[] }[],
  codeRaw: string,
): U | null {
  const code = codeRaw.trim();
  if (!code) return null;
  for (const p of products) {
    const unit = (p.units ?? []).find((u) => u.barcode === code);
    if (unit) return unit;
  }
  return null;
}

/** The code to hand to addByCode for a resolved product — its
 *  barcode first, else its SKU. Both resolve exactly. NOTE: for a
 *  TYPED exact match, hand addByCode the typed code itself, not
 *  this — only then do pack-unit and scale barcodes resolve to
 *  their own unit/weight. This helper is for NAME picks, which
 *  carry no unit context. */
export function entryCodeFor(product: EntryProductLike): string {
  return product.barcode ?? product.sku ?? "";
}
