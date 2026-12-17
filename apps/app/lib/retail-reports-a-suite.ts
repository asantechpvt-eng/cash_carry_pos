// Retail Reports A-suite (Candela C6, 175) — the pure core for the
// formal A-reports: customer ageing (A-25), card-by-bank (A-22 /
// A-26), bank summary (A-27), income statement (A-01), net inventory
// worth (A-02) and combined receivable/payable (A-05). No DB, no
// server imports, so lib/retail-reports-a-suite.test.ts can cover
// this file directly with node --test. The stores and the API routes
// share exactly one set of rules with the UI.
//
// Money is integer paisa everywhere. Every report carries its
// reconciliation rule in its header comment — a report total that
// disagreed with its source ledger would be a lie about what is
// owed or earned, so the tests pin each tie.

import {
  ageSupplierPayable,
  type AgeingBucket,
  type SupplierLedgerActivityLike,
} from "./retail-ledgers.ts";

// ---------------------------------------------------------------------------
// A-25 — Customer ageing (receivable)
// ---------------------------------------------------------------------------

export interface CreditEntryLike {
  kind: string;
  amount_paisa: number;
  created_at: string | Date;
}

export const CUSTOMER_AGEING_LABELS: Record<AgeingBucket["key"], string> = {
  current: "Current (0–30 days)",
  "31_60": "31–60 days",
  "61_90": "61–90 days",
  over_90: "Over 90 days",
};

/**
 * Age one customer's receivable with the SAME FIFO rule as the
 * supplier ageing (A-24, lib/retail-ledgers.ts ageSupplierPayable):
 * payments settle the OLDEST open lots first, so a payment made
 * today never hides a 90-day-old bill. Credit entries map onto the
 * supplier-activity shape — a credit_sale is a debt, a payment is a
 * credit (stored negative, so its magnitude is taken), openings and
 * adjustments are signed debts/credits at their own date.
 *
 * The four buckets always sum exactly to the all-time outstanding
 * (SUM of the signed entries) when it is positive; a customer who
 * has overpaid ages to all-zero buckets.
 */
export function ageCustomerReceivable(
  entries: readonly CreditEntryLike[],
  now: Date = new Date(),
): { buckets: AgeingBucket[]; totalPaisa: number } {
  const activity: SupplierLedgerActivityLike[] = [];
  for (const e of entries) {
    const amount = Number(e.amount_paisa);
    if (e.kind === "credit_sale") {
      activity.push({ kind: "purchase", amount_paisa: amount, created_at: e.created_at });
    } else if (e.kind === "payment") {
      activity.push({ kind: "payment", amount_paisa: -amount, created_at: e.created_at });
    } else if (e.kind === "opening" || e.kind === "adjustment") {
      activity.push({ kind: e.kind, amount_paisa: amount, created_at: e.created_at });
    }
    // Unknown kinds are ignored — the ledger only ever writes the
    // four kinds above; an unknown kind must not age money that
    // does not exist.
  }
  const aged = ageSupplierPayable(activity, now);
  return {
    buckets: aged.buckets.map((b) => ({
      key: b.key,
      label: CUSTOMER_AGEING_LABELS[b.key],
      amountPaisa: b.amountPaisa,
    })),
    totalPaisa: aged.totalPaisa,
  };
}

// ---------------------------------------------------------------------------
// A-22 / A-26 — Card sales by bank
// ---------------------------------------------------------------------------

export interface CardBankRow {
  /** (218) "card" and "bank_transfer" are separate figures — never
   *  merged into one amount (owner Dec 9). Legacy rows without a
   *  method read as card (the report's original subject). */
  method?: "card" | "bank_transfer";
  /** Business date (PKT) of the sale leg, YYYY-MM-DD. */
  date: string;
  /** Bank id, or null for a card / bank-transfer leg with no bank recorded. */
  bank_id: string | null;
  bank_name: string | null;
  amount_paisa: number;
  bills: number;
}

export const UNASSIGNED_BANK_ID = "__unassigned__";
export const UNASSIGNED_BANK_LABEL = "Unassigned (no bank recorded)";

export interface CardBankTotal {
  bank_id: string;
  bank_name: string;
  /** (218) Card rows and Bank Transfer rows are separate lines. */
  method: "card" | "bank_transfer";
  amount_paisa: number;
  bills: number;
}

export interface CardBankDay {
  date: string;
  banks: CardBankTotal[];
  day_total_paisa: number;
  day_bills: number;
}

export interface CardBankGrouped {
  by_day: CardBankDay[];
  by_bank: CardBankTotal[];
  /** Separate channel totals — shown before any grand total. */
  card_total_paisa: number;
  bank_transfer_total_paisa: number;
  grand_total_paisa: number;
  grand_bills: number;
}

function bankKey(row: CardBankRow): string {
  return row.bank_id ?? UNASSIGNED_BANK_ID;
}

function bankLabel(row: CardBankRow): string {
  return row.bank_id ? (row.bank_name ?? "Unknown bank") : UNASSIGNED_BANK_LABEL;
}

/**
 * Group flattened card / bank-transfer legs (one row per leg —
 * the store flattens single-method sales and split legs) into the
 * day-wise view (A-22) and the per-bank view (A-26). The two views
 * are the same rows grouped two ways, so their grand totals can
 * never disagree: Σ by_day == Σ by_bank == Σ rows.
 */
export function groupCardSalesByBank(
  rows: readonly CardBankRow[],
): CardBankGrouped {
  const byDayMap = new Map<string, Map<string, CardBankTotal>>();
  const byBankMap = new Map<string, CardBankTotal>();
  let grandTotal = 0;
  let grandBills = 0;
  let cardTotal = 0;
  let bankTransferTotal = 0;
  for (const row of rows) {
    const amount = Number(row.amount_paisa);
    const bills = Number(row.bills);
    const method = row.method ?? "card";
    grandTotal += amount;
    grandBills += bills;
    if (method === "card") cardTotal += amount;
    else bankTransferTotal += amount;
    // (218) Group by bank AND method: a card leg and a bank-transfer
    // leg on the same bank are two lines, never one merged amount.
    const key = `${bankKey(row)}::${method}`;
    const label = bankLabel(row);
    const day = byDayMap.get(row.date) ?? new Map<string, CardBankTotal>();
    const dayBank = day.get(key) ?? { bank_id: bankKey(row), bank_name: label, method, amount_paisa: 0, bills: 0 };
    dayBank.amount_paisa += amount;
    dayBank.bills += bills;
    day.set(key, dayBank);
    byDayMap.set(row.date, day);
    const bank = byBankMap.get(key) ?? { bank_id: bankKey(row), bank_name: label, method, amount_paisa: 0, bills: 0 };
    bank.amount_paisa += amount;
    bank.bills += bills;
    byBankMap.set(key, bank);
  }
  const by_day: CardBankDay[] = [...byDayMap.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([date, banks]) => {
      const list = [...banks.values()].sort((x, y) => y.amount_paisa - x.amount_paisa);
      return {
        date,
        banks: list,
        day_total_paisa: list.reduce((s, b) => s + b.amount_paisa, 0),
        day_bills: list.reduce((s, b) => s + b.bills, 0),
      };
    });
  const by_bank: CardBankTotal[] = [...byBankMap.values()].sort(
    (x, y) => y.amount_paisa - x.amount_paisa,
  );
  return { by_day, by_bank, card_total_paisa: cardTotal, bank_transfer_total_paisa: bankTransferTotal, grand_total_paisa: grandTotal, grand_bills: grandBills };
}

// ---------------------------------------------------------------------------
// A-27 — Day-wise bank summary
// ---------------------------------------------------------------------------

export interface BankMovementRow {
  /** Business date (PKT), YYYY-MM-DD. */
  date: string;
  bank_id: string | null;
  bank_name: string | null;
  /** What reached the bank: "card" (card sale leg), "bank_transfer" or "deposit".
   *  (Dec 12, owner: receiving was missing) "receiving_bank_transfer" /
   *  "receiving_card" are till receivings that landed in a bank / the Card Bank —
   *  they are bank money exactly like a transfer or a card sale, never a deposit. */
  kind: "card" | "bank_transfer" | "deposit" | "supplier_payment" | "customer_receipt" | "card_supplier_payment" | "card_customer_receipt" | "expense_payment" | "card_expense_payment" | "receiving_bank_transfer" | "receiving_card" | "head_office_payment" | "card_head_office_payment";
  amount_paisa: number;
}

export interface BankDaySummary {
  date: string;
  bank_id: string;
  bank_name: string;
  card_paisa: number;
  bank_transfer_paisa: number;
  deposit_paisa: number;
  /** (213) Supplier paid from bank — negative, money OUT. */
  supplier_payment_paisa: number;
  /** (213) Customer khata receipt into bank — money IN. */
  customer_receipt_paisa: number;
  /** (218) Card-channel supplier payment OUT of the Card Bank. */
  card_supplier_payment_paisa: number;
  /** (218) Card-channel customer receipt INTO the Card Bank. */
  card_customer_receipt_paisa: number;
  /** (219) Expense paid from bank — negative, money OUT. */
  expense_payment_paisa: number;
  /** (219) Expense paid by card — OUT of the Card Bank. */
  card_expense_payment_paisa: number;
  /** (Dec 12) Till receiving by Bank Transfer INTO this bank. */
  receiving_bank_transfer_paisa: number;
  /** (Dec 12) Till receiving by Card INTO the Card Bank. */
  receiving_card_paisa: number;
  /** (Mix4 B) Head Office paid by Bank Transfer — negative, OUT. */
  head_office_payment_paisa: number;
  /** (Mix4 B) Head Office paid by Card — OUT of the Card Bank. */
  card_head_office_payment_paisa: number;
  /** Card channel net (card sales + card receipts + card supplier
   *  payments) — separate from the bank channel, never merged. */
  card_total_paisa: number;
  /** Bank channel net (transfer + deposits + receipts + supplier). */
  bank_total_paisa: number;
  total_paisa: number;
}

export interface BankSummaryGrouped {
  by_day: { date: string; banks: BankDaySummary[]; day_total_paisa: number }[];
  totals: { card_paisa: number; bank_transfer_paisa: number; deposit_paisa: number; supplier_payment_paisa: number; customer_receipt_paisa: number; card_supplier_payment_paisa: number; card_customer_receipt_paisa: number; expense_payment_paisa: number; card_expense_payment_paisa: number; receiving_bank_transfer_paisa: number; receiving_card_paisa: number; head_office_payment_paisa: number; card_head_office_payment_paisa: number; card_total_paisa: number; bank_total_paisa: number; total_paisa: number };
}

/**
 * Day-wise bank summary: for each day, each bank, what reached it —
 * card sales, bank transfers, bank deposits and till receivings by
 * bank transfer / card. A deposit or a card/transfer leg with no bank
 * recorded lands under "Unassigned (no bank recorded)" so the summary
 * still ties to the day's money. Σ day totals == Σ rows, pinned by tests.
 */
export function summarizeBankDays(
  rows: readonly BankMovementRow[],
): BankSummaryGrouped {
  const map = new Map<string, BankDaySummary>();
  const totals = { card_paisa: 0, bank_transfer_paisa: 0, deposit_paisa: 0, supplier_payment_paisa: 0, customer_receipt_paisa: 0, card_supplier_payment_paisa: 0, card_customer_receipt_paisa: 0, expense_payment_paisa: 0, card_expense_payment_paisa: 0, receiving_bank_transfer_paisa: 0, receiving_card_paisa: 0, head_office_payment_paisa: 0, card_head_office_payment_paisa: 0, card_total_paisa: 0, bank_total_paisa: 0, total_paisa: 0 };
  for (const row of rows) {
    const amount = Number(row.amount_paisa);
    const key = `${row.date}::${row.bank_id ?? UNASSIGNED_BANK_ID}`;
    const entry = map.get(key) ?? {
      date: row.date,
      bank_id: row.bank_id ?? UNASSIGNED_BANK_ID,
      bank_name: row.bank_id ? (row.bank_name ?? "Unknown bank") : UNASSIGNED_BANK_LABEL,
      card_paisa: 0,
      bank_transfer_paisa: 0,
      deposit_paisa: 0,
      supplier_payment_paisa: 0,
      customer_receipt_paisa: 0,
      card_supplier_payment_paisa: 0,
      card_customer_receipt_paisa: 0,
      expense_payment_paisa: 0,
      card_expense_payment_paisa: 0,
      receiving_bank_transfer_paisa: 0,
      receiving_card_paisa: 0,
      head_office_payment_paisa: 0,
      card_head_office_payment_paisa: 0,
      card_total_paisa: 0,
      bank_total_paisa: 0,
      total_paisa: 0,
    };
    if (row.kind === "card") entry.card_paisa += amount;
    else if (row.kind === "bank_transfer") entry.bank_transfer_paisa += amount;
    else if (row.kind === "supplier_payment") entry.supplier_payment_paisa += amount;
    else if (row.kind === "customer_receipt") entry.customer_receipt_paisa += amount;
    else if (row.kind === "card_supplier_payment") entry.card_supplier_payment_paisa += amount;
    else if (row.kind === "card_customer_receipt") entry.card_customer_receipt_paisa += amount;
    else if (row.kind === "expense_payment") entry.expense_payment_paisa += amount;
    else if (row.kind === "card_expense_payment") entry.card_expense_payment_paisa += amount;
    else if (row.kind === "receiving_bank_transfer") entry.receiving_bank_transfer_paisa += amount;
    else if (row.kind === "receiving_card") entry.receiving_card_paisa += amount;
    else if (row.kind === "head_office_payment") entry.head_office_payment_paisa += amount;
    else if (row.kind === "card_head_office_payment") entry.card_head_office_payment_paisa += amount;
    else entry.deposit_paisa += amount;
    // (218) Card net and Bank net are kept apart on every row.
    // Receiving by card is card-channel money; receiving by bank
    // transfer is bank-channel money — same split as sales.
    if (row.kind.startsWith("card") || row.kind === "receiving_card") entry.card_total_paisa += amount;
    else entry.bank_total_paisa += amount;
    entry.total_paisa += amount;
    map.set(key, entry);
    if (row.kind === "card") totals.card_paisa += amount;
    else if (row.kind === "bank_transfer") totals.bank_transfer_paisa += amount;
    else if (row.kind === "supplier_payment") totals.supplier_payment_paisa += amount;
    else if (row.kind === "customer_receipt") totals.customer_receipt_paisa += amount;
    else if (row.kind === "card_supplier_payment") totals.card_supplier_payment_paisa += amount;
    else if (row.kind === "card_customer_receipt") totals.card_customer_receipt_paisa += amount;
    else if (row.kind === "expense_payment") totals.expense_payment_paisa += amount;
    else if (row.kind === "card_expense_payment") totals.card_expense_payment_paisa += amount;
    else if (row.kind === "receiving_bank_transfer") totals.receiving_bank_transfer_paisa += amount;
    else if (row.kind === "receiving_card") totals.receiving_card_paisa += amount;
    else if (row.kind === "head_office_payment") totals.head_office_payment_paisa += amount;
    else if (row.kind === "card_head_office_payment") totals.card_head_office_payment_paisa += amount;
    else totals.deposit_paisa += amount;
    if (row.kind.startsWith("card") || row.kind === "receiving_card") totals.card_total_paisa += amount;
    else totals.bank_total_paisa += amount;
    totals.total_paisa += amount;
  }
  const byDayMap = new Map<string, BankDaySummary[]>();
  for (const entry of map.values()) {
    const list = byDayMap.get(entry.date) ?? [];
    list.push(entry);
    byDayMap.set(entry.date, list);
  }
  const by_day = [...byDayMap.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([date, banks]) => {
      const sorted = banks.sort((x, y) => y.total_paisa - x.total_paisa);
      return {
        date,
        banks: sorted,
        day_total_paisa: sorted.reduce((s, b) => s + b.total_paisa, 0),
      };
    });
  return { by_day, totals };
}

// ---------------------------------------------------------------------------
// A-01 — Formal income statement
// ---------------------------------------------------------------------------

export interface IncomeStatementFigures {
  /** Completed, non-void bills in the range. */
  bills: number;
  /** Σ subtotal_paisa — the gross of every bill before discounts. */
  gross_paisa: number;
  /** Σ discount_paisa — line + bill + scheme + loyalty discounts, ALL folded into this one column by the sale store (037 identity). */
  discount_paisa: number;
  /** Σ scheme_discount_paisa — informational only: already inside discount_paisa, shown as a breakdown line, never subtracted twice. */
  scheme_discount_paisa: number;
  /** Σ loyalty_redeem_paisa — informational only: already inside discount_paisa. */
  loyalty_redeem_paisa: number;
  /** Σ returned_paisa — returns netting the range's sales (C5 denormalized). */
  returns_paisa: number;
  /** Σ tax_paisa — sales tax collected on the range's bills. */
  tax_paisa: number;
  /** Σ receipt_adjustment_paisa — signed receipt tweaks (C5). */
  adjustments_paisa: number;
  /** Cost of the goods sold, at actual batch cost. */
  cogs_paisa: number;
  /** Batch cost of the goods returned (nets the COGS). */
  cogs_returned_paisa: number;
  /** Expenses in the range by category (active rows only). */
  expenses_by_category: { category: string; total_paisa: number }[];
  /** Other income in the range (hand-entered profit the till did not capture). */
  manual_profits_paisa: number;
  /**
   * Stock audit variance in the range, valued at batch cost:
   * signed net (surplus − shortage) in paisa — a shortage is
   * stock the count found missing (a loss), a surplus is stock
   * the count found extra (a gain). Sourced from
   * retail_stock_adjustments rows with reason_code
   * 'count_variance' (stock count finalize) or 'audit_variance'
   * (Audit Stock line apply) — the two flows write different
   * codes for the same audit result, so both count here;
   * standalone adjustments (damage, expiry, theft,
   * correction, …) are NOT in this figure.
   */
  stock_audit_variance_paisa: number;
  /** Shortage half of the variance (≥ 0 paisa at batch cost). */
  stock_audit_shortage_paisa: number;
  /** Surplus half of the variance (≥ 0 paisa at batch cost). */
  stock_audit_surplus_paisa: number;
  /**
   * Cash Shortage in the range (≥ 0 paisa): counted cash less than
   * expected at Shift Close — a "Cash Shortage" expense (head
   * 5060) that lowers net income. It is already inside
   * expenses_by_category under that category; the statement breaks
   * it out as its own line and must NOT subtract it twice.
   */
  cash_shortage_paisa: number;
  /**
   * Cash Extra in the range (≥ 0 paisa): counted cash more than
   * expected at Shift Close — a "Cash Extra" manual profit (head
   * 4040, Other Income) that raises net income. It is already
   * inside manual_profits_paisa; the statement breaks it out as
   * its own line and must NOT add it twice.
   */
  cash_extra_paisa: number;
  /** (Dec 12, owner: receiving was missing) Till receiving credited
   *  to an income head (Scrap, Delivery Income, Other Income, or a
   *  custom income type) in the range. Head Office receiving is NOT
   *  here — it credits Owner's Equity (3000), never income. Absent
   *  on old callers = 0, never double-counted with manual profits. */
  receiving_income_paisa?: number;
}

export interface IncomeStatementLine {
  label: string;
  amount_paisa: number;
  /** A subtotal / total row (bold in the formal layout). */
  bold?: boolean;
  /** A note under the line (e.g. the returns tax-share footnote). */
  note?: string;
  /**
   * Record Type — what kind of record this line comes from
   * (Sale, Return, Expense, Stock Audit, Other Income, Total).
   * Shown as the "Record Type" column on A-01 so every line is
   * labelled by its source.
   */
  record_type: string;
}

export interface IncomeStatement {
  lines: IncomeStatementLine[];
  net_revenue_paisa: number;
  gross_profit_paisa: number;
  total_expenses_paisa: number;
  /** Signed stock audit variance in the range (surplus − shortage, at batch cost). */
  stock_audit_variance_paisa: number;
  net_income_paisa: number;
}

/** Format paisa as plain "Rs 1,234.56" for a line note (no helper lives in this pure module). */
function formatRs(paisa: number): string {
  return `Rs ${(paisa / 100).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * The formal income statement over store-supplied figures.
 * Revenue is ex-tax: tax collected is its own line (the shop files
 * it separately). Returns net the range's sales — the returned
 * figure includes any sales-tax share on the returned lines, so
 * with GST off (the usual retail setting) the statement is exact;
 * the footnote says so plainly when tax is involved.
 */
export function buildIncomeStatement(
  f: IncomeStatementFigures,
): IncomeStatement {
  // discount_paisa already folds in scheme + loyalty (the sale
  // store's combinedDiscountPaisa) — the two are breakdown lines
  // only and are NEVER subtracted a second time.
  const totalDiscounts = f.discount_paisa;
  const netRevenue =
    f.gross_paisa - totalDiscounts - f.returns_paisa - f.tax_paisa + f.adjustments_paisa;
  const netCogs = f.cogs_paisa - f.cogs_returned_paisa;
  const grossProfit = netRevenue - netCogs;
  // Stock audit variance: a shortage is stock the count found
  // missing (a loss, lowers net income), a surplus is stock the
  // count found extra (a gain, raises net income). It sits between
  // gross profit and expenses — it is a stock result, not an
  // operating expense, and not part of revenue or COGS.
  const auditVariance = f.stock_audit_variance_paisa;
  const totalExpenses = f.expenses_by_category.reduce(
    (s, e) => s + e.total_paisa,
    0,
  );
  const netIncome = grossProfit + auditVariance - totalExpenses + f.manual_profits_paisa + (f.receiving_income_paisa ?? 0);
  // Cash Shortage / Cash Extra are breakouts, not additions: the
  // shortage already sits inside expenses_by_category (category
  // "Cash Shortage") and the extra already sits inside
  // manual_profits_paisa — so the generic lines below exclude them
  // and the totals above stay exact.
  const otherExpenses = f.expenses_by_category.filter((e) => e.category !== "Cash Shortage");
  const otherManualProfits = f.manual_profits_paisa - f.cash_extra_paisa;
  const lines: IncomeStatementLine[] = [
    { label: "Gross sales", amount_paisa: f.gross_paisa, record_type: "Sale" },
    { label: "Less: Discounts", amount_paisa: -totalDiscounts, record_type: "Sale" },
    { label: "  of which: Scheme discounts", amount_paisa: -f.scheme_discount_paisa, note: "Included in Discounts above — shown for detail, not subtracted twice.", record_type: "Sale" },
    { label: "  of which: Loyalty redeemed", amount_paisa: -f.loyalty_redeem_paisa, note: "Included in Discounts above — shown for detail, not subtracted twice.", record_type: "Sale" },
    { label: "Less: Returns", amount_paisa: -f.returns_paisa, note: "Returns include any sales-tax share on the returned lines; with GST off the figure is exact.", record_type: "Return" },
    { label: "Less: Sales tax collected", amount_paisa: -f.tax_paisa, record_type: "Sale" },
    { label: "Receipt adjustments", amount_paisa: f.adjustments_paisa, record_type: "Sale" },
    { label: "Net revenue", amount_paisa: netRevenue, bold: true, record_type: "Total" },
    { label: "Less: Cost of goods sold", amount_paisa: -netCogs, record_type: "Sale" },
    { label: "Gross profit", amount_paisa: grossProfit, bold: true, record_type: "Total" },
    {
      label: "Stock audit variance",
      amount_paisa: auditVariance,
      note: `Shortage ${formatRs(f.stock_audit_shortage_paisa)} · Surplus ${formatRs(f.stock_audit_surplus_paisa)}, valued at batch cost from finalized stock counts. A shortage lowers net income; a surplus raises it.`,
      record_type: "Stock Audit",
    },
    ...otherExpenses.map((e) => ({
      label: `Less: ${e.category}`,
      amount_paisa: -e.total_paisa,
      record_type: "Expense",
    })),
    {
      label: "Less: Cash Shortage",
      amount_paisa: -f.cash_shortage_paisa,
      note: "Counted cash less than expected at Shift Close (head 5060). Included in Total expenses below — shown here on its own line, not subtracted twice.",
      record_type: "Cash Shortage",
    },
    { label: "Total expenses", amount_paisa: -totalExpenses, bold: true, record_type: "Total" },
    {
      label: "Add: Cash Extra",
      amount_paisa: f.cash_extra_paisa,
      note: "Counted cash more than expected at Shift Close (head 4040, Other Income). Already inside Other income below — shown here on its own line, not added twice.",
      record_type: "Cash Extra",
    },
    { label: "Add: Other income", amount_paisa: otherManualProfits, record_type: "Other Income" },
    { label: "Add: Receiving income", amount_paisa: f.receiving_income_paisa ?? 0, note: "Till receiving typed to an income head (Scrap, Delivery Income, Other Income). Head Office receiving is not income — it credits Owner's Equity.", record_type: "Receiving" },
    { label: "Net income", amount_paisa: netIncome, bold: true, record_type: "Total" },
  ];
  return {
    lines,
    net_revenue_paisa: netRevenue,
    gross_profit_paisa: grossProfit,
    total_expenses_paisa: totalExpenses,
    stock_audit_variance_paisa: auditVariance,
    net_income_paisa: netIncome,
  };
}

// ---------------------------------------------------------------------------
// A-02 — Net inventory worth
// ---------------------------------------------------------------------------

export interface InventoryWorthRow {
  product_id: string;
  name: string;
  /** False for a deleted/inactive product that still holds stock —
   *  its batches still count in A-02 (audit Dec 15), labelled. */
  is_active?: boolean;
  sku: string;
  category: string;
  unit: string;
  qty_on_hand: number;
  cost_value_paisa: number;
  retail_price_paisa: number;
}

export interface InventoryWorthLine extends InventoryWorthRow {
  retail_value_paisa: number;
  margin_paisa: number;
  margin_percent: number | null;
}

export interface InventoryWorthSummary {
  lines: InventoryWorthLine[];
  total_qty: number;
  total_cost_paisa: number;
  total_retail_paisa: number;
  total_margin_paisa: number;
}

/**
 * Net inventory worth: what the stock on hand cost, what it would
 * sell for at the retail price, and the margin between them. Retail
 * value is qty × current retail price (rounded per line); the totals
 * are Σ lines, so the footer ties exactly to the rows above it.
 */
export function summarizeInventoryWorth(
  rows: readonly InventoryWorthRow[],
): InventoryWorthSummary {
  const lines: InventoryWorthLine[] = rows.map((r) => {
    const retailValue = Math.round(r.qty_on_hand * r.retail_price_paisa);
    const margin = retailValue - r.cost_value_paisa;
    return {
      ...r,
      retail_value_paisa: retailValue,
      margin_paisa: margin,
      margin_percent:
        retailValue > 0 ? Math.round((margin / retailValue) * 1000) / 10 : null,
    };
  });
  return {
    lines,
    total_qty: lines.reduce((s, l) => s + l.qty_on_hand, 0),
    total_cost_paisa: lines.reduce((s, l) => s + l.cost_value_paisa, 0),
    total_retail_paisa: lines.reduce((s, l) => s + l.retail_value_paisa, 0),
    total_margin_paisa: lines.reduce((s, l) => s + l.margin_paisa, 0),
  };
}

// ---------------------------------------------------------------------------
// A-05 — Combined receivable / payable
// ---------------------------------------------------------------------------

export interface ReceivablePayableFigures {
  receivable_paisa: number;
  payable_paisa: number;
}

/**
 * The combined position: what customers owe the shop, what the shop
 * owes suppliers, and the net. A positive net means the shop is
 * owed more than it owes.
 */
export function combineReceivablePayable(
  f: ReceivablePayableFigures,
): { receivable_paisa: number; payable_paisa: number; net_position_paisa: number } {
  return {
    receivable_paisa: f.receivable_paisa,
    payable_paisa: f.payable_paisa,
    net_position_paisa: f.receivable_paisa - f.payable_paisa,
  };
}

/** (185, Candela completion T2) One customer group's receivable
 *  subtotal — Candela's group-wise outstanding on A-05. */
export interface ReceivableGroupSummary {
  /** The group name, or "No group" for customers without one. */
  group: string;
  customers: number;
  outstanding_paisa: number;
}

/**
 * Group-wise receivable: subtotals per customer group over the
 * SAME rows the A-05 customer table shows (so the subtotals sum
 * to the receivable total exactly). Blank groups collect under
 * "No group". Sorted by outstanding, largest first.
 */
export function summarizeReceivableByGroup(
  rows: readonly { group_name?: string | null; outstanding_paisa: number }[],
): ReceivableGroupSummary[] {
  const byGroup = new Map<string, ReceivableGroupSummary>();
  for (const r of rows) {
    const key = (r.group_name ?? "").trim() || "No group";
    const cur = byGroup.get(key) ?? { group: key, customers: 0, outstanding_paisa: 0 };
    cur.customers += 1;
    cur.outstanding_paisa += r.outstanding_paisa;
    byGroup.set(key, cur);
  }
  return [...byGroup.values()].sort(
    (a, b) => b.outstanding_paisa - a.outstanding_paisa || a.group.localeCompare(b.group),
  );
}
