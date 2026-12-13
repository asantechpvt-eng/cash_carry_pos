// Retail payment methods (213, owner Dec 9, 2026: "Bank sy cash _
// nhi horha supplier payment krny sy" — a supplier payment from the
// bank did not move bank cash).
//
// Before 213 the Record Payment screens offered "Bank Transfer" but
// the method was stuffed into the note and nothing else: no bank was
// named, no journal posted, and every money surface was
// method-blind. This module is the one place that knows what a
// payment method means for the books:
//
//   cash          -> Cash account (1000), drawer cash
//   bank_transfer -> Bank account (1040), the named bank
//   cheque        -> Bank account (1040), the named bank
//   card          -> Card Clearing (1010)
//   jazzcash      -> Other Clearing (1020)
//   easypaisa     -> Other Clearing (1020)
//
// A NULL method is a legacy row (pre-213, no parseable note) and
// reads as cash — what every pre-213 screen assumed. Client-safe.
import { ACCOUNT_CODES } from "./accounting-codes.ts";

export const PAYMENT_METHODS = [
  "cash",
  "card",
  "bank_transfer",
  "cheque",
  "jazzcash",
  "easypaisa",
  // (Dec 11, owner) ACC Account is GONE as a payment method — the
  // owner pays/receives through Cash, Bank Transfer or Card, and
  // owner money goes through a named Head Office ledger account.
  // "owner_pocket" stays in this list ONLY so old rows (written
  // before Dec 11) still parse and display: every create path
  // refuses it now (see the routes + parseCashMovementBody).
  "owner_pocket",
] as const;

export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: "Cash",
  card: "Card",
  bank_transfer: "Bank Transfer",
  cheque: "Cheque",
  jazzcash: "JazzCash",
  easypaisa: "EasyPaisa",
  owner_pocket: "ACC Account",
};

/** Normalise a method from a request body / legacy label
 *  ("Bank Transfer", "bank", "JazzCash") to the stored value.
 *  Absent/empty = cash (the old default). Unknown = null (refuse). */
export function parsePaymentMethod(raw: unknown): PaymentMethod | null {
  if (raw === undefined || raw === null || raw === "") return "cash";
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (v === "bank" || v === "banktransfer") return "bank_transfer";
  // Legacy label (owner Dec 10 ~01:36, removed as a method Dec 11):
  // "ACC Account" still parses to owner_pocket so old rows, notes
  // and slips keep reading — the create paths refuse it.
  if (
    v === "acc_account" ||
    v === "capital_account" ||
    v === "owner_investment" ||
    v === "owner_capital"
  ) {
    return "owner_pocket";
  }
  return (PAYMENT_METHODS as readonly string[]).includes(v)
    ? (v as PaymentMethod)
    : null;
}

/** The journal account money paid/received this way moves through. */
export function paymentMethodAccountCode(method: PaymentMethod): string {
  switch (method) {
    case "cash":
      return ACCOUNT_CODES.cash;
    case "bank_transfer":
    case "cheque":
      return ACCOUNT_CODES.bank;
    case "card":
      return ACCOUNT_CODES.cardClearing;
    case "jazzcash":
    case "easypaisa":
      return ACCOUNT_CODES.otherClearing;
    case "owner_pocket":
      return ACCOUNT_CODES.ownerEquity;
  }
}

/** (218, owner Dec 9) Card money moves through the shop's separate
 *  Card Bank — its own account, ledger-visible as Card, never
 *  merged into the bank-transfer bank. */
export function methodUsesCardBank(method: PaymentMethod): boolean {
  return method === "card";
}

/** Does this method move money through a named bank? */
export function methodNeedsBank(method: PaymentMethod): boolean {
  return method === "bank_transfer" || method === "cheque";
}

/** Drawer-cash test for Shift Close / cash position: cash and legacy
 *  NULL rows are drawer money; everything else never touches the
 *  drawer. SQL twin: (payment_method IS NULL OR payment_method='cash'). */
export function isDrawerMethod(method: string | null | undefined): boolean {
  return method === null || method === undefined || method === "cash";
}
