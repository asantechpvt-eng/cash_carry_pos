// Card Payments page — pure logic (owner Dec 23, 2026 ~23:55:
// "card mn payment receive kryn to mn kaha sy card ki payment
// dakhu k card mn kitni payment hai jasy bank transfer ki dakh
// skta hu" + "uska alag page hona chahye — bank mn kitny hn or
// card mn kitny hn").
//
// Card money already moves on its own channel everywhere else
// (218): card sales, split card legs, card receivings, customer
// card receipts IN; supplier card payments, card expenses and
// Head Office card payments OUT — all through the shop's Card
// Bank, never merged with Bank Transfer money. What was missing
// was a PAGE that lists that channel on its own, the way bank
// money is visible on the Banks / bank reports side.
//
// This module owns the entry shape + the arithmetic. The store
// (retail-card-payments-store.ts) reads EXACTLY the legs
// fetchBankBalances reads for the card channel, so:
//   Σ entries (all time) == the Card channel balance the owner
//   sees in bank balances / Owner Day Close, always.
// Client-safe (no server imports).

export type CardPaymentKind =
  | "card_sale"
  | "split_card_sale"
  | "receiving_card"
  | "card_customer_receipt"
  | "card_supplier_payment"
  | "card_expense_payment"
  | "card_head_office_payment";

export interface CardPaymentEntry {
  /** Stable row id from the source table. */
  id: string;
  /** Business date (PKT shift date), YYYY-MM-DD. */
  date: string;
  kind: CardPaymentKind;
  /** Plain-English line the owner reads, e.g. "Sale — Bill #1042". */
  description: string;
  /** Who the money came from / went to, when the source names one. */
  party_name: string | null;
  /** Signed: positive = card money IN, negative = card money OUT. */
  amount_paisa: number;
}

export const CARD_PAYMENT_KIND_LABELS: Record<CardPaymentKind, string> = {
  card_sale: "Card sale",
  split_card_sale: "Card sale (split payment)",
  receiving_card: "Receiving by Card",
  card_customer_receipt: "Customer receipt by Card",
  card_supplier_payment: "Supplier payment by Card",
  card_expense_payment: "Expense paid by Card",
  card_head_office_payment: "Head Office paid by Card",
};

export interface CardPaymentTotals {
  /** Money IN over the listed entries (positive sum). */
  received_paisa: number;
  /** Money OUT over the listed entries (positive sum of the outs). */
  paid_paisa: number;
  /** received − paid. */
  net_paisa: number;
  entries: number;
  by_kind: { kind: CardPaymentKind; label: string; amount_paisa: number }[];
}

/** Totals over a set of entries. Σ by_kind == net, always. */
export function summarizeCardPayments(
  entries: readonly CardPaymentEntry[],
): CardPaymentTotals {
  let received = 0;
  let paid = 0;
  const byKind = new Map<CardPaymentKind, number>();
  for (const e of entries) {
    const amount = Number(e.amount_paisa);
    if (amount >= 0) received += amount;
    else paid += -amount;
    byKind.set(e.kind, (byKind.get(e.kind) ?? 0) + amount);
  }
  return {
    received_paisa: received,
    paid_paisa: paid,
    net_paisa: received - paid,
    entries: entries.length,
    by_kind: [...byKind.entries()]
      .map(([kind, amount_paisa]) => ({
        kind,
        label: CARD_PAYMENT_KIND_LABELS[kind],
        amount_paisa,
      }))
      .sort((a, b) => Math.abs(b.amount_paisa) - Math.abs(a.amount_paisa)),
  };
}

export interface CardPaymentEntryWithBalance extends CardPaymentEntry {
  /** Running Card balance after this entry, oldest first. The
   *  caller passes the balance BEFORE the first listed entry
   *  (all card money before the range), so the last row's balance
   *  ties to the all-time Card channel balance. */
  balance_paisa: number;
}

/** Attach a running balance, oldest entry first. Input order is
 *  preserved; entries must already be in chronological order. */
export function withRunningCardBalance(
  entries: readonly CardPaymentEntry[],
  openingBalancePaisa: number,
): CardPaymentEntryWithBalance[] {
  let balance = openingBalancePaisa;
  return entries.map((e) => {
    balance += Number(e.amount_paisa);
    return { ...e, balance_paisa: balance };
  });
}
