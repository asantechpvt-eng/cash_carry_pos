// In-cart menu signal (owner order, Oct 22 2026 — live on the
// Desi till: "item jo add ho raha h uska card ya list py pta to
// chly k ye ye item select huy hn or kitni br huy"): every till
// menu marks the items already in the current bill and how many
// — a ring + "×N" badge — so the cashier reads the menu itself
// instead of cross-checking the side panel.
//
// This module is the ONE aggregation behind that signal. A
// surface's cart lines fold into a per-item quantity map; the
// menu (cards and list rows alike) looks each item up in it.
// The semantics are deliberate:
//
//   - quantities AGGREGATE across the item's lines: a plain line
//     and a variant line of the same item are the same dish on
//     the menu, so 1 + 2 reads "×3" (the panel keeps the
//     per-line detail — variants and add-ons stay separate
//     there);
//   - DEAL lines never count: a deal is its own menu tile, not
//     the item it happens to contain;
//   - lines with no item (free lines, deals) are skipped;
//   - the key is the item's ID, never its name: two distinct
//     menu entries that share a printed name badge separately.
//
// Pure — no state, no fetching. TillApp folds its cart once per
// render and hands the same map to every menu it renders (the
// standard till's shared ItemCard and the Desi till alike), and
// the waiter app folds its round cart the same way.

/** The cart-line shape the aggregation reads. Every surface's
 *  own line type satisfies it (TillApp's CartLine, the waiter's
 *  round lines): the item the line sells, the deal it belongs
 *  to if it is one, and its quantity. */
export interface InCartLine {
  itemId: string | null;
  dealId?: string | null;
  qty: number;
}

/** Total in-cart quantity per menu item id. An item absent from
 *  the map is not in the bill — callers render no badge for it. */
export function cartQtyByItemId(
  lines: readonly InCartLine[],
): Map<string, number> {
  const map = new Map<string, number>();
  for (const l of lines) {
    if (l.itemId && !l.dealId) {
      map.set(l.itemId, (map.get(l.itemId) ?? 0) + l.qty);
    }
  }
  return map;
}
