"use client";

// Daily Closing Report (owner Dec 31, 2026): every closing —
// manual or auto, shift close or day close — in one report.
// Data comes from its own API (the counted cash-count records
// themselves), so the screen, the CSV and the Excel file all
// carry the same figures the closes wrote.
import { useCallback, useEffect, useMemo, useState } from "react";
import * as XLSX from "xlsx";
import { apiGet } from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import {
  buildDailyClosingExcelRows,
  buildDailyClosingReportCsv,
  type DailyClosingRow,
  type DailyClosingTotals,
} from "@/lib/retail-daily-closing-report";
import {
  Card,
  EmptyNote,
  ErrorBox,
  btnGhostCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  reportThCls,
  reportThNumCls,
  reportTheadCls,
  reportTotalsRowCls,
  trCls,
} from "../../components/ui";
import {
  FilterDateRange,
  PremiumFilterBar,
} from "../components/PremiumFilterBar";
import { karachiToday, usePagedRows } from "../components/ReportSections";

interface DailyClosingResponse {
  rows: DailyClosingRow[];
  totals: DailyClosingTotals;
}

function closingTimeText(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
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

export function DailyClosingReportSection() {
  const today = karachiToday();
  const [range, setRange] = useState({ from: today, to: today });
  const [data, setData] = useState<DailyClosingResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ from: range.from, to: range.to });
      const res = await apiGet<DailyClosingResponse>(
        `/api/retail/reports/daily-closing?${params.toString()}`,
      );
      setData(res);
      setError(null);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Daily Closing Report could not load",
      );
    } finally {
      setLoading(false);
    }
  }, [range]);

  useEffect(() => {
    void load();
  }, [load]);

  const rows = useMemo(() => data?.rows ?? [], [data]);
  const totals = data?.totals;
  const paging = usePagedRows(rows);

  const downloadCsv = () => {
    const csv = buildDailyClosingReportCsv(rows);
    const blob = new Blob([csv], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `daily-closing-report-${range.from}-to-${range.to}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const downloadExcel = () => {
    const sheet = XLSX.utils.aoa_to_sheet(buildDailyClosingExcelRows(rows));
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, "Daily Closing Report");
    XLSX.writeFile(
      book,
      `daily-closing-report-${range.from}-to-${range.to}.xlsx`,
    );
  };

  const signed = (v: number | null) =>
    v === null
      ? "—"
      : `${v < 0 ? "−" : v > 0 ? "+" : ""}${formatPaisa(Math.abs(v))}`;

  return (
    <Card title="Daily Closing Report">
      <p className="mb-3 text-sm text-muted">
        Every closing in the period — manual or auto, shift close or day
        close — with the date, counter, who opened it, who closed it,
        opening, sale, expected, counted, variance and the closing time.
      </p>
      <PremiumFilterBar
        defaultCollapsed
        hasActiveFilters={range.from !== today || range.to !== today}
        title="Daily Closing Report filters"
        resultText={
          data
            ? `${rows.length} closing${rows.length === 1 ? "" : "s"} · ${totals?.manual ?? 0} Manual · ${totals?.auto ?? 0} Auto`
            : undefined
        }
        actions={
          <>
            <button
              type="button"
              className={btnGhostCls}
              onClick={downloadCsv}
              disabled={rows.length === 0}
            >
              Download CSV
            </button>
            <button
              type="button"
              className={btnGhostCls}
              onClick={downloadExcel}
              disabled={rows.length === 0}
            >
              Download Excel
            </button>
          </>
        }
      >
        <FilterDateRange range={range} onChange={setRange} />
      </PremiumFilterBar>

      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {loading && !data && (
        <p className="text-sm text-muted">Loading closings…</p>
      )}

      {data &&
        (rows.length === 0 ? (
          <EmptyNote>
            No closings in this date range. Pick another date range.
          </EmptyNote>
        ) : (
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={reportTheadCls}>
                <tr>
                  <th className={reportThCls}>Date</th>
                  <th className={reportThCls}>Counter</th>
                  <th className={reportThCls}>Kind</th>
                  <th className={reportThCls}>Opened By</th>
                  <th className={reportThCls}>Closed By</th>
                  <th className={reportThCls}>Close Method</th>
                  <th className={reportThNumCls}>Opening</th>
                  <th className={reportThNumCls}>Sale</th>
                  <th className={reportThNumCls}>Expected</th>
                  <th className={reportThNumCls}>Counted</th>
                  <th className={reportThNumCls}>Variance</th>
                  <th className={reportThCls}>Closed At</th>
                </tr>
              </thead>
              <tbody>
                {paging.paged.map((r) => (
                  <tr key={r.id} className={`border-t border-line ${trCls}`}>
                    <td className={tdCls}>{r.business_date}</td>
                    <td className={tdCls}>
                      <span className="font-medium text-ink">{r.counter_label}</span>
                      {r.branch_name && (
                        <span className="block text-xs text-muted">{r.branch_name}</span>
                      )}
                    </td>
                    <td className={tdCls}>{r.kind}</td>
                    <td className={tdCls}>{r.opened_by_name ?? "—"}</td>
                    <td className={tdCls}>{r.closed_by_label}</td>
                    <td className={tdCls}>
                      {r.close_method === "Auto" ? (
                        <span className="font-bold text-emerald-600">Auto</span>
                      ) : (
                        "Manual"
                      )}
                    </td>
                    <td className={tdNumCls}>{formatPaisa(r.opening_float_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(r.sale_paisa)}</td>
                    <td className={tdNumCls}>
                      {r.expected_paisa === null ? "—" : formatPaisa(r.expected_paisa)}
                    </td>
                    <td className={tdNumCls}>
                      {r.counted_paisa === null ? "—" : formatPaisa(r.counted_paisa)}
                    </td>
                    <td
                      className={`${tdNumCls} ${r.variance_paisa !== null && r.variance_paisa < 0 ? "text-red-600" : r.variance_paisa !== null && r.variance_paisa > 0 ? "text-emerald-600" : ""}`}
                    >
                      {signed(r.variance_paisa)}
                    </td>
                    <td className={tdCls}>{closingTimeText(r.closed_at)}</td>
                  </tr>
                ))}
              </tbody>
              {totals && (
                <tfoot>
                  <tr className={reportTotalsRowCls}>
                    <td className={tdCls} colSpan={6}>
                      Total — {totals.closings} closing{totals.closings === 1 ? "" : "s"} ({totals.manual} Manual, {totals.auto} Auto)
                    </td>
                    <td className={tdNumCls}>{formatPaisa(totals.opening_float_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(totals.sale_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(totals.expected_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(totals.counted_paisa)}</td>
                    <td className={tdNumCls}>{signed(totals.variance_paisa)}</td>
                    <td className={tdCls} />
                  </tr>
                </tfoot>
              )}
            </table>
            {paging.pager}
          </div>
        ))}
    </Card>
  );
}
