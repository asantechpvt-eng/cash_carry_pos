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

export interface EntryProductLike {
  barcode?: string | null;
  sku?: string | null;
  name: string;
  units?: readonly { barcode?: string | null; unit_name?: string | null }[];
  /** (171, Candela C3) Alternate barcodes — they scan and match
   *  in name lookup exactly like the primary barcode. */
  altBarcodes?: readonly string[];
}

/** Exact-code match: product barcode, then a pack-unit barcode,
 *  then an alternate barcode, then the SKU as the Item ID. Barcode
 *  matches win globally — the same order as CounterApp's addByCode. */
export function findExactEntryProduct<T extends EntryProductLike>(
  products: readonly T[],
  codeRaw: string,
): T | null {
  const code = codeRaw.trim();
  if (!code) return null;
  for (const p of products) {
    if (p.barcode === code) return p;
  }
  for (const p of products) {
    if ((p.units ?? []).some((u) => u.barcode === code)) return p;
  }
  for (const p of products) {
    if ((p.altBarcodes ?? []).includes(code)) return p;
  }
  for (const p of products) {
    if (p.sku === code) return p;
  }
  return null;
}

/** Name lookup for the entry field: ≥2 chars, matched against the
 *  name, SKU, barcode or any alternate barcode (case-insensitive),
 *  best 8 first. An exact code match is NOT a name result — the
 *  caller checks exact first. */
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
  const out: T[] = [];
  for (const p of products) {
    if (
      p.name.toLowerCase().includes(q) ||
      (p.sku ?? "").toLowerCase().includes(q) ||
      (p.barcode ?? "").toLowerCase().includes(q) ||
      (p.altBarcodes ?? []).some((b) => b.toLowerCase().includes(q)) ||
      // (Dec 14) Nested child items find by their own name /
      // barcode in the dropdown too, not only by exact code.
      (p.units ?? []).some(
        (u) =>
          (u.unit_name ?? "").toLowerCase().includes(q) ||
          (u.barcode ?? "").toLowerCase().includes(q),
      )
    ) {
      out.push(p);
      if (out.length >= limit) break;
    }
  }
  return out;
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
