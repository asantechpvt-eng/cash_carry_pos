// Cash short/extra hits the books — pure plan (owner order Dec 8,
// 2026 ~18:01 PKT: "Ye record hona chahye yrr hit krna chahye").
//
// A Shift Close / Cash Drawer Note variance used to be display-only:
// short cash reduced no profit and extra cash created no income.
// Now the variance hits exactly once per counter/day/branch count:
//   SHORT   -> one "Cash Shortage" expense (profit down by the short)
//   EXTRA   -> one "Cash Extra" manual-profit income (profit up)
//   BALANCED / not counted -> no entry
// The DB work lives in lib/retail-cash-variance-hit-store.ts; this
// file only decides WHAT the books should hold, so the rule is
// testable without a database and the store can compare "desired"
// against "existing" before writing anything (a re-save that
// changes nothing writes nothing).

export const CASH_SHORTAGE_CATEGORY = "Cash Shortage";
export const CASH_EXTRA_SOURCE_PREFIX = "Cash Extra";

export type CashVarianceHitPlan =
  | { kind: "none" }
  | { kind: "shortage"; amount_paisa: number }
  | { kind: "extra"; amount_paisa: number };

/** What the books should hold for one count's variance. */
export function planCashVarianceHit(
  variancePaisa: number | null | undefined,
): CashVarianceHitPlan {
  if (variancePaisa === null || variancePaisa === undefined) {
    return { kind: "none" };
  }
  if (variancePaisa < 0) {
    return { kind: "shortage", amount_paisa: -variancePaisa };
  }
  if (variancePaisa > 0) {
    return { kind: "extra", amount_paisa: variancePaisa };
  }
  return { kind: "none" };
}

/** Expense note / income source wording — simple English, counter named. */
export function cashShortageNote(counterNo: number, countedByName: string | null): string {
  const who = countedByName ? `, counted by ${countedByName}` : "";
  return `Cash shortage — Counter ${counterNo}${who}`;
}

export function cashExtraSource(counterNo: number): string {
  return `${CASH_EXTRA_SOURCE_PREFIX} — Counter ${counterNo}`;
}

export function cashExtraNote(countedByName: string | null): string {
  return countedByName
    ? `Extra cash found at day close, counted by ${countedByName}`
    : "Extra cash found at day close";
}
