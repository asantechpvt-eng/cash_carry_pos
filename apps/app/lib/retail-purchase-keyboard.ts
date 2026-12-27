// Purchase keyboard flow (owner Dec 28, 2026) — the pure
// decisions behind the Purchase Counter's keyboard-first
// entry, shared by the search dropdown and the Current
// Delivery grid:
//
//   search → ArrowUp/Down move the dropdown highlight →
//   Enter adds (an exact code always wins; otherwise the
//   highlighted match) → the added row becomes the selected
//   grid row → with the search box empty, "+" / "-" raise and
//   lower the SELECTED row's quantity → ArrowUp/Down in the
//   empty search box (or in the grid) move the row selection.
//
// The component handlers are thin wrappers over these
// helpers, so the whole flow is testable without a mouse.

/** Move a highlight/selection index by one step, clamped to
 *  the list — never wraps, never leaves the range. An empty
 *  list keeps the index at 0. */
export function stepIndex(current: number, delta: 1 | -1, count: number): number {
  if (count <= 0) return 0;
  const next = current + delta;
  if (next < 0) return 0;
  if (next > count - 1) return count - 1;
  return next;
}

/** Quantity after one + / − step — the exact arithmetic the
 *  grid's + / − buttons have always used (3-decimal qty,
 *  never below 0). */
export function qtyAfterStep(qty: number, delta: 1 | -1): number {
  const stepped = Math.round((qty + delta) * 1000) / 1000;
  return delta < 0 ? Math.max(0, stepped) : stepped;
}

/** Should this keypress adjust the selected row's quantity
 *  instead of typing? Rules:
 *  - "+" / "=" step up, "-" steps down (the minus sign key;
 *    "=" is the unshifted twin of "+" on the same key).
 *  - While the cashier is TYPING a search (search box focused
 *    with text in it) the keys type normally — a product name
 *    may contain them.
 *  - While any other field (qty, cost, batch, dates) is being
 *    edited, the keys belong to that field.
 *  - Everywhere else — crucially the search box right after an
 *    add, when it sits empty — the keys drive the selected
 *    row's quantity, so the whole purchase can be keyed
 *    without ever touching the mouse.
 *  Returns +1, -1, or 0 (not a quantity keypress). */
export function qtyStepForKey(input: {
  key: string;
  searchText: string;
  targetIsSearch: boolean;
  targetIsField: boolean;
}): 1 | -1 | 0 {
  const isPlus = input.key === "+" || input.key === "=";
  const isMinus = input.key === "-" || input.key === "−";
  if (!isPlus && !isMinus) return 0;
  if (input.targetIsSearch && input.searchText.trim() !== "") return 0;
  if (!input.targetIsSearch && input.targetIsField) return 0;
  return isPlus ? 1 : -1;
}

/** Should ArrowUp/Down move the GRID selection right now?
 *  Yes when the dropdown is not showing matches (the arrows
 *  then walk the delivery rows); while matches are showing,
 *  the same keys walk the dropdown instead. */
export function arrowsTargetGrid(dropdownOpen: boolean): boolean {
  return !dropdownOpen;
}
