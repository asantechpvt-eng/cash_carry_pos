// Daily Closing Report (owner Dec 31, 2026) — EVERY closing in
// one report: manual or auto, shift close or day close. The rows
// are the counted retail_cash_counts records themselves — the
// same records Counter History, My Today and Day Close read —
// so this report can never disagree with them. This module only
// shapes, totals and formats those rows: no second formula
// anywhere (counted − expected is the stored variance, exactly
// as the close wrote it).
import { buildCsv, paisaToRupeesText } from "./retail-csv.ts";
import { tillLabel } from "./retail-device-counter.ts";

/** One counted cash-count row, as the store loads it. */
export interface DailyClosingInputRow {
  id: string;
  business_date: string;
  branch_id: string | null;
  branch_name: string | null;
  counter_no: number;
  opened_by_name: string | null;
  counted_by_name: string | null;
  opened_at: string | null;
  closed_at: string | null;
  opening_float_paisa: number;
  /** Net sale of THIS session's own window only (the store
   *  buckets the day's bills by session window, Counter
   *  History's way) — never the whole day's sale repeated on
   *  every closing row. */
  sale_paisa: number;
  expected_paisa: number | null;
  counted_paisa: number | null;
  variance_paisa: number | null;
  auto_closed: boolean;
  day_auto_closed: boolean;
}

export interface DailyClosingRow extends DailyClosingInputRow {
  /** "Day Close" when this row closed the whole day (the
   *  pending-day sweep's row, or a day with no session of its
   *  own), else "Shift Close". */
  kind: "Shift Close" | "Day Close";
  /** Plain Manual / Auto marker — Auto whenever the row was
   *  closed by Auto Close, whichever kind it is. */
  close_method: "Manual" | "Auto";
  /** Who closed it: the person's name, or "Auto" for an
   *  auto close. */
  closed_by_label: string;
  counter_label: string;
}

/** Shape counted rows into report rows, oldest day first, then
 *  by closing time. Open (uncounted) rows are not closings and
 *  never appear. */
export function buildDailyClosingRows(
  inputs: readonly DailyClosingInputRow[],
): DailyClosingRow[] {
  return inputs
    .filter((r) => r.counted_paisa !== null)
    .map((r) => {
      const auto = r.auto_closed === true || r.day_auto_closed === true;
      return {
        ...r,
        kind: r.day_auto_closed === true ? "Day Close" : "Shift Close",
        close_method: auto ? "Auto" : "Manual",
        closed_by_label: auto ? "Auto" : (r.counted_by_name ?? "—"),
        counter_label: tillLabel(r.counter_no),
      } as DailyClosingRow;
    })
    .sort((a, b) => {
      if (a.business_date !== b.business_date) {
        return a.business_date < b.business_date ? -1 : 1;
      }
      const at = a.closed_at ?? "";
      const bt = b.closed_at ?? "";
      if (at !== bt) return at < bt ? -1 : 1;
      return a.counter_no - b.counter_no;
    });
}

export interface DailyClosingTotals {
  closings: number;
  manual: number;
  auto: number;
  opening_float_paisa: number;
  sale_paisa: number;
  expected_paisa: number;
  counted_paisa: number;
  variance_paisa: number;
}

/** Exact sums of the visible rows — nothing else. */
export function dailyClosingTotals(
  rows: readonly DailyClosingRow[],
): DailyClosingTotals {
  const t: DailyClosingTotals = {
    closings: rows.length,
    manual: 0,
    auto: 0,
    opening_float_paisa: 0,
    sale_paisa: 0,
    expected_paisa: 0,
    counted_paisa: 0,
    variance_paisa: 0,
  };
  for (const r of rows) {
    if (r.close_method === "Auto") t.auto++;
    else t.manual++;
    t.opening_float_paisa += r.opening_float_paisa;
    t.sale_paisa += r.sale_paisa;
    t.expected_paisa += r.expected_paisa ?? 0;
    t.counted_paisa += r.counted_paisa ?? 0;
    t.variance_paisa += r.variance_paisa ?? 0;
  }
  return t;
}

export const DAILY_CLOSING_REPORT_HEADERS = [
  "Date",
  "Branch",
  "Counter",
  "Kind",
  "Opened By",
  "Closed By",
  "Close Method",
  "Opening",
  "Sale",
  "Expected",
  "Counted",
  "Variance",
  "Closed At",
] as const;

function closingTimeText(iso: string | null): string {
  if (!iso) return "";
  // Stored timestamps are UTC; the shop reads Karachi time.
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

/** The ONE table behind the screen, the CSV and the Excel file:
 *  same headers, same rows, same figures, same Total row. */
export function buildDailyClosingTable(rows: readonly DailyClosingRow[]): {
  headers: readonly string[];
  body: string[][];
  totalRow: string[];
} {
  const rs = paisaToRupeesText;
  const body = rows.map((r) => [
    r.business_date,
    r.branch_name ?? "",
    r.counter_label,
    r.kind,
    r.opened_by_name ?? "",
    r.closed_by_label,
    r.close_method,
    rs(r.opening_float_paisa),
    rs(r.sale_paisa),
    r.expected_paisa === null ? "" : rs(r.expected_paisa),
    r.counted_paisa === null ? "" : rs(r.counted_paisa),
    r.variance_paisa === null ? "" : rs(r.variance_paisa),
    closingTimeText(r.closed_at),
  ]);
  const t = dailyClosingTotals(rows);
  const totalRow = [
    "Total",
    "",
    `${t.closings} closings (${t.manual} Manual, ${t.auto} Auto)`,
    "",
    "",
    "",
    "",
    rs(t.opening_float_paisa),
    rs(t.sale_paisa),
    rs(t.expected_paisa),
    rs(t.counted_paisa),
    rs(t.variance_paisa),
    "",
  ];
  return { headers: DAILY_CLOSING_REPORT_HEADERS, body, totalRow };
}

export function buildDailyClosingReportCsv(
  rows: readonly DailyClosingRow[],
): string {
  const { headers, body, totalRow } = buildDailyClosingTable(rows);
  return buildCsv(headers, [...body, totalRow]);
}

/** Excel rows (header + body + Total) from the same table the
 *  CSV is built from — the Excel file can never carry a
 *  different figure from the screen or the CSV. Money cells
 *  stay numeric rupees so a spreadsheet can sum them. */
export function buildDailyClosingExcelRows(
  rows: readonly DailyClosingRow[],
): (string | number)[][] {
  const { headers, body, totalRow } = buildDailyClosingTable(rows);
  const moneyCols = new Set([7, 8, 9, 10, 11]);
  const convert = (row: string[]) =>
    row.map((v, i) => (moneyCols.has(i) && v !== "" ? Number(v) : v));
  return [
    [...headers],
    ...body.map(convert),
    convert(totalRow),
  ];
}
