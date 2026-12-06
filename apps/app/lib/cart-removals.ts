// Cart-vs-stored line diff for the CANCEL slip (paper-kitchen-print,
// spec row 4) — pure helpers, no I/O.
//
// When a change-save rewrites a sent order's cart, the lines that
// VANISH are the kitchen's danger: the kitchen holds a printed slip
// listing them and will cook them unless a CANCEL slip says not to.
// This module computes exactly that set — the stored lines with no
// counterpart in the submitted cart — plus the coarser "did the lines
// change at all" test the UPDATED slip (spec row 3) keys on.
//
// Line identity follows lib/customer-attach's doctrine: an item/deal
// line is its id (+ variant + non-deal addons); a FREE line's name is
// its identity, there being no id. A quantity change is NOT a
// removal — the line still exists; the UPDATED slip's full corrected
// order carries the new quantity. Matching is a multiset: two stored
// lines with the same identity need two submitted counterparts.

export interface StoredLineShape {
  id: string;
  itemId: string | null;
  dealId: string | null;
  /** Compared ONLY for free lines (no item/deal id): the name is the
   *  line's whole identity there. */
  freeName: string | null;
  variantId: string | null;
  qty: number;
  addons: { id: string | null; name: string; qty: number; dealComponent?: boolean }[];
}

export interface SubmittedLineShape {
  itemId: string | null;
  dealId: string | null;
  freeName: string | null;
  variantId: string | null;
  qty: number;
  addons: { id: string | null; name: string; qty: number }[];
}

function addonSignature(
  addons: { id: string | null; name: string; qty: number; dealComponent?: boolean }[],
): string {
  return addons
    .filter((a) => !a.dealComponent)
    .map((a) => `${a.id ?? `name:${a.name}`}x${a.qty}`)
    .sort()
    .join(",");
}

function lineKey(line: {
  itemId: string | null;
  dealId: string | null;
  freeName: string | null;
  variantId: string | null;
  addons: { id: string | null; name: string; qty: number; dealComponent?: boolean }[];
}): string {
  const identity =
    line.itemId ?? line.dealId ?? `free:${line.freeName ?? ""}`;
  return `${identity}|${line.variantId ?? ""}|${addonSignature(line.addons)}`;
}

/** The stored lines that have no counterpart in the submitted cart —
 *  the CANCEL slip's contents. Multiset-aware: duplicates on the
 *  stored side need duplicates on the submitted side to survive. */
export function removedStoredLines<T extends StoredLineShape>(
  stored: T[],
  submitted: SubmittedLineShape[],
): T[] {
  const available = new Map<string, number>();
  for (const line of submitted) {
    const key = lineKey(line);
    available.set(key, (available.get(key) ?? 0) + 1);
  }
  const removed: T[] = [];
  for (const line of stored) {
    const key = lineKey(line);
    const left = available.get(key) ?? 0;
    if (left > 0) {
      available.set(key, left - 1);
    } else {
      removed.push(line);
    }
  }
  return removed;
}

/** Did the LINES change at all (identity or quantity)? The UPDATED
 *  slip's trigger — charge/discount/customer-only edits return false
 *  (they change no line's identity, quantity or price snapshot, so
 *  the slip would only repeat the same paper — they earn no slip). */
export function cartLinesChanged(
  stored: StoredLineShape[],
  submitted: SubmittedLineShape[],
): boolean {
  if (stored.length !== submitted.length) return true;
  const tally = new Map<string, number>();
  for (const line of stored) {
    const key = `${lineKey(line)}#${line.qty}`;
    tally.set(key, (tally.get(key) ?? 0) + 1);
  }
  for (const line of submitted) {
    const key = `${lineKey(line)}#${line.qty}`;
    const left = tally.get(key) ?? 0;
    if (left === 0) return true;
    tally.set(key, left - 1);
  }
  return false;
}
