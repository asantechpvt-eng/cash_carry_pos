// Offline sale cashier/counter guard (audit fix B, Dec 18,
// 2026). An offline bill belongs to the till that punched it.
// The push route used to trust the payload cashier id without
// checking it against the payload counter, and an unknown
// counter silently landed as the pinned (owner) sync user with
// the counter's drawer — cashier hisaab in one drawer, bill in
// another. Same rule as the live queued-bill drain (C7): the
// stamped cashier's till must match the bill's counter, else
// the bill parks permanent with its reason, never lands in
// the wrong drawer. Pure — the route does the lookups.

export interface OfflineSaleCashierDecision {
  cashierId?: string;
  error?: string;
  status?: number;
}

export function resolveOfflineSaleCashier(args: {
  /** Counter stamped on the offline bill (1..99). */
  counterNo: number;
  /** The payload cashier, when that user exists on live. */
  stampedCashier: {
    id: string;
    fullName?: string | null;
    tillCounterNo: number | null;
  } | null;
  /** The live user holding this counter's till identity. */
  tillUser: { id: string } | null;
}): OfflineSaleCashierDecision {
  const { counterNo, stampedCashier, tillUser } = args;
  if (stampedCashier) {
    // C7 parity: a stamped cashier whose till identity is not
    // assigned yet (null) may still drain their own bill; a
    // DIFFERENT assigned till means the stamp and the counter
    // disagree — park, never guess which drawer owns it.
    if (
      stampedCashier.tillCounterNo !== null &&
      stampedCashier.tillCounterNo !== counterNo
    ) {
      const who = stampedCashier.fullName?.trim() || "The stamped cashier";
      return {
        error:
          `This offline bill was punched on Counter ${counterNo} but ` +
          `${who} now holds Counter ${stampedCashier.tillCounterNo} — ` +
          `bill parked for checking, it has not landed in any drawer`,
        status: 422,
      };
    }
    return { cashierId: stampedCashier.id };
  }
  if (tillUser) return { cashierId: tillUser.id };
  // Unknown counter: no stamped cashier on live and nobody
  // holds this till. Never fall back to the pinned sync
  // (owner) user — that put a counter bill in the owner's
  // cashier hisaab with the counter's drawer.
  return {
    error:
      `This offline bill is stamped Counter ${counterNo}, but no user ` +
      `on the live server holds that till — bill parked for checking, ` +
      `it has not landed in any drawer`,
    status: 422,
  };
}
