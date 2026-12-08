// WhatsApp one-click messages (T9 advanced, 3.2/3.5/3.6) — pure
// builders, client-safe (no server imports), so
// lib/retail-whatsapp.test.ts can cover them directly.
//
// The owner decided (Nov 30): WhatsApp is ONE-CLICK only — the
// cashier taps, WhatsApp opens with the message ready, the cashier
// sends it himself. No API, no automatic sending (ban risk + paid
// API both out). Every builder here returns plain text; waLink
// wraps it into a wa.me URL, or null when there is no usable
// number (callers then hide the button — never a dead link).
//
// Message bodies are simple English (owner Dec 5 standing rule:
// no Roman Urdu written anywhere in the software). Amounts go
// through formatPaisa so the message can never disagree with the
// screen it was tapped from.
import { formatPaisa } from "./money.ts";

/** wa.me wants international digits only: 0300… -> 92300… (the
 *  exact rule CreditApp's statement share has always used). */
export function waNumber(phone: string): string {
  let digits = phone.replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.startsWith("0")) digits = `92${digits.slice(1)}`;
  return digits;
}

/** A wa.me link for `phone` with `message` prefilled, or null when
 *  the phone carries no usable digits (empty, too short). Callers
 *  hide the button on null. */
export function waLink(phone: string | null | undefined, message: string): string | null {
  if (!phone) return null;
  const num = waNumber(phone);
  if (num.length < 10) return null;
  return `https://wa.me/${num}?text=${encodeURIComponent(message)}`;
}

/**
 * How old the oldest unpaid part of a khata is, in plain words —
 * derived from the ageing buckets the credit screens already
 * show, so the reminder never invents a day count the ledger
 * doesn't support. `over90`/`61_90`/`31_60` are the A-25 bucket
 * keys; `over60`/`days31to60` are the Credit detail's coarser
 * buckets — either shape is accepted.
 */
export function khataAgePhrase(buckets: {
  over90?: number;
  over60?: number;
  days61to90?: number;
  days31to60?: number;
}): string | null {
  if ((buckets.over90 ?? 0) > 0 || (buckets.over60 ?? 0) > 0) {
    return "this balance is more than 2 months old";
  }
  if ((buckets.days61to90 ?? 0) > 0) return "this balance is almost 2 months old";
  if ((buckets.days31to60 ?? 0) > 0) return "this balance is more than 1 month old";
  return null;
}

/** The khata reminder (3.2): outstanding + age when known. (Dec 8,
 *  Udhaar Reminders) `dueDate` adds "due date <date>" when the
 *  reminders list knows it — the plain reminder without a date
 *  keeps its old wording. */
export function buildKhataReminderMessage(args: {
  shopName: string;
  customerName: string;
  outstandingPaisa: number;
  agePhrase?: string | null;
  dueDate?: string | null;
}): string {
  const due = args.dueDate ? ` — due date ${args.dueDate}` : "";
  const lines = [
    `Hello ${args.customerName},`,
    `This is a reminder from ${args.shopName}: your credit balance of ${formatPaisa(args.outstandingPaisa)} is still unpaid${args.agePhrase ? ` — ${args.agePhrase}` : ""}${due}.`,
    "Please pay soon. Thank you.",
  ];
  return lines.join("\n");
}

/** The supplier payment reminder (3.6): we tell the supplier the
 *  payment is due — the cashier taps it when paying / promising. */
export function buildSupplierReminderMessage(args: {
  shopName: string;
  supplierName: string;
  amountPaisa: number;
  dueDate?: string | null;
  grnNo?: string | null;
}): string {
  const ref = args.grnNo ? ` (${args.grnNo})` : "";
  const due = args.dueDate ? `, due date ${args.dueDate}` : "";
  return [
    `Hello ${args.supplierName},`,
    `${args.shopName}: your payment of ${formatPaisa(args.amountPaisa)}${ref} is due${due}.`,
    "We will pay soon. Thank you.",
  ].join("\n");
}

export interface DailySummaryFigures {
  date: string;
  salesPaisa: number;
  profitPaisa: number;
  cashPaisa: number;
  bills: number;
  lowStockCount: number;
  expiringCount: number;
  khataOutstandingPaisa: number;
}

/** The owner's one-tap daily summary (3.5). Figures are the
 *  dashboard's own (today's completed sales, profit ESTIMATE at
 *  current cost — labelled as such, cash sales today, khata
 *  total outstanding), so the message can never disagree with
 *  the dashboard it was tapped from. */
export function buildDailySummaryMessage(args: {
  shopName: string;
  figures: DailySummaryFigures;
}): string {
  const f = args.figures;
  return [
    `${args.shopName} — Daily Summary (${f.date})`,
    `Today's sale: ${formatPaisa(f.salesPaisa)} (${f.bills} bills)`,
    `Profit (est.): ${formatPaisa(f.profitPaisa)}`,
    `Cash sale: ${formatPaisa(f.cashPaisa)}`,
    `Credit balance (total): ${formatPaisa(f.khataOutstandingPaisa)}`,
    `Low stock items: ${f.lowStockCount}`,
    `Expiring soon items: ${f.expiringCount}`,
  ].join("\n");
}
