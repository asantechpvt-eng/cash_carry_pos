// Retail Reports C7 — the audit extras (A-21, A-09, A-10, A-23,
// G product profit/margin, H customer sales/visit analysis,
// B audit trail). Pure core, same shape as
// the C6 A-suite lib: no DB, no server imports, so
// lib/retail-reports-c7.test.ts covers this file directly with
// node --test. Money is integer paisa everywhere.
//
// Reconciliation rules (pinned by tests):
//   A-21: Σ day totals == Σ by-bank == Σ deposits.
//   A-09: the running balance starts at the all-time outstanding
//     before `from` and each row moves it by its signed amount, so
//     the last row's balance IS the outstanding at `to`.
//   A-10: Σ day totals == Σ by-supplier == Σ payments.
//   A-23: expected closing = float + inflows − outflows, per day;
//     variance = counted − expected (null when the day was never
//     counted). Range totals sum the FLOWS only; the closing,
//     counted and variance totals are the LAST day's values.
//   G: Σ net revenue == A-01 (gross − discount − returns) when
//     tax and receipt adjustments are 0 (both are bill-level, never
//     product-level); Σ gross profit == A-01 gross profit under the
//     same condition. The discount allocator is exact: Σ allocated
//     == the sale's discount_paisa, always.
//   H: Σ visits == the completed bills in the range; Σ spent ==
//     Σ bill totals − Σ returns in the range (same C5 return
//     definition as G, so H ties to A-01 net sales when tax and
//     receipt adjustments are 0).

// ---------------------------------------------------------------------------
// A-21 — Bank Deposit Summary
// ---------------------------------------------------------------------------

export interface BankDepositRow {
  date: string;
  bank_id: string | null;
  bank_name: string | null;
  amount_paisa: number;
  /** (218) Source kind; card sources form the separate Card
   *  section — card and bank figures never merge. */
  source?: string;
}

export type BankDepositChannel = "card" | "bank";

export function bankDepositChannel(source: string | undefined): BankDepositChannel {
  return source !== undefined && source.includes("card") ? "card" : "bank";
}

export interface BankDepositBankTotal {
  bank_id: string;
  bank_name: string;
  channel: BankDepositChannel;
  amount_paisa: number;
  deposits: number;
}

export interface BankDepositDay {
  date: string;
  banks: BankDepositBankTotal[];
  day_total_paisa: number;
  day_deposits: number;
}

export interface BankDepositSummary {
  by_day: BankDepositDay[];
  by_bank: BankDepositBankTotal[];
  /** (218) Separate channel totals, shown before any grand total. */
  card_total_paisa: number;
  bank_total_paisa: number;
  grand_total_paisa: number;
  grand_deposits: number;
}

export const UNASSIGNED_DEPOSIT_LABEL = "Unassigned (no bank recorded)";

/**
 * Group bank deposits (one row per deposit) into the day-wise view
 * and the per-bank view. A deposit with no bank recorded lands
 * under "Unassigned (no bank recorded)" so the summary still ties
 * to the day's money. Σ by_day == Σ by_bank == Σ rows.
 */
export function summarizeBankDeposits(
  rows: readonly BankDepositRow[],
): BankDepositSummary {
  const byDayMap = new Map<string, Map<string, BankDepositBankTotal>>();
  const byBankMap = new Map<string, BankDepositBankTotal>();
  let grandTotal = 0;
  let grandDeposits = 0;
  let cardTotal = 0;
  let bankTotal = 0;
  for (const row of rows) {
    const amount = Number(row.amount_paisa);
    const channel = bankDepositChannel(row.source);
    const bankId = row.bank_id ?? "__unassigned__";
    // (218) Group by bank AND channel — card and bank on the same
    // bank stay two lines with two totals, never one merged figure.
    const key = `${bankId}::${channel}`;
    const label = row.bank_id ? (row.bank_name ?? "Unknown bank") : UNASSIGNED_DEPOSIT_LABEL;
    grandTotal += amount;
    grandDeposits += 1;
    if (channel === "card") cardTotal += amount;
    else bankTotal += amount;
    const day = byDayMap.get(row.date) ?? new Map<string, BankDepositBankTotal>();
    const dayBank = day.get(key) ?? { bank_id: bankId, bank_name: label, channel, amount_paisa: 0, deposits: 0 };
    dayBank.amount_paisa += amount;
    dayBank.deposits += 1;
    day.set(key, dayBank);
    byDayMap.set(row.date, day);
    const bank = byBankMap.get(key) ?? { bank_id: bankId, bank_name: label, channel, amount_paisa: 0, deposits: 0 };
    bank.amount_paisa += amount;
    bank.deposits += 1;
    byBankMap.set(key, bank);
  }
  const by_day: BankDepositDay[] = [...byDayMap.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([date, banks]) => {
      const list = [...banks.values()].sort((x, y) => y.amount_paisa - x.amount_paisa);
      return {
        date,
        banks: list,
        day_total_paisa: list.reduce((s, b) => s + b.amount_paisa, 0),
        day_deposits: list.reduce((s, b) => s + b.deposits, 0),
      };
    });
  const by_bank: BankDepositBankTotal[] = [...byBankMap.values()].sort(
    (x, y) => y.amount_paisa - x.amount_paisa,
  );
  return { by_day, by_bank, card_total_paisa: cardTotal, bank_total_paisa: bankTotal, grand_total_paisa: grandTotal, grand_deposits: grandDeposits };
}

// ---------------------------------------------------------------------------
// A-09 — Date Wise Customer Receipt / Payment
// ---------------------------------------------------------------------------

export type CustomerReceiptKind = "credit_sale" | "payment" | "opening" | "adjustment";

export interface CustomerReceiptEntry {
  /** Business date (PKT) of the entry, YYYY-MM-DD. */
  date: string;
  customer_id: string;
  customer_name: string;
  kind: CustomerReceiptKind;
  /** Signed delta to outstanding, exactly as credit_transactions
   *  stores it: credit_sale / opening / positive adjustment raise
   *  it; payment (stored negative) and negative adjustment lower
   *  it. */
  amount_paisa: number;
  note: string | null;
  sale_id: string | null;
  created_at: string;
  created_by_name: string | null;
}

export interface CustomerReceiptRow extends CustomerReceiptEntry {
  /** Money received from the customer on this row (payment
   *  magnitude, 0 otherwise). */
  received_paisa: number;
  /** Money billed to the customer on this row (credit_sale amount,
   *  0 otherwise). */
  billed_paisa: number;
  /** Outstanding after this row (running balance). */
  balance_paisa: number;
}

export interface CustomerReceiptDay {
  date: string;
  billed_paisa: number;
  received_paisa: number;
  adjustments_paisa: number;
  openings_paisa: number;
  closing_balance_paisa: number;
}

export interface CustomerReceiptCustomer {
  customer_id: string;
  customer_name: string;
  billed_paisa: number;
  received_paisa: number;
  net_paisa: number;
}

export interface CustomerReceiptSummary {
  rows: CustomerReceiptRow[];
  by_day: CustomerReceiptDay[];
  by_customer: CustomerReceiptCustomer[];
  totals: {
    billed_paisa: number;
    received_paisa: number;
    adjustments_paisa: number;
    openings_paisa: number;
    opening_balance_paisa: number;
    closing_balance_paisa: number;
  };
}

/**
 * Date-wise customer receipts and payments from the signed credit
 * ledger. The running balance starts at the all-time outstanding
 * BEFORE the range (passed in — the store computes it), and every
 * row moves it by its signed amount, so the last row's balance is
 * the outstanding at the end of `to`. Entries must arrive in
 * created_at order (the store orders them); same-timestamp rows
 * keep their input order.
 */
export function summarizeCustomerReceipts(
  entries: readonly CustomerReceiptEntry[],
  openingBalancePaisa: number,
): CustomerReceiptSummary {
  let balance = openingBalancePaisa;
  const rows: CustomerReceiptRow[] = [];
  const byDayMap = new Map<string, CustomerReceiptDay>();
  const byCustomerMap = new Map<string, CustomerReceiptCustomer>();
  let billed = 0;
  let received = 0;
  let adjustments = 0;
  let openings = 0;
  for (const e of entries) {
    const amount = Number(e.amount_paisa);
    balance += amount;
    const receivedPaisa = e.kind === "payment" ? -amount : 0;
    const billedPaisa = e.kind === "credit_sale" ? amount : 0;
    if (e.kind === "credit_sale") billed += amount;
    else if (e.kind === "payment") received += -amount;
    else if (e.kind === "adjustment") adjustments += amount;
    else if (e.kind === "opening") openings += amount;
    rows.push({ ...e, received_paisa: receivedPaisa, billed_paisa: billedPaisa, balance_paisa: balance });
    const day = byDayMap.get(e.date) ?? {
      date: e.date,
      billed_paisa: 0,
      received_paisa: 0,
      adjustments_paisa: 0,
      openings_paisa: 0,
      closing_balance_paisa: 0,
    };
    if (e.kind === "credit_sale") day.billed_paisa += amount;
    else if (e.kind === "payment") day.received_paisa += -amount;
    else if (e.kind === "adjustment") day.adjustments_paisa += amount;
    else if (e.kind === "opening") day.openings_paisa += amount;
    day.closing_balance_paisa = balance;
    byDayMap.set(e.date, day);
    const cust = byCustomerMap.get(e.customer_id) ?? {
      customer_id: e.customer_id,
      customer_name: e.customer_name,
      billed_paisa: 0,
      received_paisa: 0,
      net_paisa: 0,
    };
    if (e.kind === "credit_sale") cust.billed_paisa += amount;
    else if (e.kind === "payment") cust.received_paisa += -amount;
    cust.net_paisa += amount;
    byCustomerMap.set(e.customer_id, cust);
  }
  return {
    rows,
    by_day: [...byDayMap.values()].sort((a, b) => (a.date < b.date ? -1 : 1)),
    by_customer: [...byCustomerMap.values()].sort(
      (a, b) => b.received_paisa - a.received_paisa || a.customer_name.localeCompare(b.customer_name),
    ),
    totals: {
      billed_paisa: billed,
      received_paisa: received,
      adjustments_paisa: adjustments,
      openings_paisa: openings,
      opening_balance_paisa: openingBalancePaisa,
      closing_balance_paisa: balance,
    },
  };
}

// ---------------------------------------------------------------------------
// A-10 — Date Wise Supplier Payments
// ---------------------------------------------------------------------------

export interface SupplierPaymentRow {
  date: string;
  supplier_id: string;
  supplier_name: string;
  /** Money paid to the supplier (positive magnitude — the ledger
   *  stores payments negative). */
  amount_paisa: number;
  note: string | null;
  created_at: string;
  created_by_name: string | null;
}

export interface SupplierPaymentDay {
  date: string;
  paid_paisa: number;
  payments: number;
}

export interface SupplierPaymentSupplier {
  supplier_id: string;
  supplier_name: string;
  paid_paisa: number;
  payments: number;
}

export interface SupplierPaymentSummary {
  rows: SupplierPaymentRow[];
  by_day: SupplierPaymentDay[];
  by_supplier: SupplierPaymentSupplier[];
  grand_paid_paisa: number;
  grand_payments: number;
}

/**
 * Date-wise supplier payments. Σ by_day == Σ by_supplier == Σ
 * rows. Purchases are deliberately NOT in this report — a received
 * GRN is the purchase truth and lives on the purchases report; this
 * one is only the money paid out, so it can never double-count a
 * purchase as a payment.
 */
export function summarizeSupplierPayments(
  rows: readonly SupplierPaymentRow[],
): SupplierPaymentSummary {
  const byDayMap = new Map<string, SupplierPaymentDay>();
  const bySupplierMap = new Map<string, SupplierPaymentSupplier>();
  let grandPaid = 0;
  let grandPayments = 0;
  for (const row of rows) {
    const amount = Number(row.amount_paisa);
    grandPaid += amount;
    grandPayments += 1;
    const day = byDayMap.get(row.date) ?? { date: row.date, paid_paisa: 0, payments: 0 };
    day.paid_paisa += amount;
    day.payments += 1;
    byDayMap.set(row.date, day);
    const sup = bySupplierMap.get(row.supplier_id) ?? {
      supplier_id: row.supplier_id,
      supplier_name: row.supplier_name,
      paid_paisa: 0,
      payments: 0,
    };
    sup.paid_paisa += amount;
    sup.payments += 1;
    bySupplierMap.set(row.supplier_id, sup);
  }
  return {
    rows: [...rows],
    by_day: [...byDayMap.values()].sort((a, b) => (a.date < b.date ? -1 : 1)),
    by_supplier: [...bySupplierMap.values()].sort(
      (a, b) => b.paid_paisa - a.paid_paisa || a.supplier_name.localeCompare(b.supplier_name),
    ),
    grand_paid_paisa: grandPaid,
    grand_payments: grandPayments,
  };
}

// ---------------------------------------------------------------------------
// A-23 — Daily Cash Position
// ---------------------------------------------------------------------------

export interface CashPositionDayInput {
  date: string;
  /** Recorded opening float for the day (latest cash count per
   *  counter, summed; 0 when no float was recorded). */
  float_paisa: number;
  /** Cash sales in hand (day-close definition: what the customer
   *  handed over, capped at the bill total — partial sales count
   *  only the received part). */
  cash_sales_paisa: number;
  /** Cash legs of split sales (the split total itself is NOT cash
   *  in hand — only its cash leg is). */
  split_cash_paisa: number;
  /** Customer receipts (khata payments received at the counter). */
  customer_receipts_paisa: number;
  /** Cash handed back on line returns. */
  cash_refunds_paisa: number;
  /** Supplier payments made. */
  supplier_payments_paisa: number;
  /** Shop expenses recorded. */
  expenses_paisa: number;
  /** Safe drops taken. */
  safe_drops_paisa: number;
  /** Bank deposits made. */
  bank_deposits_paisa: number;
  /** (Dec 12, owner: receiving was missing) Till receiving taken
   *  in Cash — drawer money in, same figure as Day Close. Absent
   *  on old callers = 0. Bank/Card receiving is not drawer money
   *  and never lands here (A-21/A-27 cover it). */
  receiving_cash_paisa?: number;
  /** (Dec 12) Cash paid TO the Head Office ledger from the till —
   *  drawer money out, same figure as Day Close. Absent = 0. */
  owner_cash_out_paisa?: number;
  /** Physically counted cash (latest count per counter, summed),
   *  or null when the day was never counted. */
  counted_cash_paisa: number | null;
  /** Info only — money NOT in the drawer. */
  card_paisa: number;
  bank_transfer_paisa: number;
  credit_paisa: number;
  cod_paisa: number;
  voids_count: number;
  voids_paisa: number;
}

export interface CashPositionDay extends CashPositionDayInput {
  /** Expected cash in the drawer at the end of the day:
   *  float + cash sales + split cash legs + customer receipts
   *  + cash receiving − cash refunds − supplier payments − expenses
   *  − safe drops − bank deposits − cash paid to Head Office. */
  expected_closing_paisa: number;
  /** counted − expected; null when the day was never counted. */
  variance_paisa: number | null;
}

export interface CashPositionSummary {
  days: CashPositionDay[];
  totals: {
    float_paisa: number;
    cash_sales_paisa: number;
    split_cash_paisa: number;
    customer_receipts_paisa: number;
    cash_refunds_paisa: number;
    supplier_payments_paisa: number;
    expenses_paisa: number;
    safe_drops_paisa: number;
    bank_deposits_paisa: number;
    receiving_cash_paisa: number;
    owner_cash_out_paisa: number;
    expected_closing_paisa: number;
    counted_cash_paisa: number | null;
    variance_paisa: number | null;
    card_paisa: number;
    bank_transfer_paisa: number;
    credit_paisa: number;
    cod_paisa: number;
    voids_count: number;
    voids_paisa: number;
  };
}

/**
 * Daily cash position: one row per day, the cash that should be in
 * the drawer at the end of it. The totals row sums the FLOWS only —
 * float, closing, counted and variance are stocks, so their totals
 * are the LAST day's values (a sum across days would double-count
 * the same drawer). An empty range returns zero days and null
 * closing/counted/variance totals.
 */
export function buildCashPosition(
  days: readonly CashPositionDayInput[],
): CashPositionSummary {
  const out: CashPositionDay[] = days.map((d) => {
    const expected =
      d.float_paisa +
      d.cash_sales_paisa +
      d.split_cash_paisa +
      d.customer_receipts_paisa +
      (d.receiving_cash_paisa ?? 0) -
      d.cash_refunds_paisa -
      d.supplier_payments_paisa -
      d.expenses_paisa -
      d.safe_drops_paisa -
      d.bank_deposits_paisa -
      (d.owner_cash_out_paisa ?? 0);
    return {
      ...d,
      expected_closing_paisa: expected,
      variance_paisa: d.counted_cash_paisa === null ? null : d.counted_cash_paisa - expected,
    };
  });
  const sum = (f: (d: CashPositionDay) => number) => out.reduce((s, d) => s + f(d), 0);
  const last = out.length > 0 ? out[out.length - 1] : null;
  return {
    days: out,
    totals: {
      float_paisa: last?.float_paisa ?? 0,
      cash_sales_paisa: sum((d) => d.cash_sales_paisa),
      split_cash_paisa: sum((d) => d.split_cash_paisa),
      customer_receipts_paisa: sum((d) => d.customer_receipts_paisa),
      cash_refunds_paisa: sum((d) => d.cash_refunds_paisa),
      supplier_payments_paisa: sum((d) => d.supplier_payments_paisa),
      expenses_paisa: sum((d) => d.expenses_paisa),
      safe_drops_paisa: sum((d) => d.safe_drops_paisa),
      bank_deposits_paisa: sum((d) => d.bank_deposits_paisa),
      receiving_cash_paisa: sum((d) => d.receiving_cash_paisa ?? 0),
      owner_cash_out_paisa: sum((d) => d.owner_cash_out_paisa ?? 0),
      expected_closing_paisa: last?.expected_closing_paisa ?? 0,
      counted_cash_paisa: last?.counted_cash_paisa ?? null,
      variance_paisa: last?.variance_paisa ?? null,
      card_paisa: sum((d) => d.card_paisa),
      bank_transfer_paisa: sum((d) => d.bank_transfer_paisa),
      credit_paisa: sum((d) => d.credit_paisa),
      cod_paisa: sum((d) => d.cod_paisa),
      voids_count: sum((d) => d.voids_count),
      voids_paisa: sum((d) => d.voids_paisa),
    },
  };
}

// ---------------------------------------------------------------------------
// G — Product profit / margin
// ---------------------------------------------------------------------------

export interface ProductProfitLineInput {
  product_id: string;
  name: string;
  sku: string;
  unit: string;
  /** Base units sold, net of returns. */
  qty_sold: number;
  /** Σ line totals (gross, before bill discount). */
  gross_paisa: number;
  /** Bill discount allocated to this product (exact — see
   *  allocateBillDiscount). */
  discount_paisa: number;
  /** Returned amount (net, per the C5 return money model). */
  returns_paisa: number;
  /** Batch cost of the goods sold. */
  cogs_paisa: number;
  /** Batch cost of the goods returned. */
  cogs_returned_paisa: number;
}

export interface ProductProfitLine extends ProductProfitLineInput {
  net_revenue_paisa: number;
  net_cogs_paisa: number;
  gross_profit_paisa: number;
  margin_percent: number | null;
}

export interface ProductProfitSummary {
  lines: ProductProfitLine[];
  totals: {
    qty_sold: number;
    gross_paisa: number;
    discount_paisa: number;
    returns_paisa: number;
    net_revenue_paisa: number;
    cogs_paisa: number;
    cogs_returned_paisa: number;
    net_cogs_paisa: number;
    gross_profit_paisa: number;
    margin_percent: number | null;
  };
}

/**
 * Product-wise profit and margin, net of returns and of the bill
 * discount allocated to each product. Lines sort by gross profit
 * (best earners first); the totals are Σ lines, so the footer ties
 * exactly to the rows above it.
 */
export function summarizeProductProfit(
  lines: readonly ProductProfitLineInput[],
): ProductProfitSummary {
  const out: ProductProfitLine[] = lines.map((l) => {
    const netRevenue = l.gross_paisa - l.discount_paisa - l.returns_paisa;
    const netCogs = l.cogs_paisa - l.cogs_returned_paisa;
    const profit = netRevenue - netCogs;
    return {
      ...l,
      net_revenue_paisa: netRevenue,
      net_cogs_paisa: netCogs,
      gross_profit_paisa: profit,
      margin_percent: netRevenue > 0 ? Math.round((profit / netRevenue) * 1000) / 10 : null,
    };
  });
  out.sort((a, b) => b.gross_profit_paisa - a.gross_profit_paisa || a.name.localeCompare(b.name));
  const sum = (f: (l: ProductProfitLine) => number) => out.reduce((s, l) => s + f(l), 0);
  const totalNetRevenue = sum((l) => l.net_revenue_paisa);
  const totalProfit = sum((l) => l.gross_profit_paisa);
  return {
    lines: out,
    totals: {
      qty_sold: sum((l) => l.qty_sold),
      gross_paisa: sum((l) => l.gross_paisa),
      discount_paisa: sum((l) => l.discount_paisa),
      returns_paisa: sum((l) => l.returns_paisa),
      net_revenue_paisa: totalNetRevenue,
      cogs_paisa: sum((l) => l.cogs_paisa),
      cogs_returned_paisa: sum((l) => l.cogs_returned_paisa),
      net_cogs_paisa: sum((l) => l.net_cogs_paisa),
      gross_profit_paisa: totalProfit,
      margin_percent: totalNetRevenue > 0 ? Math.round((totalProfit / totalNetRevenue) * 1000) / 10 : null,
    },
  };
}

/**
 * Allocate one sale's bill discount across its lines, pro-rata by
 * line total, over DISCOUNTABLE lines only (a Not-For-Discount
 * product is excluded from the bill-discount base — C2 — so it
 * must never absorb discount here either). Largest-remainder
 * rounding, so Σ allocated == discount_paisa exactly, even for
 * odd paisa splits. Lines arrive in the sale's line order; the
 * remainder paisa go to the largest fractional parts first.
 */
export function allocateBillDiscount(
  lines: readonly { line_total_paisa: number; discountable: boolean }[],
  discountPaisa: number,
): number[] {
  const out = new Array<number>(lines.length).fill(0);
  const discount = Math.max(0, Math.round(discountPaisa));
  if (discount === 0) return out;
  const base = lines.reduce(
    (s, l) => s + (l.discountable ? Math.max(0, l.line_total_paisa) : 0),
    0,
  );
  if (base <= 0) return out;
  let allocated = 0;
  const remainders: { index: number; frac: number }[] = [];
  lines.forEach((l, i) => {
    if (!l.discountable || l.line_total_paisa <= 0) return;
    const exact = (discount * l.line_total_paisa) / base;
    const whole = Math.floor(exact);
    out[i] = whole;
    allocated += whole;
    remainders.push({ index: i, frac: exact - whole });
  });
  let left = discount - allocated;
  remainders.sort((a, b) => b.frac - a.frac || a.index - b.index);
  for (const r of remainders) {
    if (left <= 0) break;
    out[r.index] += 1;
    left -= 1;
  }
  return out;
}

// ---------------------------------------------------------------------------
// H — Customer sales / visit analysis (DOE audit sweep, Nov 24 2026)
// ---------------------------------------------------------------------------

export interface CustomerSaleInput {
  sale_id: string;
  customer_id: string | null;
  customer_name: string | null;
  /** Business date (PKT) of the completed sale, YYYY-MM-DD. */
  date: string;
  /** Stored bill total (gross − discount + tax + receipt
   *  adjustment — all bill-level figures live on the bill). */
  total_paisa: number;
  /** Returns made on this sale (the C5 definition — a return nets
   *  the sale's range, whenever it was made — so this report ties
   *  to the income statement's net sales). */
  returns_paisa: number;
}

export interface CustomerSalesRow {
  customer_id: string | null;
  customer_name: string;
  /** True for the single aggregate row of bills with no customer
   *  attached — "Walking Customer". It sorts with the rest and
   *  counts toward the totals, so the totals always tie to the
   *  completed sales in the range. */
  is_walk_in: boolean;
  /** Completed bills in the range — one bill is one visit. A
   *  fully-returned bill still counts as a visit: the customer
   *  did come in. */
  visits: number;
  /** Σ bill totals − Σ returns. */
  total_spent_paisa: number;
  /** total_spent / visits, rounded to the paisa. */
  avg_bill_paisa: number;
  first_visit: string;
  last_visit: string;
}

export interface CustomerSalesSummary {
  customers: CustomerSalesRow[];
  totals: {
    /** Rows in the table, including the Walking Customer row. */
    customers: number;
    visits: number;
    total_spent_paisa: number;
    avg_bill_paisa: number;
  };
}

/**
 * Customer sales / visit analysis: per customer, how many bills
 * (visits), how much spent net of returns, the average bill, and
 * the first/last visit in the range. Top spenders first. The
 * totals tie exactly: Σ visits == the completed bills in the
 * range, Σ spent == Σ bill totals − Σ returns in the range.
 */
export function summarizeCustomerSales(
  sales: readonly CustomerSaleInput[],
): CustomerSalesSummary {
  const byCustomer = new Map<string, CustomerSalesRow>();
  for (const s of sales) {
    const key = s.customer_id ?? "__walk_in__";
    const row = byCustomer.get(key) ?? {
      customer_id: s.customer_id,
      customer_name: s.customer_id ? (s.customer_name ?? "Unknown customer") : "Walking Customer",
      is_walk_in: s.customer_id === null,
      visits: 0,
      total_spent_paisa: 0,
      avg_bill_paisa: 0,
      first_visit: s.date,
      last_visit: s.date,
    };
    row.visits += 1;
    row.total_spent_paisa += Number(s.total_paisa) - Number(s.returns_paisa);
    if (s.date < row.first_visit) row.first_visit = s.date;
    if (s.date > row.last_visit) row.last_visit = s.date;
    byCustomer.set(key, row);
  }
  const customers = [...byCustomer.values()].map((r) => ({
    ...r,
    avg_bill_paisa: r.visits > 0 ? Math.round(r.total_spent_paisa / r.visits) : 0,
  }));
  customers.sort(
    (a, b) =>
      b.total_spent_paisa - a.total_spent_paisa ||
      b.visits - a.visits ||
      a.customer_name.localeCompare(b.customer_name),
  );
  const visits = customers.reduce((s, r) => s + r.visits, 0);
  const spent = customers.reduce((s, r) => s + r.total_spent_paisa, 0);
  return {
    customers,
    totals: {
      customers: customers.length,
      visits,
      total_spent_paisa: spent,
      avg_bill_paisa: visits > 0 ? Math.round(spent / visits) : 0,
    },
  };
}

// ---------------------------------------------------------------------------
// B — Audit trail: details rendering
// ---------------------------------------------------------------------------

/**
 * Render an audit_log details object as plain readable text
 * ("key: value; key: value") for the trail table and the export.
 * Money-looking paisa values (keys ending in _paisa) render as
 * rupees; nested objects render as JSON. An empty object renders
 * as an em dash — never a blank cell that looks like missing data.
 */
export function formatAuditDetails(details: unknown): string {
  if (details === null || details === undefined) return "—";
  if (typeof details !== "object" || Array.isArray(details)) {
    return typeof details === "string" ? details : JSON.stringify(details);
  }
  const parts: string[] = [];
  for (const [key, value] of Object.entries(details as Record<string, unknown>)) {
    if (value === null || value === undefined) continue;
    if (typeof value === "number" && /_paisa$/.test(key)) {
      parts.push(`${key.replace(/_paisa$/, "")}: Rs ${(value / 100).toFixed(2)}`);
    } else if (typeof value === "object") {
      parts.push(`${key}: ${JSON.stringify(value)}`);
    } else {
      parts.push(`${key}: ${String(value)}`);
    }
  }
  return parts.length > 0 ? parts.join("; ") : "—";
}
