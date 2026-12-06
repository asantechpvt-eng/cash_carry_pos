// Till item search (shared by the standard till and the Desi till —
// TillApp computes ONE visibleItems list and hands it to both).
//
// The cashier can find an item by NAME (the original behaviour) or
// by its CODE — the "#024" printed on the tile (owner order, 19 Oct
// 2026: "code k sath b product search kr skyn hum" — typing "24"
// into the till search showed an empty grid). Codes are forgiving:
// "24", "024" and "#024" all mean the item coded 024, because the
// comparison normalizes both sides (leading "#" and leading zeros
// stripped). An exact code match ranks FIRST — a cashier who types
// a code wants that exact item on top — then partial code matches,
// then name matches, each group keeping menu order.
//
// Pure functions only — client-safe, unit-tested
// (lib/item-search.test.ts). The code an item carries is derived in
// exactly one place (itemDisplayCode): TillApp builds the tiles'
// code map AND this filter from it, so the code the cashier sees is
// always the code the search matches.

export interface TillSearchItem {
  name: string;
  sku: string | null;
  category_id: string | null;
}

/** The code shown on a till tile: the item's own sku when it has
 *  one, else its 1-based menu position, zero-padded ("#024"). */
export function itemDisplayCode(sku: string | null, index: number): string {
  return sku ? `#${sku}` : `#${String(index + 1).padStart(3, "0")}`;
}

/** Canonical digit form of a code or a code query: "#024" → "24",
 *  "024" → "24", "24" → "24". Returns null when the value is not a
 *  pure (optionally "#"-prefixed) number, so name searches never
 *  take the code path. */
export function normalizeCodeDigits(value: string): string | null {
  const body = value.trim().replace(/^#+/, "");
  if (!/^\d+$/.test(body)) return null;
  return body.replace(/^0+(?=\d)/, "");
}

/** How a query matches an item's code:
 *  0 = exact code match ("24"/"024"/"#024" vs item #024),
 *  1 = partial code match (the code starts with the typed digits,
 *      or the sku contains the query — "24" also surfaces #240…),
 * -1 = no code match. */
export function codeMatchTier(
  item: TillSearchItem,
  index: number,
  rawQuery: string,
): 0 | 1 | -1 {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return -1;
  const qBody = q.replace(/^#+/, "");
  const qDigits = normalizeCodeDigits(q);
  const body = itemDisplayCode(item.sku, index).slice(1).toLowerCase();
  const bodyDigits = normalizeCodeDigits(body);
  if (
    (qDigits !== null && bodyDigits !== null && qDigits === bodyDigits) ||
    body === qBody
  ) {
    return 0;
  }
  if (
    (qDigits !== null && bodyDigits !== null && bodyDigits.startsWith(qDigits)) ||
    (qBody !== "" && body.startsWith(qBody)) ||
    (item.sku !== null && item.sku.toLowerCase().includes(q))
  ) {
    return 1;
  }
  return -1;
}

/** The till's visible items: the category filter first (unchanged
 *  semantics), then — when a search is typed — name OR code matches,
 *  ranked exact-code → partial-code → name. With no search the menu
 *  order is returned untouched. `index` for code derivation is the
 *  item's position in the FULL items list, matching the code map
 *  TillApp renders on the tiles. */
export function filterTillItems<T extends TillSearchItem>(
  items: readonly T[],
  opts: { categoryFilter: string; search: string },
): T[] {
  const inCategory = items
    .map((item, index) => ({ item, index }))
    .filter(
      ({ item }) =>
        opts.categoryFilter === "all" || item.category_id === opts.categoryFilter,
    );
  const q = opts.search.trim().toLowerCase();
  if (!q) return inCategory.map(({ item }) => item);
  const scored: { item: T; tier: number }[] = [];
  for (const { item, index } of inCategory) {
    const tier = codeMatchTier(item, index, opts.search);
    if (tier >= 0) scored.push({ item, tier });
    else if (item.name.toLowerCase().includes(q)) scored.push({ item, tier: 2 });
  }
  // Array.prototype.sort is stable: menu order survives within a tier.
  scored.sort((a, b) => a.tier - b.tier);
  return scored.map(({ item }) => item);
}
