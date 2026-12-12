// Cash+ / Cash- labels (owner Dec 12, 2026 ~04:49 PKT: "in reports
// add cash+ and cash- name ... cash+ green color or cash- red").
//
// Every cash movement in a report shows Cash+ when money comes IN
// (green) or Cash- when money goes OUT (red), next to its amount.
// The label is an ADDITION — the exact entry name (expense head,
// person, type) stays untouched, and the amount value never
// changes. Only cash legs get the label: bank-transfer and card
// legs are not cash, so they show no Cash+/Cash- badge. Balances
// (float, "Cash you should have", counted cash, variance) are not
// flows, so they get no badge either.
import { ACCOUNT_CODES } from "./accounting-codes.ts";

export type CashFlowDirection = "in" | "out";

/** The label text for a cash-flow direction. */
export function cashFlowLabel(direction: CashFlowDirection): "Cash+" | "Cash-" {
  return direction === "in" ? "Cash+" : "Cash-";
}

/** Direction of a signed amount: positive is money in, negative
 * is money out, zero is no flow (no badge). */
export function cashFlowOfAmount(amountPaisa: number): CashFlowDirection | null {
  if (amountPaisa > 0) return "in";
  if (amountPaisa < 0) return "out";
  return null;
}

/** A payment method that moves drawer cash. "cash" only — bank
 * transfer and card legs are not cash and never get the label. */
export function isCashMethod(method: string | null | undefined): boolean {
  return method === "cash";
}

/** Direction of one journal line on the Cash head (code 1000): a
 * debit is cash in, a credit is cash out. Any other head, or a
 * zero line, is not a cash flow. */
export function cashFlowOfJournalLine(
  accountCode: string,
  debitPaisa: number,
  creditPaisa: number,
): CashFlowDirection | null {
  if (accountCode !== ACCOUNT_CODES.cash) return null;
  if (debitPaisa > 0) return "in";
  if (creditPaisa > 0) return "out";
  return null;
}
