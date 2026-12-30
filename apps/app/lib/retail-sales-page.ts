// Retail Sales page — pure per-bill shaping (Xona full-parity,
// Nov 2026). No DB, no server imports, so
// lib/retail-sales-page.test.ts can cover it directly.
//
// The page is the per-bill view Xona's Sales tab is: Bill No /
// Date / Customer / Items / Amount / Paid / Pending / Profit /
// Sale Type. The rows come from GET /api/retail/sales?summary=1
// (one SQL round trip: sale + customer name + item aggregates +
// current-cost profit — see lib/retail-sale-store.ts
// fetchRetailSaleSummaries). The figures here are the SAME sums
// the dashboard and the day-close report use, by construction:
//   * Total Sales = Σ total_paisa of completed sales — the same
//     sum summarizeRetailSales (lib/retail-dashboard.ts) produces
//     for the same rows (pinned by the reconciliation test below).
//   * Profit (est.) = total − Σ base_qty × CURRENT product cost —
//     the dashboard's grossProfitEstimatePaisa formula, evaluated
//     in SQL over the same lines; labelled an estimate on screen
//     because no sale-time cost snapshot is stored (037).
//   * Paid / Pending come from the checkout Payment Status (145):
//     paid → all paid; unpaid → all pending; partial → received
//     paid, the rest pending. A voided bill counts in NO total.
//
// Bill No: the sequential invoice number the slip prints
// (invoice_no / printed_invoice_no, 249) — saleSlipRef below.
// The 8-character hex reference (billRefForSale,
// lib/retail-receipt.ts) survives only as the fallback for
// legacy bills that carry no invoice number at all.
// Sale Type: the rate the bill was struck at — Retail or
// Wholesale (rate_type), with the payment method alongside it.

import { billRefForSale } from "./retail-receipt.ts";
import { splitBreakdownText } from "./retail-split.ts";
import type { SplitLeg } from "./retail-sale.ts";

/** One enriched sale row, as the summary API returns it. */
export interface RetailSaleSummaryRow {
  id: string;
  created_at: string;
  /** Karachi calendar date of the sale, YYYY-MM-DD. */
  sale_date: string;
  customer_id: string | null;
  customer_name: string | null;
  status: string;
  payment_method: string;
  /** (Dec 3, split clarity) Per-tender legs of a split bill.
   *  Optional: older payloads / test rows may lack it. */
  split_legs?: SplitLeg[] | null;
  payment_status: string | null;
  amount_received_paisa: number | null;
  rate_type: string;
  salesperson_name: string | null;
  subtotal_paisa: number;
  discount_paisa: number;
  total_paisa: number;
  /** (173, Candela C5) What line returns took back from this bill
   *  (0 when nothing was returned) — the sales page's marker. */
  returned_paisa: number;
  item_count: number;
  /** Base units sold across the bill's lines. */
  units: number;
  /** total − Σ base_qty × current cost (0 when the sale is void). */
  profit_paisa: number | null;
  /** (Bill Search, Nov 2026) Counter the bill was punched at.
   *  Optional: older payloads / test rows may lack it. */
  counter_no?: number;
  /** (Bill Search, Nov 2026) Cashier who punched the bill. */
  cashier_name?: string | null;
  /** (Bill Search, Nov 2026) Branch the bill belongs to. */
  branch_name?: string | null;
  /** (Owner Dec 24, 2026) Bill origin — "live" | "offline"
   *  (invoice_series). Optional: older payloads / test rows may
   *  lack it; lists tag the row Live/Offline from it. */
  invoice_series?: string | null;
  /** (Dec 30, 2026) The bill's sequential invoice numbers —
   *  the live invoice_no and the number printed on the
   *  customer's slip (printed_invoice_no). Optional: older
   *  payloads / test rows may lack them. */
  invoice_no?: number | string | null;
  printed_invoice_no?: number | string | null;
}

export interface SalePaidPending {
  paid_paisa: number;
  pending_paisa: number;
}

/**
 * Split a bill's total into paid / pending from its stored
 * payment status (145). Partial pays the received amount and
 * leaves the rest pending; a voided bill pays nothing and owes
 * nothing — it is not a live receivable.
 */
export function salePaidPending(row: {
  status: string;
  payment_method: string;
  payment_status: string | null;
  amount_received_paisa: number | null;
  total_paisa: number;
}): SalePaidPending {
  if (row.status === "void") return { paid_paisa: 0, pending_paisa: 0 };
  const total = row.total_paisa;
  // A bill stored with method 'credit' went on the customer's
  // ledger — it is unpaid by definition, whatever the status
  // column says (pre-145 rows carry the migration default 'paid'
  // on the status column, so the METHOD is the reliable marker
  // for them). Partial is always a cash bill (145).
  if (row.payment_status === "unpaid" || row.payment_method === "credit") {
    return { paid_paisa: 0, pending_paisa: total };
  }
  if (row.payment_status === "partial") {
    const received = Math.max(
      0,
      Math.min(total, row.amount_received_paisa ?? 0),
    );
    return { paid_paisa: received, pending_paisa: total - received };
  }
  return { paid_paisa: total, pending_paisa: 0 };
}

/** The bill reference printed on the receipt (no sequential number exists). */
export function saleBillRef(saleId: string): string {
  return billRefForSale(saleId);
}

/** (Dec 30, 2026 — owner: Searching and Printing par bills ek
 *  hex jaisay code se dikh rahe thay jo slip par chhapne walay
 *  invoice number se match nahi karta tha; cashier slip wala
 *  number dekh kar bill dhoondh hi nahi sakta tha) The number
 *  on the CUSTOMER'S slip for a bill: the printed invoice
 *  number when the bill carries one (an offline bill renumbered
 *  by sync keeps its printed number — that is the slip the
 *  customer is holding), else the live invoice number, else —
 *  only for legacy bills with no invoice number at all — the
 *  hex reference. Every bill list and bill header shows THIS,
 *  so the screen always matches the slip, and the Transaction
 *  ID search matches the same numbers (saleSearchClauses). */
export function saleSlipRef(row: {
  id: string;
  invoice_no?: number | string | null;
  printed_invoice_no?: number | string | null;
}): string {
  return billRefForSale(row.id, row.printed_invoice_no ?? row.invoice_no);
}

/** "Retail" / "Wholesale" — the rate the bill was struck at. */
export function saleTypeLabel(rateType: string): string {
  return rateType === "wholesale" ? "Wholesale" : "Retail";
}

/** Plain-language payment-method label for the table. */
export function saleMethodLabel(method: string): string {
  switch (method) {
    case "cash":
      return "Cash";
    case "card":
      return "Card";
    case "credit":
      return "Credit";
    case "split":
      return "Split";
    case "jazzcash":
      return "JazzCash";
    case "easypaisa":
      return "EasyPaisa";
    case "bank_transfer":
      return "Bank Transfer";
    case "cash_on_delivery":
      return "Cash on Delivery";
    default:
      return method;
  }
}

/** (Dec 3, split clarity) The method as sale lists + bill
 *  details show it: a split bill carries its per-tender
 *  breakdown — "Split (Cash Rs 1,000 · Card Rs 500)" — never
 *  a bare "Split". Legacy split rows without legs keep the
 *  plain label. */
export function saleMethodDisplay(
  method: string,
  legs: readonly { method: string; amountPaisa: number }[] | null | undefined,
  format: (paisa: number) => string,
): string {
  if (method === "split" && legs && legs.length > 0) {
    return `Split (${splitBreakdownText(legs, format)})`;
  }
  return saleMethodLabel(method);
}

export interface SalesPageTotals {
  bills: number;
  total_paisa: number;
  profit_paisa: number | null;
  paid_paisa: number;
  pending_paisa: number;
  units: number;
}

/**
 * The KPI totals for a set of summary rows: completed bills only,
 * each figure a plain sum of the rows the table shows — so the
 * cards and the table can never disagree. Paid + pending always
 * equals the sales total (pinned by test).
 */
export function summarizeSaleRows(
  rows: readonly RetailSaleSummaryRow[],
): SalesPageTotals {
  let bills = 0;
  let total = 0;
  let profit: number | null = 0;
  let paid = 0;
  let pending = 0;
  let units = 0;
  for (const row of rows) {
    if (row.status === "void") continue;
    bills += 1;
    total += row.total_paisa;
    profit = profit === null || row.profit_paisa === null ? null : profit + row.profit_paisa;
    const split = salePaidPending(row);
    paid += split.paid_paisa;
    pending += split.pending_paisa;
    units = Math.round((units + row.units) * 1000) / 1000;
  }
  return {
    bills,
    total_paisa: total,
    profit_paisa: profit,
    paid_paisa: paid,
    pending_paisa: pending,
    units,
  };
}

/** Filter rows by customer name (substring, case-insensitive). */
export function filterSaleRowsByCustomer(
  rows: readonly RetailSaleSummaryRow[],
  query: string,
): RetailSaleSummaryRow[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...rows];
  return rows.filter((r) =>
    (r.customer_name ?? "Walk-in").toLowerCase().includes(q),
  );
}
