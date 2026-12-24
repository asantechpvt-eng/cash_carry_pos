// Supplier suggestion matching for the purchase supplier fields
// (owner Dec 24, 2026, Purchase Counter photo: "supplier name
// likhny sy nechy existing supplier ki suggestion ani chahye ta k
// select kr skyn" — typing "altaf" showed no suggestions at all).
//
// One rule, shared by every purchase supplier field (Purchase
// Counter + Add Purchase): the typed words match a supplier when
// EVERY word appears somewhere in the supplier's name, phone or
// address, in any order — the same word-wise rule the product
// name search uses. A single word matches by substring. An empty
// query lists the suppliers from the top so the field can be
// picked from without typing. Name-prefix hits rank first, then
// plain A–Z, so the closest supplier sits under the highlight.

export interface SupplierSearchLike {
  name: string;
  phone?: string | null;
  address?: string | null;
}

export function supplierSuggestionWords(queryRaw: string): string[] {
  return queryRaw
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

/** The suppliers to show under the supplier field for `queryRaw`,
 *  best first, capped at `limit`. */
export function supplierSuggestions<T extends SupplierSearchLike>(
  suppliers: readonly T[],
  queryRaw: string,
  limit = 8,
): T[] {
  const words = supplierSuggestionWords(queryRaw);
  const q = queryRaw.trim().toLowerCase();
  const matched = suppliers.filter((s) => {
    if (words.length === 0) return true;
    const hay = `${s.name} ${s.phone ?? ""} ${s.address ?? ""}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
  matched.sort((a, b) => {
    if (q) {
      const aPre = a.name.toLowerCase().startsWith(q) ? 0 : 1;
      const bPre = b.name.toLowerCase().startsWith(q) ? 0 : 1;
      if (aPre !== bPre) return aPre - bPre;
    }
    return a.name.localeCompare(b.name);
  });
  return matched.slice(0, Math.max(0, limit));
}
