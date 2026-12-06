// Easy day-close figures (owner Dec 3 ~18:40: "day close ko thora
// or easy bnao ... day close wala itna smj ni lg raha").
//
// The day-close screen's top summary reads top→bottom with NO
// mental arithmetic: today's sale, how it was paid, returns,
// money received, expenses — and ONE final line, "Cash you should
// have": the cash that must be in the drawer.
//
//   Cash you should have =
//       opening float
//     + cash sale            (already net of cash refunds — the
//                             day-close cash bucket)
//     + money received       (customer khata payments taken today)
//     − expenses today       (cash paid out of the drawer)
//     − safe drops           (cash moved to the safe)
//
// Bank deposits do NOT reduce it — same rule as the stored cash
// count (lib/retail-cash-counts-store.ts): a deposit is what you
// do with the counted cash at close, shown separately.
//
// Every part is also shown as its own line above the final line,
// so the cashier only reads — never calculates.

export interface EasyCashInputs {
  /** Opening float recorded for the day (0 when none). */
  floatPaisa: number;
  /** Cash sale for the day, net of cash refunds (the day-close
   * cash bucket). */
  cashSalePaisa: number;
  /** Customer payments received today (khata payments). */
  moneyReceivedPaisa: number;
  /** Expenses recorded today. */
  expensesPaisa: number;
  /** Safe drops recorded today. */
  safeDropsPaisa: number;
}

/** The cash that must be in the drawer right now. */
export function cashYouShouldHavePaisa(inputs: EasyCashInputs): number {
  return (
    inputs.floatPaisa +
    inputs.cashSalePaisa +
    inputs.moneyReceivedPaisa -
    inputs.expensesPaisa -
    inputs.safeDropsPaisa
  );
}

export type CashDifferenceKind = "match" | "short" | "extra";

export interface CashDifference {
  kind: CashDifferenceKind;
  /** Absolute difference in paisa (0 on a match). */
  diffPaisa: number;
}

/** Counted cash vs "Cash you should have", in plain words:
 * match / short (less cash than there should be) / extra. */
export function cashDifference(
  countedPaisa: number,
  shouldHavePaisa: number,
): CashDifference {
  const diff = countedPaisa - shouldHavePaisa;
  if (diff === 0) return { kind: "match", diffPaisa: 0 };
  if (diff < 0) return { kind: "short", diffPaisa: -diff };
  return { kind: "extra", diffPaisa: diff };
}
