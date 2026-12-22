// Retail ledgers (Xona parity Phase 4) — the pure core: date-range
// bounds, the Xona ledger cards, per-row status, and the CSV report
// builders. No DB, no server imports, so
// lib/retail-ledgers.test.ts can cover this file directly with
// node --test. The stores and the API routes share exactly one set
// of rules with the UI.
//
// Xona's ledger cards (audit 8 Nov 2026): Total, Sales/Purchase
// Pending, Manual Pending, Manual Paid, Remaining Balance, with
// date filters All Time / Today / Yesterday / Last 7 Days /
// This Month / This Year / Last Year and a Generate Report button.
//
// Semantics (the reconciliation rule): the date range filters the
// ACTIVITY columns only (what was billed / paid / returned inside
// the range). Remaining Balance is ALWAYS the all-time figure, so
// it reconciles exactly with the source ledger:
//   * Customer Ledger remaining = the credit ledger's outstanding
//     (lib/retail-credit.ts: SUM of the signed credit_transactions).
//   * Supplier Ledger remaining = the payable rule below.
// A range that shows "Remaining Balance" shrinking with the range
// would be a lie about what is still owed — the range only answers
// "what happened in this period".
//
// Money is integer paisa everywhere.

import { buildCsv, paisaToRupeesText } from "./retail-csv.ts";
import {
  addDaysIso,
  currentShiftDate,
  karachiInstant,
  shiftBucketRange,
  type ShiftSettings,
} from "./retail-shift-time.ts";

// ---------------------------------------------------------------------------
// Date ranges
// ---------------------------------------------------------------------------

export const LEDGER_RANGES = [
  "all-time",
  "today",
  "yesterday",
  "last-7-days",
  "this-month",
  "this-year",
  "last-year",
  // (Dec 7, owner order) Custom Range — the ledger filter lets the
  // owner pick any From/To dates for a specific report, not just the
  // seven Xona presets. Bounds come from customLedgerBounds().
  "custom",
] as const;
export type LedgerRange = (typeof LEDGER_RANGES)[number];

export const LEDGER_RANGE_LABELS: Record<LedgerRange, string> = {
  "all-time": "All Time",
  today: "Today",
  yesterday: "Yesterday",
  "last-7-days": "Last 7 Days",
  "this-month": "This Month",
  "this-year": "This Year",
  "last-year": "Last Year",
  custom: "Custom Range",
};

export function isLedgerRange(value: unknown): value is LedgerRange {
  return (
    typeof value === "string" &&
    (LEDGER_RANGES as readonly string[]).includes(value)
  );
}

export interface RangeBounds {
  /** Inclusive lower bound. */
  from: Date;
  /** Exclusive upper bound. */
  to: Date;
}

/**
 * Bounds for a range against `now` (mix3 B): presets are SHIFT
 * dates (owner Dec 10, 07:00-03:00 Karachi) — the same "today"
 * as My Today / Day Close / drawer, so a 01:30 AM payment is in
 * Yesterday's ledger activity and yesterday's drawer, never
 * split across two definitions. Server-local calendar days also
 * broke in the UTC container (05:00 PKT boundary). Custom
 * From/To stay Karachi calendar days (explicit statement dates).
 */
export function ledgerRangeBounds(
  range: LedgerRange,
  now: Date = new Date(),
  settings?: ShiftSettings,
): RangeBounds | null {
  if (range === "all-time" || range === "custom") return null;
  const today = currentShiftDate(now, settings);
  const bucket = (date: string): RangeBounds => {
    const b = shiftBucketRange(date, settings);
    return { from: b.start, to: b.end };
  };
  switch (range) {
    case "today":
      return bucket(today);
    case "yesterday":
      return bucket(addDaysIso(today, -1));
    case "last-7-days":
      return {
        from: bucket(addDaysIso(today, -6)).from,
        to: bucket(today).to,
      };
    case "this-month":
      return {
        from: bucket(`${today.slice(0, 8)}01`).from,
        to: bucket(today).to,
      };
    case "this-year":
      return {
        from: bucket(`${today.slice(0, 4)}-01-01`).from,
        to: bucket(today).to,
      };
    case "last-year": {
      const y = Number(today.slice(0, 4)) - 1;
      return {
        from: bucket(`${y}-01-01`).from,
        to: bucket(`${y}-12-31`).to,
      };
    }
  }
}

/** Is `at` inside the bounds (null bounds = everything counts)? */
export function inRangeBounds(
  at: string | Date,
  bounds: RangeBounds | null,
): boolean {
  if (!bounds) return true;
  const t = new Date(at).getTime();
  return t >= bounds.from.getTime() && t < bounds.to.getTime();
}

const LEDGER_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** A real YYYY-MM-DD calendar date (rejects 2026-02-30 and the like). */
export function isRealLedgerDate(value: string): boolean {
  if (!LEDGER_DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/**
 * Custom [from, to] bounds for the "custom" ledger range: both
 * dates inclusive, as local days (same day rule as the presets).
 * Returns null when the pair is invalid (bad format, impossible
 * date, or from after to) — callers answer 400 on null.
 */
export function customLedgerBounds(
  from: string,
  to: string,
): RangeBounds | null {
  if (!isRealLedgerDate(from) || !isRealLedgerDate(to)) return null;
  if (from > to) return null;
  return {
    from: karachiInstant(from, "00:00"),
    to: karachiInstant(addDaysIso(to, 1), "00:00"),
  };
}

/**
 * Bounds for any ledger range: presets via ledgerRangeBounds,
 * "custom" via customLedgerBounds (needs both dates). Null means
 * all-time — or, for "custom", an invalid pair (the caller must
 * tell custom-without-dates apart from all-time).
 */
export function resolveLedgerBounds(
  range: LedgerRange,
  from?: string,
  to?: string,
  settings?: ShiftSettings,
): RangeBounds | null {
  if (range === "custom") return customLedgerBounds(from ?? "", to ?? "");
  return ledgerRangeBounds(range, new Date(), settings);
}

/** Display label for a range — custom shows the chosen dates. */
export function ledgerRangeLabel(
  range: LedgerRange,
  from?: string,
  to?: string,
): string {
  if (range === "custom" && from && to) return `${from} to ${to}`;
  return LEDGER_RANGE_LABELS[range];
}

// ---------------------------------------------------------------------------
// Customer ledger summary (over the credit ledger, 039)
// ---------------------------------------------------------------------------

export interface LedgerEntryLike {
  kind: string;
  amount_paisa: number;
  created_at: string | Date;
}

export interface CustomerLedgerSummary {
  /** Billed in the range: credit sales + manual amounts. */
  totalBilledPaisa: number;
  /** Credit sales in the range (Xona "Sales Pending"). */
  salesPendingPaisa: number;
  /** Opening balances + positive adjustments in the range
   *  (Xona "Manual Pending"). */
  manualPendingPaisa: number;
  /** Payments received in the range, as a positive amount
   *  (Xona "Manual Paid"). */
  manualPaidPaisa: number;
  /** All-time outstanding — reconciles exactly with the credit
   *  ledger (SUM of the signed entries, whatever the range). */
  remainingBalancePaisa: number;
}

/**
 * Summarise one customer's credit entries for a range. Payments
 * are stored negative and lower the balance; the summary reports
 * them as a positive "paid" figure. A negative adjustment in the
 * range lowers the manual-pending figure (it is money the shop
 * wrote off, not money billed).
 */
export function summarizeCustomerLedger(
  entries: readonly LedgerEntryLike[],
  bounds: RangeBounds | null,
): CustomerLedgerSummary {
  let sales = 0;
  let manual = 0;
  let paid = 0;
  let remaining = 0;
  for (const e of entries) {
    const amount = Number(e.amount_paisa);
    remaining += amount;
    if (!inRangeBounds(e.created_at, bounds)) continue;
    if (e.kind === "credit_sale") sales += amount;
    else if (e.kind === "opening") manual += amount;
    else if (e.kind === "adjustment") manual += amount;
    else if (e.kind === "payment") paid += -amount;
  }
  return {
    totalBilledPaisa: sales + manual,
    salesPendingPaisa: sales,
    manualPendingPaisa: manual,
    manualPaidPaisa: paid,
    remainingBalancePaisa: remaining,
  };
}

export type LedgerRowStatus = "Paid" | "Due" | "Over Limit";

/** Row status from the all-time balance (and the credit limit,
 *  when the row carries one — customers only). */
export function ledgerRowStatus(
  remainingBalancePaisa: number,
  creditLimitPaisa: number = 0,
): LedgerRowStatus {
  if (remainingBalancePaisa <= 0) return "Paid";
  if (creditLimitPaisa > 0 && remainingBalancePaisa > creditLimitPaisa) {
    return "Over Limit";
  }
  return "Due";
}

// ---------------------------------------------------------------------------
// Supplier ledger summary (payables — purchases from GRNs, 038)
// ---------------------------------------------------------------------------

export interface SupplierLedgerFacts {
  /** Opening balances + signed adjustments (all-time). */
  openingAndAdjustmentsPaisa: number;
  /** Received GRN totals (all-time). */
  purchasesPaisa: number;
  /** Payments made (all-time, positive magnitude). */
  paidPaisa: number;
  /** Sent purchase-return claims (all-time, positive magnitude). */
  returnsPaisa: number;
}

export interface SupplierLedgerSummary {
  /** Purchased in the range: received GRN totals
   *  (Xona "Purchase Pending"). */
  purchasePendingPaisa: number;
  /** Manual amounts added in the range: opening + positive
   *  adjustments (Xona "Manual Pending"). */
  manualPendingPaisa: number;
  /** Payments made in the range, as a positive amount, plus sent
   *  return claims in the range (Xona "Manual Paid" — money that
   *  left the payable in the range). */
  manualPaidPaisa: number;
  /** Total in the range: purchases + manual amounts. */
  totalPaisa: number;
  /** All-time amount still owed to the supplier — reconciles
   *  exactly with the payable rule (see the 090 migration header):
   *  opening + adjustments + purchases − payments − sent returns. */
  remainingBalancePaisa: number;
}

/** All-time payable from the four signed facts. */
export function supplierPayableFromFacts(
  facts: SupplierLedgerFacts,
): number {
  return (
    facts.openingAndAdjustmentsPaisa +
    facts.purchasesPaisa -
    facts.paidPaisa -
    facts.returnsPaisa
  );
}

export interface SupplierLedgerActivityLike {
  kind: "purchase" | "opening" | "adjustment" | "payment" | "return";
  /** Signed delta to the payable for opening/adjustment; positive
   *  magnitude for purchase/payment/return. */
  amount_paisa: number;
  created_at: string | Date;
}

/**
 * Summarise one supplier's activity for a range. Purchases come
 * from received GRNs, returns from SENT purchase returns, payments
 * and openings/adjustments from supplier_transactions (141). The
 * remaining balance is all-time (see the header rule).
 */
export function summarizeSupplierLedger(
  activity: readonly SupplierLedgerActivityLike[],
  bounds: RangeBounds | null,
): SupplierLedgerSummary {
  let purchases = 0;
  let manual = 0;
  let paid = 0;
  let remaining = 0;
  for (const a of activity) {
    const amount = Number(a.amount_paisa);
    if (a.kind === "purchase") remaining += amount;
    else if (a.kind === "return") remaining -= amount;
    else if (a.kind === "payment") remaining -= amount;
    else remaining += amount; // opening / adjustment: signed delta
    if (!inRangeBounds(a.created_at, bounds)) continue;
    if (a.kind === "purchase") purchases += amount;
    else if (a.kind === "opening" || a.kind === "adjustment") manual += amount;
    else if (a.kind === "payment") paid += amount;
    else if (a.kind === "return") paid += amount;
  }
  return {
    purchasePendingPaisa: purchases,
    manualPendingPaisa: manual,
    manualPaidPaisa: paid,
    totalPaisa: purchases + manual,
    remainingBalancePaisa: remaining,
  };
}

// ---------------------------------------------------------------------------
// Supplier ageing (167, Phase 1 stock truth) — which payable is oldest?
// ---------------------------------------------------------------------------

export interface AgeingBucket {
  key: "current" | "31_60" | "61_90" | "over_90";
  label: string;
  amountPaisa: number;
}

export const AGEING_BUCKETS: { key: AgeingBucket["key"]; label: string }[] = [
  { key: "current", label: "Due within 30 days" },
  { key: "31_60", label: "31–60 days overdue" },
  { key: "61_90", label: "61–90 days overdue" },
  { key: "over_90", label: "Over 90 days" },
];

function ageingBucketKey(ageDays: number): AgeingBucket["key"] {
  if (ageDays <= 30) return "current";
  if (ageDays <= 60) return "31_60";
  if (ageDays <= 90) return "61_90";
  return "over_90";
}

/**
 * Age one supplier's payable by the age of the underlying debt.
 * Payments and returns pay off the OLDEST debt first (FIFO) — so a
 * payment made today never hides a 90-day-old bill. Openings and
 * signed adjustments are debts (positive) or credits (negative) dated
 * at their own created_at. The buckets always sum to exactly the
 * all-time remaining balance (summarizeSupplierLedger) — a bucket
 * total that disagreed with the ledger would be a lie about what is
 * owed, so the store test pins the tie.
 */
export function ageSupplierPayable(
  activity: readonly SupplierLedgerActivityLike[],
  now: Date = new Date(),
): { buckets: AgeingBucket[]; totalPaisa: number } {
  const debts: { date: Date; amount: number }[] = [];
  const credits: { date: Date; amount: number }[] = [];
  for (const a of activity) {
    const amount = Number(a.amount_paisa);
    const date = new Date(a.created_at);
    if (a.kind === "purchase") {
      debts.push({ date, amount });
    } else if (a.kind === "payment" || a.kind === "return") {
      credits.push({ date, amount });
    } else if (amount >= 0) {
      debts.push({ date, amount });
    } else {
      credits.push({ date, amount: -amount });
    }
  }
  debts.sort((x, y) => x.date.getTime() - y.date.getTime());
  credits.sort((x, y) => x.date.getTime() - y.date.getTime());
  // FIFO: each credit pays off the oldest remaining debt first.
  let creditIdx = 0;
  let creditLeft = credits[0]?.amount ?? 0;
  const remaining = debts.map((d) => ({ ...d }));
  for (let i = 0; i < remaining.length && creditIdx < credits.length; i++) {
    while (remaining[i].amount > 0 && creditIdx < credits.length) {
      const take = Math.min(remaining[i].amount, creditLeft);
      remaining[i].amount -= take;
      creditLeft -= take;
      if (creditLeft <= 0) {
        creditIdx += 1;
        creditLeft = credits[creditIdx]?.amount ?? 0;
      }
    }
  }
  const totals = new Map<AgeingBucket["key"], number>();
  for (const b of AGEING_BUCKETS) totals.set(b.key, 0);
  const dayMs = 86_400_000;
  for (const r of remaining) {
    if (r.amount <= 0) continue;
    const ageDays = Math.floor((now.getTime() - r.date.getTime()) / dayMs);
    const key = ageingBucketKey(Math.max(0, ageDays));
    totals.set(key, (totals.get(key) ?? 0) + r.amount);
  }
  const buckets = AGEING_BUCKETS.map((b) => ({
    key: b.key,
    label: b.label,
    amountPaisa: totals.get(b.key) ?? 0,
  }));
  return {
    buckets,
    totalPaisa: buckets.reduce((s, b) => s + b.amountPaisa, 0),
  };
}

// ---------------------------------------------------------------------------
// Reports — CSV today, Phase 5 hook for PDF/Excel
// ---------------------------------------------------------------------------

// PHASE 5 HOOK (Xona parity): the ledger Generate Report button
// downloads CSV today. Phase 5 adds the PDF/Excel exporter and
// extends this union — `"pdf" | "xlsx"` — plus a
// `downloadLedgerReport(rows, format)` that switches on it. Do NOT
// build a second exporter here; the CSV builders below are the
// single report source both formats will share.
//
// (Dec 7, owner order) PDF/Excel are live now via the server export
// kinds customer-ledger / supplier-ledger(-list): the same
// ExportTable the screen reads, rendered by lib/retail-export.ts,
// so the file can never disagree with the screen. The client-side
// CSV builders below stay as the CSV path for the list report.
export type LedgerReportFormat = "csv" | "pdf" | "xlsx";

export function isLedgerReportFormat(value: unknown): value is LedgerReportFormat {
  return value === "csv" || value === "pdf" || value === "xlsx";
}

export function ledgerReportFilename(
  kind: "customers" | "suppliers",
  range: LedgerRange,
  format: LedgerReportFormat = "csv",
): string {
  return `retail-${kind}-ledger-${range}.${format}`;
}

/** One party's specific report file: the party name + range ride
 *  in the filename, so a downloaded CSV — whose body (by the shared
 *  byte-identical CSV convention) carries no title — is still
 *  identifiable on its own. (Dec 8, owner order: every specific
 *  entry gets its own report.) */
export function ledgerPartyFilename(
  kind: "customer-ledger" | "supplier-ledger",
  partyName: string,
  range: LedgerRange,
  from?: string,
  to?: string,
): string {
  const slug =
    partyName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "party";
  const rangePart =
    range === "custom" && from && to ? `custom-${from}-to-${to}` : range;
  return `${kind}-${slug}-${rangePart}`;
}

export interface CustomerLedgerReportRow {
  name: string;
  phone: string;
  customer_type: string;
  total_billed_paisa: number;
  sales_pending_paisa: number;
  manual_pending_paisa: number;
  manual_paid_paisa: number;
  remaining_balance_paisa: number;
  status: LedgerRowStatus;
}

export function buildCustomerLedgerCsv(
  rows: readonly CustomerLedgerReportRow[],
  rangeLabel: string,
): string {
  return buildCsv(
    [
      "Customer",
      "Phone",
      "Type",
      `Total Billed (${rangeLabel})`,
      `Sales Pending (${rangeLabel})`,
      `Manual Pending (${rangeLabel})`,
      `Manual Paid (${rangeLabel})`,
      // (Dec 22, ledger clarity) Plain words, same figure: a
      // positive amount is still to receive from the customer; a
      // negative amount is an advance from the customer.
      "To Receive from Customer (Rs, All Time; negative = advance)",
      "Status",
    ],
    rows.map((r) => [
      r.name,
      r.phone,
      r.customer_type,
      paisaToRupeesText(r.total_billed_paisa),
      paisaToRupeesText(r.sales_pending_paisa),
      paisaToRupeesText(r.manual_pending_paisa),
      paisaToRupeesText(r.manual_paid_paisa),
      paisaToRupeesText(r.remaining_balance_paisa),
      r.status,
    ]),
  );
}

export interface SupplierLedgerReportRow {
  name: string;
  phone: string;
  total_paisa: number;
  purchase_pending_paisa: number;
  manual_pending_paisa: number;
  manual_paid_paisa: number;
  remaining_balance_paisa: number;
  status: LedgerRowStatus;
}

export function buildSupplierLedgerCsv(
  rows: readonly SupplierLedgerReportRow[],
  rangeLabel: string,
): string {
  return buildCsv(
    [
      "Supplier",
      "Phone",
      `Total (${rangeLabel})`,
      `Purchase Pending (${rangeLabel})`,
      `Manual Pending (${rangeLabel})`,
      `Manual Paid (${rangeLabel})`,
      // (Dec 22, ledger clarity) Plain words, same figure: a
      // positive amount is still to pay the supplier; a negative
      // amount is an advance paid to the supplier.
      "To Pay Supplier (Rs, All Time; negative = advance paid)",
      "Status",
    ],
    rows.map((r) => [
      r.name,
      r.phone,
      paisaToRupeesText(r.total_paisa),
      paisaToRupeesText(r.purchase_pending_paisa),
      paisaToRupeesText(r.manual_pending_paisa),
      paisaToRupeesText(r.manual_paid_paisa),
      paisaToRupeesText(r.remaining_balance_paisa),
      r.status,
    ]),
  );
}

// ---------------------------------------------------------------------------
// A-03 / A-04 ledger columns (Dec 15, client feedback via owner):
// one clear Debit/Credit reading on screen, print and export.
//   * Debit entries read RED with a minus sign.
//   * Credit entries read GREEN with a plus sign.
//   * Balance reads RED minus while money is still outstanding
//     (supplier: owed to the supplier, Candela A-04 style
//     "-34,400.00"; customer: receivable from the customer) and
//     GREEN plus when the party is in advance / overpaid.
// Internal amounts stay exactly as stored (supplier: purchases
// positive, payments negative; customer: sales positive, payments
// negative). Only the DISPLAY sign is decided here, in one place,
// so screen, print, CSV, PDF and Excel can never disagree:
//   supplier: Payment = amount (negative), Supplies = amount
//             (purchases/openings positive, returns negative),
//             Payment + Supplies = -Balance(display)
//   customer: Sales = -amount (debit), Payment = -amount
//             (payments stored negative, so positive),
//             Payment + Sales = -Balance(display)
// ---------------------------------------------------------------------------

export interface LedgerEntryColumns {
  /** Signed display paisa for the Payment column (0 = blank). */
  payment_paisa: number;
  /** Signed display paisa for the Supplies column (supplier). */
  supplies_paisa: number;
  /** Signed display paisa for the Sales column (customer). */
  sales_paisa: number;
  /** Signed display paisa for the Balance column. */
  balance_paisa: number;
}

/** Outstanding balance as the client reads it: minus (red) while
 *  money is outstanding, plus (green) in advance. Never -0. */
export function ledgerBalanceDisplayPaisa(balanceAfterPaisa: number): number {
  return balanceAfterPaisa === 0 ? 0 : -balanceAfterPaisa;
}

export function supplierLedgerColumns(
  kind: string,
  amountPaisa: number,
  balanceAfterPaisa: number,
): LedgerEntryColumns {
  const isPayment = kind === "payment";
  return {
    payment_paisa: isPayment ? amountPaisa : 0,
    supplies_paisa: isPayment ? 0 : amountPaisa,
    sales_paisa: 0,
    balance_paisa: ledgerBalanceDisplayPaisa(balanceAfterPaisa),
  };
}

export function customerLedgerColumns(
  kind: string,
  amountPaisa: number,
  balanceAfterPaisa: number,
): LedgerEntryColumns {
  const isPayment = kind === "payment";
  return {
    payment_paisa: isPayment ? -amountPaisa : 0,
    supplies_paisa: 0,
    sales_paisa: isPayment ? 0 : -amountPaisa,
    balance_paisa: ledgerBalanceDisplayPaisa(balanceAfterPaisa),
  };
}

export interface LedgerColumnTotals {
  payment_paisa: number;
  supplies_paisa: number;
  sales_paisa: number;
}

/** Column totals for the entries on screen / in the report. The
 *  Balance total cell is the final running balance, never a sum. */
export function ledgerColumnTotals(
  columns: readonly LedgerEntryColumns[],
): LedgerColumnTotals {
  return columns.reduce<LedgerColumnTotals>(
    (acc, c) => ({
      payment_paisa: acc.payment_paisa + c.payment_paisa,
      supplies_paisa: acc.supplies_paisa + c.supplies_paisa,
      sales_paisa: acc.sales_paisa + c.sales_paisa,
    }),
    { payment_paisa: 0, supplies_paisa: 0, sales_paisa: 0 },
  );
}

// ---------------------------------------------------------------------------
// Debit / Credit columns (Dec 22, owner: "320 ke aage 3700 confuse
// kar raha hai — credit debit easily samajh aaye"). The ledger now
// reads like a khata: Date | Description | Debit | Credit | Balance,
// oldest entry first, running balance beside each row.
//   customer: credit sale / opening = DEBIT (red, balance to
//             receive went up); payment / void / return = CREDIT
//             (green, balance went down). Debit - Credit = balance
//             to receive.
//   supplier: purchase / opening = CREDIT (balance to pay went
//             up); payment / purchase return = DEBIT (balance went
//             down). Credit - Debit = balance to pay.
// Amounts are always positive magnitudes; the column says the
// direction. DISPLAY ONLY — stored signs and formulas unchanged.
// ---------------------------------------------------------------------------

export interface LedgerDebitCredit {
  debit_paisa: number;
  credit_paisa: number;
}

export function ledgerDebitCredit(
  partyKind: LedgerPartyKind,
  amountPaisa: number,
): LedgerDebitCredit {
  // Internal sign (unchanged): customer sale positive, payment
  // negative; supplier purchase positive, payment negative.
  if (partyKind === "customer") {
    return amountPaisa >= 0
      ? { debit_paisa: amountPaisa, credit_paisa: 0 }
      : { debit_paisa: 0, credit_paisa: -amountPaisa };
  }
  return amountPaisa >= 0
    ? { debit_paisa: 0, credit_paisa: amountPaisa }
    : { debit_paisa: -amountPaisa, credit_paisa: 0 };
}

export function ledgerDebitCreditTotals(
  rows: readonly LedgerDebitCredit[],
): LedgerDebitCredit {
  return rows.reduce<LedgerDebitCredit>(
    (acc, r) => ({
      debit_paisa: acc.debit_paisa + r.debit_paisa,
      credit_paisa: acc.credit_paisa + r.credit_paisa,
    }),
    { debit_paisa: 0, credit_paisa: 0 },
  );
}

// ---------------------------------------------------------------------------
// Plain-words balance summary + descriptions (Dec 22, owner:
// ledger confusion — "customer se lena hai" amount must read as a
// clear positive figure, never a bare minus). DISPLAY ONLY: no
// formula, stored sign or total changes anywhere. The header
// summary always shows a POSITIVE Rs amount with words that say
// which way the money goes; the running Balance column keeps the
// Dec 15 signed reading (red minus = still to receive / to pay,
// green plus = advance) and the reading key says so in the same
// plain words. One helper feeds screen, print, CSV, PDF and Excel
// so they can never disagree.
// ---------------------------------------------------------------------------

export type LedgerPartyKind = "customer" | "supplier";

export interface LedgerBalanceSummary {
  /** Full plain label, e.g. "To receive from customer". */
  label: string;
  /** Short label for list rows, e.g. "To receive". */
  shortLabel: string;
  /** Always a positive magnitude (0 when settled). */
  amountPaisa: number;
  tone: "outstanding" | "advance" | "settled";
}

/**
 * The header summary for one party's all-time balance.
 * Internal sign (unchanged): positive = still outstanding
 * (customer: to receive; supplier: to pay), negative = advance /
 * overpaid, labelled plainly the opposite way.
 */
export function ledgerBalanceSummary(
  partyKind: LedgerPartyKind,
  balancePaisa: number,
): LedgerBalanceSummary {
  const amountPaisa = Math.abs(balancePaisa);
  if (balancePaisa > 0) {
    return partyKind === "customer"
      ? { label: "To receive from customer", shortLabel: "To receive", amountPaisa, tone: "outstanding" }
      : { label: "To pay supplier", shortLabel: "To pay", amountPaisa, tone: "outstanding" };
  }
  if (balancePaisa < 0) {
    return partyKind === "customer"
      ? {
          label: "Advance from customer — to pay back",
          shortLabel: "Advance from customer",
          amountPaisa,
          tone: "advance",
        }
      : {
          label: "Advance paid to supplier — to receive back",
          shortLabel: "Advance paid",
          amountPaisa,
          tone: "advance",
        };
  }
  return partyKind === "customer"
    ? { label: "Settled — nothing to receive", shortLabel: "Settled", amountPaisa: 0, tone: "settled" }
    : { label: "Settled — nothing to pay", shortLabel: "Settled", amountPaisa: 0, tone: "settled" };
}

const LEDGER_UUID_RE =
  /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g;

/** Remove every UUID from a ledger text and tidy the punctuation
 *  and spacing left behind. A UUID means nothing to the reader —
 *  it must never reach the ledger screen, print or CSV. */
export function stripLedgerUuids(text: string): string {
  return text
    .replace(LEDGER_UUID_RE, "")
    .replace(/\s+([:;,.—-])/g, "$1")
    .replace(/\(\s*\)/g, "")
    .replace(/\s{2,}/g, " ")
    .replace(/^[\s:;,.—-]+|[\s:;,.—-]+$/g, "")
    .trim();
}

/**
 * Plain-English Type word for one ledger row. A void / return
 * adjustment says so plainly instead of a bare "Adjustment".
 */
export function plainLedgerEntryLabel(
  kind: string,
  note?: string | null,
  fallbackLabel?: string,
): string {
  const text = (note ?? "").toLowerCase();
  if (kind === "adjustment") {
    if (text.includes("void")) return "Void Adjustment";
    if (text.includes("return")) return "Return Adjustment";
    return "Adjustment";
  }
  return fallbackLabel ?? kind;
}

/**
 * Plain-English Description for one ledger row — no UUIDs, no
 * internal wording, on screen, print and CSV alike. Known system
 * notes (void / return credit reversals written with the sale's
 * UUID) are rewritten in plain words; any other note is shown as
 * written, minus any UUID it happens to carry. An empty
 * adjustment still explains which way it moved the balance.
 */
export function plainLedgerEntryDescription(args: {
  partyKind: LedgerPartyKind;
  kind: string;
  amountPaisa: number;
  note?: string | null;
}): string {
  const note = (args.note ?? "").trim();
  const lower = note.toLowerCase();
  // "Void of sale <uuid>: credit reversed" (and the plain note
  // new voids write) — the bill was cancelled, so its credit
  // amount came off the customer's balance.
  if (args.kind === "adjustment" && lower.includes("void")) {
    return "Bill voided — amount removed from customer balance";
  }
  // "Return <no> of sale <uuid>: credit reversed" /
  // "Manual return <no>: credit reversed" — keep the return
  // number (the reader's reference), drop the sale UUID.
  const returnMatch = note.match(/^(manual return|return)\s+([A-Za-z0-9/-]+)/i);
  if (args.kind === "adjustment" && returnMatch && lower.includes("credit reversed")) {
    const word = returnMatch[1].toLowerCase().startsWith("manual")
      ? "Manual return"
      : "Return";
    return `${word} ${returnMatch[2]} — amount removed from customer balance`;
  }
  const cleaned = stripLedgerUuids(note);
  if (cleaned) return cleaned;
  if (args.kind === "adjustment") {
    if (args.partyKind === "customer") {
      return args.amountPaisa < 0
        ? "Adjustment — amount removed from customer balance"
        : "Adjustment — amount added to customer balance";
    }
    return args.amountPaisa < 0
      ? "Adjustment — amount removed from supplier balance"
      : "Adjustment — amount added to supplier balance";
  }
  return "";
}
