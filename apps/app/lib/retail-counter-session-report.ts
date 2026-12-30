// Counter Session Report (owner Dec 19, 2026): counters ke
// hisaab se har session ke hisaab se report — har counter ka
// hisaab alag dekh saken. Figures come from the SAME session
// rows Counter History shows (dashboard API counter_history),
// so this report can never disagree with Counter History, My
// Today or Shift Close. This module only filters, totals and
// formats those rows — no second formula anywhere.
import {
  counterHistoryDrawerTotalPaisa,
  type CounterHistorySummary,
  type CounterSessionHistoryRow,
} from "./retail-counter-history.ts";
import { tillLabel } from "./retail-device-counter.ts";
import { buildCsv, paisaToRupeesText } from "./retail-csv.ts";
import { originTagLabel } from "./retail-origin.ts";

/** Filter key for one counter in one branch. */
export function counterFilterKey(
  branchId: string | null | undefined,
  counterNo: number,
): string {
  return `${branchId ?? ""}::${counterNo}`;
}

/** Sessions of the picked counter only ("all" = every counter). */
export function filterCounterSessions(
  rows: readonly CounterSessionHistoryRow[],
  counterKey: string,
): CounterSessionHistoryRow[] {
  if (counterKey === "all") return [...rows];
  return rows.filter(
    (r) => counterFilterKey(r.branch_id, r.counter_no) === counterKey,
  );
}

export interface CounterSessionReportTotals {
  sessions: number;
  bills: number;
  opening_float_paisa: number;
  net_sales_paisa: number;
  cash_sales_paisa: number;
  card_sales_paisa: number;
  credit_sales_paisa: number;
  jazzcash_sales_paisa: number;
  easypaisa_sales_paisa: number;
  bank_transfer_sales_paisa: number;
  cash_on_delivery_sales_paisa: number;
  expenses_paisa: number;
  supplier_payments_paisa: number;
  customer_receipts_paisa: number;
  receiving_paisa: number;
  head_office_out_paisa: number;
  manual_return_refunds_paisa: number;
  safe_drops_paisa: number;
  bank_deposits_paisa: number;
  drawer_expected_paisa: number;
  variance_paisa: number;
}

/** Exact sums of the visible session rows — nothing else.
 *  One exception, the drawer STATE (owner Dec 30, 2026): the
 *  Expected total is the sum of each day's LAST session per
 *  counter (counterHistoryDrawerTotalPaisa) — a plain sum over
 *  cycles counted the carried float once per reopen. */
export function counterSessionReportTotals(
  rows: readonly CounterSessionHistoryRow[],
): CounterSessionReportTotals {
  const t: CounterSessionReportTotals = {
    sessions: rows.length,
    bills: 0,
    opening_float_paisa: 0,
    net_sales_paisa: 0,
    cash_sales_paisa: 0,
    card_sales_paisa: 0,
    credit_sales_paisa: 0,
    jazzcash_sales_paisa: 0,
    easypaisa_sales_paisa: 0,
    bank_transfer_sales_paisa: 0,
    cash_on_delivery_sales_paisa: 0,
    expenses_paisa: 0,
    supplier_payments_paisa: 0,
    customer_receipts_paisa: 0,
    receiving_paisa: 0,
    head_office_out_paisa: 0,
    manual_return_refunds_paisa: 0,
    safe_drops_paisa: 0,
    bank_deposits_paisa: 0,
    drawer_expected_paisa: 0,
    variance_paisa: 0,
  };
  for (const r of rows) {
    t.bills += r.bills;
    t.opening_float_paisa += r.opening_float_paisa;
    t.net_sales_paisa += r.net_sales_paisa;
    t.cash_sales_paisa += r.cash_sales_paisa;
    t.card_sales_paisa += r.card_sales_paisa;
    t.credit_sales_paisa += r.credit_sales_paisa;
    t.jazzcash_sales_paisa += r.jazzcash_sales_paisa;
    t.easypaisa_sales_paisa += r.easypaisa_sales_paisa;
    t.bank_transfer_sales_paisa += r.bank_transfer_sales_paisa;
    t.cash_on_delivery_sales_paisa += r.cash_on_delivery_sales_paisa;
    t.expenses_paisa += r.expenses_paisa;
    t.supplier_payments_paisa += r.supplier_payments_paisa;
    t.customer_receipts_paisa += r.customer_receipts_paisa;
    t.receiving_paisa += r.receiving_paisa;
    t.head_office_out_paisa += r.head_office_out_paisa;
    t.manual_return_refunds_paisa += r.manual_return_refunds_paisa;
    t.safe_drops_paisa += r.safe_drops_paisa;
    t.bank_deposits_paisa += r.bank_deposits_paisa;
    t.variance_paisa += r.variance_paisa ?? 0;
  }
  t.drawer_expected_paisa = counterHistoryDrawerTotalPaisa(rows);
  return t;
}

/**
 * Per-counter summary cards for the report, taken from the
 * Counter History counter summaries (same figures) and narrowed
 * to the picked counter. A counter with no session in the range
 * still shows its card with zeros, exactly like Counter History.
 */
export function counterSessionReportCounters(
  counters: readonly CounterHistorySummary[],
  counterKey: string,
): CounterHistorySummary[] {
  if (counterKey === "all") return [...counters];
  return counters.filter(
    (c) => counterFilterKey(c.branch_id, c.counter_no) === counterKey,
  );
}

/** "Counter 1 (counter1)" / "Owner (waqas)" — username ID likha
 *  aaye (owner Dec 19), till naam ke saath. */
export function counterReportLabel(
  counterNo: number,
  userName: string | null | undefined,
  username: string | null | undefined,
): string {
  const till = tillLabel(counterNo);
  const id = (username ?? "").replace(/^deleted-\d+-/, "");
  const plainId = id.includes("@") ? id.slice(0, id.lastIndexOf("@")) : id;
  const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  // Naam till naam jaisa hi ho ("Counter 1") to sirf username ID;
  // asal naam ho ("Waqas") to naam + username ID dono.
  const name =
    userName && squash(userName) !== squash(till) ? userName : null;
  const who =
    name && plainId ? `${name} (${plainId})` : name || plainId || "";
  return who ? `${till} — ${who}` : till;
}

export const COUNTER_SESSION_REPORT_HEADERS = [
  "Date",
  "Branch",
  "Counter",
  "Origin",
  "Opened By",
  "Status",
  "Opening Float",
  "Bills",
  "Net Sales",
  "Cash+",
  "Card",
  "Credit",
  "JazzCash",
  "EasyPaisa",
  "Bank Transfer",
  "COD",
  "Expense-",
  "Supplier Payment-",
  "Customer Receipt+",
  "Receiving+",
  "Head Office-",
  "Refund-",
  "Safe Drop-",
  "Bank Deposit-",
  "Expected Drawer",
  "Counted Cash",
  "Difference",
  "Deposit",
  "Next Float",
] as const;

/**
 * CSV of exactly the visible session rows + a Total row whose
 * figures are the same sums the screen shows. Cash- columns are
 * negative, Cash+ positive — direction saaf, hisaab wahi.
 */
export function buildCounterSessionReportCsv(
  rows: readonly CounterSessionHistoryRow[],
  counterLabelOf: (row: CounterSessionHistoryRow) => string,
  truncatedNote?: string | null,
): string {
  const rs = paisaToRupeesText;
  const body = rows.map((r) => [
    r.business_date,
    r.branch_name ?? "",
    counterLabelOf(r),
    originTagLabel(r.origin),
    r.opened_by_name ?? "",
    r.status === "open" ? "Session ON" : "Closed",
    rs(r.opening_float_paisa),
    r.bills,
    rs(r.net_sales_paisa),
    rs(r.cash_sales_paisa),
    rs(r.card_sales_paisa),
    rs(r.credit_sales_paisa),
    rs(r.jazzcash_sales_paisa),
    rs(r.easypaisa_sales_paisa),
    rs(r.bank_transfer_sales_paisa),
    rs(r.cash_on_delivery_sales_paisa),
    rs(-r.expenses_paisa),
    rs(-r.supplier_payments_paisa),
    rs(r.customer_receipts_paisa),
    rs(r.receiving_paisa),
    rs(-r.head_office_out_paisa),
    rs(-r.manual_return_refunds_paisa),
    rs(-r.safe_drops_paisa),
    rs(-r.bank_deposits_paisa),
    rs(r.drawer_expected_paisa),
    r.counted_cash_paisa === null ? "" : rs(r.counted_cash_paisa),
    r.variance_paisa === null ? "" : rs(r.variance_paisa),
    rs(r.deposit_paisa),
    r.next_float_paisa === null ? "" : rs(r.next_float_paisa),
  ]);
  const t = counterSessionReportTotals(rows);
  body.push([
    "Total",
    "",
    "",
    "",
    "",
    `${t.sessions} sessions`,
    rs(t.opening_float_paisa),
    t.bills,
    rs(t.net_sales_paisa),
    rs(t.cash_sales_paisa),
    rs(t.card_sales_paisa),
    rs(t.credit_sales_paisa),
    rs(t.jazzcash_sales_paisa),
    rs(t.easypaisa_sales_paisa),
    rs(t.bank_transfer_sales_paisa),
    rs(t.cash_on_delivery_sales_paisa),
    rs(-t.expenses_paisa),
    rs(-t.supplier_payments_paisa),
    rs(t.customer_receipts_paisa),
    rs(t.receiving_paisa),
    rs(-t.head_office_out_paisa),
    rs(-t.manual_return_refunds_paisa),
    rs(-t.safe_drops_paisa),
    rs(-t.bank_deposits_paisa),
    rs(t.drawer_expected_paisa),
    "",
    rs(t.variance_paisa),
    "",
    "",
  ]);
  const csv = buildCsv(COUNTER_SESSION_REPORT_HEADERS, body);
  // Adhoora hisaab file mein bhi saaf likha aaye (audit Dec 19).
  return truncatedNote ? `"${truncatedNote.replace(/"/g, '""')}"\r\n${csv}` : csv;
}
