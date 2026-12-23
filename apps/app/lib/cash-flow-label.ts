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

/**
 * (Owner Dec 23, 2026) The clear written mode of one money
 * entry — "Cash", "Bank Transfer", "Card", "Credit" — shown
 * on every Cash In / Out entry in My Today, Shift Close,
 * Day Close and the owner Day Close, so an entry never has
 * to be guessed from its note. Accepts every stored spelling
 * (expense paid_from "bank", payment-method "bank_transfer",
 * movement methods, split legs). Null when there is no mode
 * to write (the caller decides the fallback).
 */
export function paymentModeLabel(
  method: string | null | undefined,
): string | null {
  switch ((method ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_")) {
    case "cash":
      return "Cash";
    case "bank":
    case "bank_transfer":
      return "Bank Transfer";
    case "card":
      return "Card";
    case "credit":
      return "Credit";
    case "cheque":
      return "Cheque";
    case "jazzcash":
      return "JazzCash";
    case "easypaisa":
      return "EasyPaisa";
    case "cod":
    case "cash_on_delivery":
      return "Cash on Delivery";
    case "h_office":
      return "Head Office";
    case "owner_pocket":
      return "ACC Account";
    default:
      return null;
  }
}

/**
 * (Owner Dec 23, 2026, second photo) The badge that sits next
 * to a money entry's AMOUNT. Cash entries already get the
 * Cash+/Cash- badge; every OTHER mode (Head Office, Bank
 * Transfer, Card, Credit, ...) got NO badge at all — the mode
 * only appeared as small text inside the label, so an expense
 * paid from Head Office (paid_from "h_office", Rs 1,500) looked
 * untagged next to a cash expense. Returns the mode badge for
 * a non-cash entry (null for cash entries, unknown modes and
 * zero amounts — the caller renders CashFlowBadge for cash).
 */
export function entryModeBadge(
  method: string | null | undefined,
  modeLabel: string | null | undefined,
  amountPaisa: number,
): { label: string; direction: CashFlowDirection } | null {
  if (isCashMethod(method)) return null;
  const label = modeLabel ?? paymentModeLabel(method);
  if (!label) return null;
  const direction = cashFlowOfAmount(amountPaisa);
  if (!direction) return null;
  return { label, direction };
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
