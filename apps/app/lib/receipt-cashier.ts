/**
 * Receipt cashier rule (owner order, Oct 25 2026 — "apny hisb sy"
 * mandate: "iski correct logic ap bhtr janty ho ap apny hisb sy
 * perfect kr do").
 *
 * The Cashier on a receipt is the person who TOOK the payment —
 * the created_by of the FIRST payment row (payments are ordered by
 * created_at; the pay route, the offline sync and the self-order
 * confirm all stamp created_by = the paying actor's session user).
 * The order's creator is NEVER the cashier: a waiter-created
 * order's receipt must not read "Cashier: <waiter>".
 *
 * An unpaid order has no cashier yet, and a payer whose user row
 * is gone resolves to null — the renderers hide the Cashier line
 * entirely rather than print a wrong name or a blank.
 */
export function resolvePayerId(
  payments: readonly { created_by?: unknown }[] | null | undefined,
): string | null {
  const first = payments?.[0];
  const id = first?.created_by;
  return typeof id === "string" && id.length > 0 ? id : null;
}
