// Bill Wise Gross Profit (owner Dec 9, 2026: "Bill wise profit
// report / Invoice wise b iski b" + "Invoice wise gross profit") —
// gross profit on every single bill / invoice, one row per bill.
//
// Profit rule (the same one Product Profit (G) and the income
// statement A-01 use, so the three reports tie):
//   net sale    = gross (bill subtotal) − ALL discounts on the bill
//                 (line, scheme/default, receipt, customer, coupon,
//                 loyalty redeem — the stored discount_paisa)
//                 − returns against the bill (a return nets the
//                 SALE's range, whenever it was made)
//   COGS        = actual batch cost of the lines (snapshot
//                 unit_cost_paisa, falling back to the batch cost)
//                 − cost of the returned batches
//   gross profit = net sale − COGS
//   margin %     = gross profit / net sale
// Sales tax and receipt adjustments are bill-level money, never
// profit — excluded, exactly as G excludes them. A credit bill's
// profit counts at sale time (the goods left the shop); payment
// status is shown so unpaid profit is visible. A void bill earned
// nothing: shown only when asked for, marked, and never in totals.

export interface BillProfitInput {
  sale_id: string;
  created_at: string;
  status: string;
  payment_method: string;
  payment_status: string;
  customer_name: string | null;
  cashier_name: string | null;
  branch_name: string | null;
  items_count: number;
  units: number;
  gross_paisa: number;
  /** Line-level saving: per-line discount + scheme/default discount. */
  item_discount_paisa: number;
  /** Every discount stored on the bill header. */
  discount_paisa: number;
  returns_paisa: number;
  cogs_paisa: number;
  cogs_returned_paisa: number;
}

export interface BillProfitRow extends BillProfitInput {
  bill_ref: string;
  /** Receipt-level saving: header discount minus the line-level part. */
  receipt_discount_paisa: number;
  net_sale_paisa: number;
  net_cogs_paisa: number;
  gross_profit_paisa: number;
  margin_percent: number | null;
  payment_label: string;
  status_label: string;
  return_adjusted: boolean;
}

export interface BillProfitTotals {
  bills: number;
  items_count: number;
  gross_paisa: number;
  discount_paisa: number;
  returns_paisa: number;
  net_sale_paisa: number;
  net_cogs_paisa: number;
  gross_profit_paisa: number;
  margin_percent: number | null;
}

export const BILL_PROFIT_PAYMENT_LABELS: Record<string, string> = {
  cash: "Cash",
  card: "Card",
  bank_transfer: "Bank",
  credit: "Credit",
  split: "Split",
  cash_on_delivery: "Cash on Delivery",
  jazzcash: "JazzCash",
  easypaisa: "Easypaisa",
};

export function billProfitPaymentLabel(method: string): string {
  return BILL_PROFIT_PAYMENT_LABELS[method] ?? method;
}

export function billProfitStatusLabel(row: {
  status: string;
  payment_status: string;
  returns_paisa: number;
}): string {
  if (row.status === "void") return "Void";
  const base =
    row.payment_status === "paid"
      ? "Paid"
      : row.payment_status === "partial"
        ? "Part Paid"
        : "Credit Due";
  return row.returns_paisa > 0 ? `${base} · Return` : base;
}

export function marginPercent(profitPaisa: number, netSalePaisa: number): number | null {
  if (netSalePaisa <= 0) return null;
  return Math.round((profitPaisa / netSalePaisa) * 1000) / 10;
}

export function shapeBillProfitRow(
  input: BillProfitInput,
  billRef: string,
): BillProfitRow {
  const netSale = input.gross_paisa - input.discount_paisa - input.returns_paisa;
  const netCogs = input.cogs_paisa - input.cogs_returned_paisa;
  const profit = netSale - netCogs;
  return {
    ...input,
    bill_ref: billRef,
    receipt_discount_paisa: Math.max(
      input.discount_paisa - input.item_discount_paisa,
      0,
    ),
    net_sale_paisa: netSale,
    net_cogs_paisa: netCogs,
    gross_profit_paisa: profit,
    margin_percent: marginPercent(profit, netSale),
    payment_label: billProfitPaymentLabel(input.payment_method),
    status_label: billProfitStatusLabel(input),
    return_adjusted: input.returns_paisa > 0,
  };
}

/** Totals over completed bills only — a void bill never earns. */
export function summarizeBillProfitTotals(
  rows: readonly BillProfitRow[],
): BillProfitTotals {
  const done = rows.filter((r) => r.status !== "void");
  const sum = (f: (r: BillProfitRow) => number) =>
    done.reduce((s, r) => s + f(r), 0);
  const netSale = sum((r) => r.net_sale_paisa);
  const profit = sum((r) => r.gross_profit_paisa);
  return {
    bills: done.length,
    items_count: sum((r) => r.items_count),
    gross_paisa: sum((r) => r.gross_paisa),
    discount_paisa: sum((r) => r.discount_paisa),
    returns_paisa: sum((r) => r.returns_paisa),
    net_sale_paisa: netSale,
    net_cogs_paisa: sum((r) => r.net_cogs_paisa),
    gross_profit_paisa: profit,
    margin_percent: marginPercent(profit, netSale),
  };
}

export const BILL_PROFIT_SORTS = [
  "date_desc",
  "date_asc",
  "profit_desc",
  "profit_asc",
  "margin_desc",
  "margin_asc",
  "net_desc",
] as const;
export type BillProfitSort = (typeof BILL_PROFIT_SORTS)[number];

export function isBillProfitSort(value: unknown): value is BillProfitSort {
  return (
    typeof value === "string" &&
    (BILL_PROFIT_SORTS as readonly string[]).includes(value)
  );
}

export const BILL_PROFIT_PAYMENT_FILTERS = [
  "cash",
  "card",
  "bank_transfer",
  "credit",
  "split",
  "cash_on_delivery",
  "jazzcash",
  "easypaisa",
] as const;
