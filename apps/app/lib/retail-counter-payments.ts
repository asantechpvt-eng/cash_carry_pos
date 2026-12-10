// Counter tenders (Xona parity, Phase 2) — the payment methods
// the Retail Counter offers, and the rules each one carries.
// Xona's own methods were NOT verifiable (empty account), so these
// are built to our own standard on top of the existing sale
// methods (lib/retail-sale.ts):
//
//   cash      — money in hand; the cashier enters the amount given,
//               change is returned. Always available.
//   card      — charged exactly the total, change 0. Gated by the
//               Retail Settings toggle (default OFF).
//   jazzcash  — charged exactly the total, change 0. Gated, OFF.
//   easypaisa — charged exactly the total, change 0. Gated, OFF.
//   bank_transfer — Xona's method (145, Nov 2026): charged exactly
//               the total like card. No integration behind it, so
//               always available, like cash.
//   cash_on_delivery — Xona's method (145): charged exactly the
//               total like card; the day-close keeps it in its OWN
//               bucket (never in expected cash). Always available.
//   udhaar    — the counter name for the existing credit sale
//               (039): the total lands on the customer's credit
//               ledger, a customer is required, the limit is
//               enforced server-side. Always available, like credit.
//               In the checkout modal Udhaar is NOT a method button:
//               it is the Payment Status UNPAID (customer attached),
//               which stores the same 'credit' method.
//
// "split" stays a server-accepted method for API compatibility but
// is not a counter tender. The tender the cashier picks is recorded
// on the sale as its payment_method (jazzcash/easypaisa are stored
// as themselves, migration 139; udhaar is stored as 'credit').

import type { PaymentMethod } from "./retail-sale.ts";
import type { RetailPaymentSettings } from "./retail-payment-settings.ts";

export type CounterTender =
  | "cash"
  | "card"
  | "jazzcash"
  | "easypaisa"
  | "bank_transfer"
  | "cash_on_delivery"
  | "udhaar";

/** Xona's three methods first, then ours — the order the checkout
 *  modal renders them in. */
export const COUNTER_TENDERS: readonly CounterTender[] = [
  "cash",
  "bank_transfer",
  "cash_on_delivery",
  "card",
  "jazzcash",
  "easypaisa",
  "udhaar",
];

export const COUNTER_TENDER_LABELS: Record<CounterTender, string> = {
  cash: "Cash",
  bank_transfer: "Bank Transfer",
  cash_on_delivery: "COD", // Nov 30 owner order: shortened on the counter chips (stored value unchanged)
  card: "Card",
  jazzcash: "JazzCash",
  easypaisa: "EasyPaisa",
  udhaar: "Credit",
};

/** The methods the checkout modal offers as payment-method buttons.
 *  Udhaar is NOT one of them — credit is chosen through Payment
 *  Status (UNPAID) when a customer is attached, which stores the
 *  same 'credit' method. */
export const CHECKOUT_METHOD_TENDERS: readonly CounterTender[] = [
  "cash",
  "bank_transfer",
  "cash_on_delivery",
  "card",
  "jazzcash",
  "easypaisa",
];

/** The stored sale method for a tender. Udhaar is credit under its
 *  counter name; every other tender is stored as itself. */
export function counterTenderToSaleMethod(tender: CounterTender): PaymentMethod {
  return tender === "udhaar" ? "credit" : tender;
}

/** (Dec 9, 2026 — owner: "Bank select pr popup araha wo ni ana
 *  chahye end sy end ho jay jasy bakio py hota") The shop's
 *  default bank: the first ACTIVE bank in the bank master list
 *  (the API orders active first, then name — live that is the
 *  shop's one bank, MEEZAN). A banked tender (Bank Transfer /
 *  Card, single or split leg) silently posts to this bank when
 *  the cashier has not picked another one, so End completes the
 *  sale with no bank-picker popup. An explicit pick in the
 *  checkout modal / split rail still wins; with no active bank
 *  the sale completes unassigned, exactly as before. */
export function defaultBankId(
  banks: readonly { id: string; is_active: boolean; is_card_bank?: boolean }[],
): string | null {
  // (218, owner Dec 9) The bank-transfer default is never the Card
  // Bank — card and bank stay separate accounts.
  return banks.find((b) => b.is_active && !b.is_card_bank)?.id ?? null;
}

/** (218, owner Dec 9) The shop's separate Card Bank: every card
 *  payment lands here, so the ledger shows card money on its own —
 *  never merged into the bank-transfer bank (live: MEEZAN). */
export function cardBankId(
  banks: readonly { id: string; is_active: boolean; is_card_bank?: boolean }[],
): string | null {
  return banks.find((b) => b.is_active && b.is_card_bank)?.id ?? null;
}

/** The bank a tender posts to with no explicit pick: card -> the
 *  Card Bank, bank transfer -> the shop default bank. */
export function bankIdForTender(
  tender: CounterTender,
  banks: readonly { id: string; is_active: boolean; is_card_bank?: boolean }[],
): string | null {
  if (tender === "card") return cardBankId(banks) ?? defaultBankId(banks);
  if (tender === "bank_transfer") return defaultBankId(banks);
  return null;
}

/** (Dec 9, 2026, same owner order) Tenders that charge exactly
 *  the bill total — no amount given, no change — so End/Pay
 *  completes them straight from the rail with no checkout popup,
 *  exactly like Cash (full tender) and Credit already do in
 *  Classic. Cash is NOT one: a short cash tender still opens the
 *  modal (partial/credit + PIN path). Udhaar is not one either:
 *  it has its own direct credit path. */
export function tenderCompletesDirectlyOnEnd(tender: CounterTender): boolean {
  return (
    tender === "bank_transfer" ||
    tender === "card" ||
    tender === "jazzcash" ||
    tender === "easypaisa" ||
    tender === "cash_on_delivery"
  );
}

/** (Dec 10, 2026 full-sweep fix — owner rule: Bank/Card End par
 *  popup nahi) Which tenders complete direct on End/Pay in each
 *  view: Bank Transfer and Card complete direct in BOTH views
 *  (Cards parity with Classic); Classic additionally completes
 *  every exact-charge tender direct, while Cards keeps the
 *  checkout modal for JazzCash / EasyPaisa / COD, where payment
 *  is chosen in the modal (145). Cash and Udhaar keep their own
 *  paths in both views. */
export function tenderCompletesDirectlyOnEndInView(
  tender: CounterTender,
  classic: boolean,
): boolean {
  if (tender === "bank_transfer" || tender === "card") return true;
  return classic && tenderCompletesDirectlyOnEnd(tender);
}

/** Whether a tender is switched on for this shop. Cash, bank
 *  transfer, cash on delivery and udhaar (credit) are never gated;
 *  card / JazzCash / EasyPaisa follow their Retail Settings
 *  toggles, all defaulting to OFF. */
export function isCounterTenderEnabled(
  tender: CounterTender,
  settings: RetailPaymentSettings,
): boolean {
  switch (tender) {
    case "cash":
    case "bank_transfer":
    case "cash_on_delivery":
    case "udhaar":
      return true;
    case "card":
      return settings.retail_card_payments_enabled;
    case "jazzcash":
      return settings.retail_jazzcash_enabled;
    case "easypaisa":
      return settings.retail_easypaisa_enabled;
  }
}

/** The tenders the counter shows, in display order. */
export function enabledCounterTenders(
  settings: RetailPaymentSettings,
): CounterTender[] {
  return COUNTER_TENDERS.filter((t) => isCounterTenderEnabled(t, settings));
}

/** The tenders that are switched off (for the counter's hint line
 *  pointing the cashier at Retail Settings). */
export function disabledCounterTenders(
  settings: RetailPaymentSettings,
): CounterTender[] {
  return COUNTER_TENDERS.filter((t) => !isCounterTenderEnabled(t, settings));
}

/** Only cash takes an amount given at the counter. Card, JazzCash,
 *  EasyPaisa, Bank Transfer and Cash on Delivery charge exactly the
 *  total; udhaar takes nothing in hand — the total goes on the ledger. */
export function counterTenderTakesGiven(tender: CounterTender): boolean {
  return tender === "cash";
}

/** Whether the Complete button may fire for this tender. Cash
 *  needs the given amount to cover the total; the exact-charge
 *  tenders (card, JazzCash, EasyPaisa, Bank Transfer, Cash on
 *  Delivery) always may; udhaar needs a customer attached. */
export function canCompleteWithTender(args: {
  tender: CounterTender;
  hasLines: boolean;
  totalPaisa: number;
  givenPaisa: number | null;
  hasCustomer: boolean;
  busy: boolean;
}): boolean {
  if (!args.hasLines || args.busy) return false;
  if (args.tender === "cash") {
    return args.givenPaisa !== null && args.givenPaisa >= args.totalPaisa;
  }
  if (args.tender === "udhaar") return args.hasCustomer;
  return true;
}

// ---------------------------------------------------------------------------
// Classic rail tender chips (Nov 18 2026, batch (a) — KKR Classic
// tender-selection port, `60169d19`). The rail shows one chip per
// offered tender (only when >1 is offered) and Pay settles with the
// selected chip; the checkout modal opens on that same tender.
// ---------------------------------------------------------------------------

/** Whether the cashier may pick this tender right now. Every tender
 *  except udhaar is always pickable; udhaar (credit) needs a
 *  customer attached — the chip is disabled until one is, with a
 *  plain title saying so, instead of letting the sale fail at
 *  completion ("A credit sale requires a customer"). */
export function canUseTender(
  tender: CounterTender,
  args: { hasCustomer: boolean },
): boolean {
  if (tender === "udhaar") return args.hasCustomer;
  return true;
}

/** The tender a held bill resumes with (batch (a) auto-select on
 *  resume). A tender switched off since the bill was held falls
 *  back to cash rather than resuming onto a disabled method. An
 *  Udhaar held bill is NOT resumed as udhaar: the caller maps it to
 *  cash + Payment Status UNPAID (the same credit sale under the
 *  checkout's Payment Status — the held-bill rule from 145), so
 *  this returns "cash" for it too and the caller only has to check
 *  `heldTender === "udhaar"` for the status. */
export function resolveResumeTender(
  heldTender: CounterTender | undefined,
  enabledTenders: readonly CounterTender[],
): CounterTender {
  const tender = heldTender ?? "cash";
  if (tender === "udhaar") return "cash";
  return enabledTenders.includes(tender) ? tender : "cash";
}

/** What the checkout modal opens on (batch (a) pre-select, KKR
 *  `538d6fa9` in retail form). The modal opens on the rail's
 *  selected tender — the cashier's pick IS the pre-select — with
 *  one exception: an Udhaar rail pick opens with Payment Status
 *  UNPAID, because that is the existing Udhaar/credit completion
 *  path (status unpaid stores method 'credit'; a Udhaar pick with
 *  status PAID would fail validation with "Choose a payment method
 *  first" — udhaar is neither cash nor an exact-charge method —
 *  which is the dead end the old Sale Type dropdown left the
 *  cashier in). Without a customer there is no Udhaar pick to
 *  pre-select (the chip is disabled), so this returns "paid".
 *
 *  AUDIT DISCREPANCY (recorded, not guessed): KKR's auto-select
 *  keys off explicit customer flags — is_owner_khata → Owner Khata
 *  tender, is_restaurant_khata → ENT tender — and retail has no
 *  such flags: a retail customer carries only customer_type
 *  (retail / wholesale / distributor), a credit limit and a khata
 *  balance, and no per-customer tender is stored anywhere. So a
 *  wholesale / distributor customer implies the WHOLESALE RATE
 *  (already automatic — rateMode "auto" + the server's own
 *  resolution) and NO tender: attaching a customer never moves the
 *  rail chip, and detaching / clearing resets it to cash (the
 *  reset half of the KKR rule, which retail can honour exactly).
 *  If the owner ever wants a per-customer usual tender, that is a
 *  new stored field + a decision, not something to infer from a
 *  customer type. */
export function resolveCheckoutPreselect(args: {
  railTender: CounterTender;
  hasCustomer: boolean;
}): { method: CounterTender; paymentStatus: "paid" | "unpaid" } {
  if (args.railTender === "udhaar" && args.hasCustomer) {
    return { method: "udhaar", paymentStatus: "unpaid" };
  }
  return { method: args.railTender, paymentStatus: "paid" };
}

// ---------------------------------------------------------------------------
// Pay-on-credit rule (Nov 18 2026, batch (b) — KKR Classic
// `04ed3851` R58; reshaped Nov 30, owner order). There is NO
// separate "Put on credit" button any more: the payment mode is
// the single source of truth — attaching a credit-ready customer
// (credit limit > 0) selects the Credit mode, the rail Pay
// button reads "Credit — Rs X", and Pay/F6 settles the FULL bill
// on the customer's khata through the existing Udhaar/credit
// completion path (status unpaid stores method 'credit'; same
// limit + PIN rules as the modal). F1/chips can move the mode
// back to Cash/Card/etc. at any time — Pay then does exactly
// that. This rule guards the Pay-credit path.
// ---------------------------------------------------------------------------

export interface PutOnCreditArgs {
  hasLines: boolean;
  hasCustomer: boolean;
  creditLimitPaisa: number;
  tender: CounterTender;
  busy: boolean;
  /** (Dec 3, Candela per-bill ticks) The bill's "Allowed" tick:
   *  this bill may be sold on credit. OFF blocks the credit path
   *  before any customer/limit check — the tick is the bill's
   *  own gate, exactly as Candela's header checkbox is. */
  creditAllowed: boolean;
}

/** Plain-English reason the Pay-credit path is unavailable right
 *  now, or null when Pay may settle on credit. "Credit-ready" in
 *  retail is a customer with a credit line (limit > 0 — the same
 *  `creditAllowed` the customer panel shows, and the server's own
 *  no-credit-line rule: a limit of 0 refuses the sale outright and
 *  a supervisor PIN can NOT override it). An OVER-LIMIT bill is
 *  deliberately NOT a reason here: Pay attempts the sale and the
 *  server's 409 opens the supervisor-PIN box in the checkout
 *  modal — the existing PIN-gated over-limit flow, never bypassed.
 *  (Nov 30) The tender is no longer a reason: with the Credit
 *  mode selected, Pay IS the credit action. */
export function putOnCreditDisabledReason(
  args: PutOnCreditArgs,
): string | null {
  if (args.busy) return "Please wait — the sale is already being completed.";
  if (!args.hasLines) return "Add at least one item to the bill first.";
  if (!args.creditAllowed)
    return "Credit is not allowed on this bill — tick Allowed first.";
  if (!args.hasCustomer)
    return "Attach a customer to put this bill on credit.";
  if (args.creditLimitPaisa <= 0)
    return "This customer has no credit limit set. Set a credit limit in the Customer Ledger before selling on credit.";
  return null;
}

/** Whether Pay may settle on credit right now — exactly
 *  `putOnCreditDisabledReason(...) === null`. */
export function canPutOnCredit(args: PutOnCreditArgs): boolean {
  return putOnCreditDisabledReason(args) === null;
}

/** (Audit fix, Dec 6, 2026) The refused-Credit-pick pay gate.
 *  When the cashier picks Credit while the bill's "Allowed" tick
 *  is OFF, the pick is refused with a notice and the tender stays
 *  Cash — but a following End/Pay then completed the bill AS CASH,
 *  so the cashier could believe it went on credit while it was
 *  recorded as cash received. The counter remembers the refused
 *  pick (`creditPickRefused`); while it stands and Allowed is
 *  still OFF, the FIRST pay attempt on any non-credit path (End,
 *  the Cash button, the checkout modal's Complete) must refuse
 *  with the same plain notice and post nothing — the cashier then
 *  either ticks Allowed (credit) or presses Pay again to take
 *  payment another way, deliberately. A completion that IS a
 *  credit sale (UNPAID) is never blocked here: the tick's own
 *  gate in completeCheckoutSale refuses it already. */
export function refusedCreditPickBlocksPay(args: {
  creditPickRefused: boolean;
  creditAllowed: boolean;
  paymentStatus: string;
}): boolean {
  return (
    args.creditPickRefused &&
    !args.creditAllowed &&
    args.paymentStatus !== "unpaid"
  );
}

/** The one plain notice every refused-credit surface shows. */
export const CREDIT_NOT_ALLOWED_MESSAGE =
  "Credit is not allowed on this bill — tick Allowed first.";
