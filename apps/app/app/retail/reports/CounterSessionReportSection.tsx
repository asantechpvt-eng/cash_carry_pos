"use client";

// Counter Session Report (owner Dec 19, 2026): counters ke
// hisaab se har session ke hisaab se report — har counter ka
// hisaab alag. Data wahi Counter History session rows hain
// (dashboard API counter_history), is liye report, Counter
// History, My Today aur Shift Close ke figures hamesha tie
// honge. Date range + counter filter, per-counter summary
// cards, har session ki ek row, Total row, CSV download aur
// hub ka Print button.
import { useCallback, useEffect, useMemo, useState } from "react";
import { apiGet } from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import type {
  CounterHistorySummary,
  CounterSessionHistoryRow,
} from "@/lib/retail-counter-history";
import {
  buildCounterSessionReportCsv,
  counterFilterKey,
  counterReportLabel,
  counterSessionReportCounters,
  counterSessionReportTotals,
  filterCounterSessions,
} from "@/lib/retail-counter-session-report";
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
  FilterSelect,
  PremiumFilterBar,
} from "../components/PremiumFilterBar";
import { karachiToday, usePagedRows } from "../components/ReportSections";
import { OriginTag } from "../components/OriginTag";

interface CounterHistoryResponse {
  counter_history?: {
    sessions: CounterSessionHistoryRow[];
    counters: CounterHistorySummary[];
    truncated?: boolean;
    limit?: number;
  };
}

export function CounterSessionReportSection() {
  const today = karachiToday();
  const [range, setRange] = useState({ from: today, to: today });
  const [counter, setCounter] = useState("all");
  const [data, setData] = useState<CounterHistoryResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        from: range.from,
        to: range.to,
        ch_from: range.from,
        ch_to: range.to,
      });
      const res = await apiGet<CounterHistoryResponse>(
        `/api/retail/dashboard?${params.toString()}`,
      );
      setData(res);
      setError(null);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Counter Session Report could not load",
      );
    } finally {
      setLoading(false);
    }
  }, [range]);

  useEffect(() => {
    void load();
  }, [load]);

  const counters = useMemo(
    () => data?.counter_history?.counters ?? [],
    [data],
  );
  const sessions = useMemo(
    () =>
      filterCounterSessions(data?.counter_history?.sessions ?? [], counter),
    [data, counter],
  );
  const visibleCounters = useMemo(
    () => counterSessionReportCounters(counters, counter),
    [counters, counter],
  );
  const totals = useMemo(
    () => counterSessionReportTotals(sessions),
    [sessions],
  );
  const paging = usePagedRows(sessions);

  const labelOf = useCallback(
    (row: CounterSessionHistoryRow) => {
      const summary = counters.find(
        (c) =>
          counterFilterKey(c.branch_id, c.counter_no) ===
          counterFilterKey(row.branch_id, row.counter_no),
      );
      return counterReportLabel(
        row.counter_no,
        summary?.user_name ?? row.opened_by_name,
        summary?.username ?? row.opened_by_username,
      );
    },
    [counters],
  );

  const downloadCsv = () => {
    const csv = buildCounterSessionReportCsv(
      sessions,
      labelOf,
      data?.counter_history?.truncated
        ? `Showing the latest ${data.counter_history.limit ?? 2000} sessions only - narrow the date range for older sessions. Totals cover these sessions only.`
        : null,
    );
    const blob = new Blob([csv], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `counter-session-report-${range.from}-to-${range.to}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const minus = (v: number) =>
    v > 0 ? `−${formatPaisa(v)}` : formatPaisa(0);
  const signed = (v: number | null) =>
    v === null
      ? "—"
      : `${v < 0 ? "−" : v > 0 ? "+" : ""}${formatPaisa(Math.abs(v))}`;
  const cashPlus = "text-emerald-600";
  const cashMinus = "text-red-600";

  return (
    <Card title="Counter Session Report">
      <p className="mb-3 text-sm text-muted">
        Every counter's account, session by session — opening float, sales,
        cash in and cash out, expected drawer, counted cash and difference.
        Pick a counter to see only that counter.
      </p>
      <PremiumFilterBar defaultCollapsed
        title="Counter Session Report filters"
        hasActiveFilters={counter !== "all"}
        onClear={() => setCounter("all")}
        resultText={
          data
            ? `${sessions.length} session${sessions.length === 1 ? "" : "s"} · Net sales ${formatPaisa(totals.net_sales_paisa)}`
            : undefined
        }
        actions={
          <button
            type="button"
            className={btnGhostCls}
            onClick={downloadCsv}
            disabled={sessions.length === 0}
          >
            Download CSV
          </button>
        }
      >
        <FilterDateRange range={range} onChange={setRange} />
        <FilterSelect
          label="Counter"
          value={counter}
          onChange={setCounter}
          options={[
            { value: "all", label: "All counters" },
            ...counters.map((c) => ({
              value: counterFilterKey(c.branch_id, c.counter_no),
              label: `${counterReportLabel(c.counter_no, c.user_name, c.username)}${c.branch_name ? ` · ${c.branch_name}` : ""}`,
            })),
          ]}
        />
      </PremiumFilterBar>

      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {loading && !data && (
        <p className="text-sm text-muted">Loading counter sessions…</p>
      )}

      {data && visibleCounters.length > 0 && (
        <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {visibleCounters.map((c) => (
            <div
              key={counterFilterKey(c.branch_id, c.counter_no)}
              className="min-w-0 overflow-hidden rounded-2xl border border-line bg-panel p-3 shadow-sm"
            >
              <div className="h-1 -mx-3 -mt-3 mb-2 bg-gradient-to-r from-[#7d423c] via-[#9c4a44] to-[#c9a86a]" aria-hidden="true" />
              <p className="truncate text-sm font-black text-ink" title={counterReportLabel(c.counter_no, c.user_name, c.username)}>
                {counterReportLabel(c.counter_no, c.user_name, c.username)}
              </p>
              <p className="text-xs font-semibold text-muted">
                {c.branch_name ?? "Branch"} · {c.sessions} session
                {c.sessions === 1 ? "" : "s"} ·{" "}
                {c.open_sessions > 0 ? (
                  <span className="font-bold text-emerald-600">Session ON</span>
                ) : (
                  "Session OFF"
                )}
              </p>
              <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                <dt className="text-faint">Bills</dt>
                <dd className="text-right font-bold tnum">{c.bills}</dd>
                <dt className="text-faint">Net Sales</dt>
                <dd className="text-right font-bold tnum">{formatPaisa(c.net_sales_paisa)}</dd>
                <dt className="text-faint">Cash+</dt>
                <dd className={`text-right font-bold tnum ${cashPlus}`}>{formatPaisa(c.cash_sales_paisa)}</dd>
                <dt className="text-faint">Card</dt>
                <dd className="text-right font-bold tnum">{formatPaisa(c.card_sales_paisa)}</dd>
                <dt className="text-faint">Credit</dt>
                <dd className="text-right font-bold tnum">{formatPaisa(c.credit_sales_paisa)}</dd>
                <dt className="text-faint">Expense−</dt>
                <dd className={`text-right font-bold tnum ${cashMinus}`}>{minus(c.expenses_paisa)}</dd>
                <dt className="text-faint">Supplier−</dt>
                <dd className={`text-right font-bold tnum ${cashMinus}`}>{minus(c.supplier_payments_paisa)}</dd>
                <dt className="text-faint">Customer+</dt>
                <dd className={`text-right font-bold tnum ${cashPlus}`}>{formatPaisa(c.customer_receipts_paisa)}</dd>
                <dt className="text-faint">Difference</dt>
                <dd className={`text-right font-bold tnum ${c.variance_paisa < 0 ? cashMinus : c.variance_paisa > 0 ? cashPlus : ""}`}>
                  {signed(c.variance_paisa)}
                </dd>
              </dl>
            </div>
          ))}
        </div>
      )}

      {data &&
        (sessions.length === 0 ? (
          <EmptyNote>
            No counter sessions in this date range. Pick another date or counter.
          </EmptyNote>
        ) : (
          <>
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={reportTheadCls}>
                  <tr>
                    <th className={reportThCls}>Date</th>
                    <th className={reportThCls}>Counter</th>
                    <th className={reportThCls}>Status</th>
                    <th className={reportThNumCls}>Opening</th>
                    <th className={reportThNumCls}>Bills</th>
                    <th className={reportThNumCls}>Net Sales</th>
                    <th className={reportThNumCls}>Cash+</th>
                    <th className={reportThNumCls}>Card</th>
                    <th className={reportThNumCls}>Credit</th>
                    <th className={reportThNumCls}>JazzCash</th>
                    <th className={reportThNumCls}>EasyPaisa / Bank / COD</th>
                    <th className={reportThNumCls}>Expense−</th>
                    <th className={reportThNumCls}>Supplier−</th>
                    <th className={reportThNumCls}>Customer+</th>
                    <th className={reportThNumCls}>Receiving+</th>
                    <th className={reportThNumCls}>Head Office−</th>
                    <th className={reportThNumCls}>Expected Drawer</th>
                    <th className={reportThNumCls}>Counted</th>
                    <th className={reportThNumCls}>Difference</th>
                  </tr>
                </thead>
                <tbody>
                  {paging.paged.map((r) => (
                    <tr key={r.id} className={`border-t border-line ${trCls}`}>
                      <td className={tdCls}>{r.business_date}</td>
                      <td className={tdCls}>
                        <span className="font-medium text-ink">{labelOf(r)}</span>
                        <OriginTag origin={r.origin} />
                        {r.branch_name && (
                          <span className="block text-xs text-muted">{r.branch_name}</span>
                        )}
                      </td>
                      <td className={tdCls}>
                        {r.status === "open" ? (
                          <span className="font-bold text-emerald-600">Session ON</span>
                        ) : (
                          "Closed"
                        )}
                      </td>
                      <td className={tdNumCls}>{formatPaisa(r.opening_float_paisa)}</td>
                      <td className={tdNumCls}>{r.bills}</td>
                      <td className={tdNumCls}>{formatPaisa(r.net_sales_paisa)}</td>
                      <td className={`${tdNumCls} ${cashPlus}`}>{formatPaisa(r.cash_sales_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(r.card_sales_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(r.credit_sales_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(r.jazzcash_sales_paisa)}</td>
                      <td className={tdNumCls}>
                        {formatPaisa(
                          r.easypaisa_sales_paisa +
                            r.bank_transfer_sales_paisa +
                            r.cash_on_delivery_sales_paisa,
                        )}
                      </td>
                      <td className={`${tdNumCls} ${cashMinus}`}>{minus(r.expenses_paisa)}</td>
                      <td className={`${tdNumCls} ${cashMinus}`}>{minus(r.supplier_payments_paisa)}</td>
                      <td className={`${tdNumCls} ${cashPlus}`}>{formatPaisa(r.customer_receipts_paisa)}</td>
                      <td className={`${tdNumCls} ${cashPlus}`}>{formatPaisa(r.receiving_paisa)}</td>
                      <td className={`${tdNumCls} ${cashMinus}`}>{minus(r.head_office_out_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(r.drawer_expected_paisa)}</td>
                      <td className={tdNumCls}>
                        {r.counted_cash_paisa === null ? "—" : formatPaisa(r.counted_cash_paisa)}
                      </td>
                      <td className={`${tdNumCls} ${r.variance_paisa !== null && r.variance_paisa < 0 ? cashMinus : r.variance_paisa !== null && r.variance_paisa > 0 ? cashPlus : ""}`}>
                        {signed(r.variance_paisa)}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className={reportTotalsRowCls}>
                    <td className={tdCls} colSpan={3}>
                      Total — {totals.sessions} session{totals.sessions === 1 ? "" : "s"}
                    </td>
                    <td className={tdNumCls}>{formatPaisa(totals.opening_float_paisa)}</td>
                    <td className={tdNumCls}>{totals.bills}</td>
                    <td className={tdNumCls}>{formatPaisa(totals.net_sales_paisa)}</td>
                    <td className={`${tdNumCls} ${cashPlus}`}>{formatPaisa(totals.cash_sales_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(totals.card_sales_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(totals.credit_sales_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(totals.jazzcash_sales_paisa)}</td>
                    <td className={tdNumCls}>
                      {formatPaisa(
                        totals.easypaisa_sales_paisa +
                          totals.bank_transfer_sales_paisa +
                          totals.cash_on_delivery_sales_paisa,
                      )}
                    </td>
                    <td className={`${tdNumCls} ${cashMinus}`}>{minus(totals.expenses_paisa)}</td>
                    <td className={`${tdNumCls} ${cashMinus}`}>{minus(totals.supplier_payments_paisa)}</td>
                    <td className={`${tdNumCls} ${cashPlus}`}>{formatPaisa(totals.customer_receipts_paisa)}</td>
                    <td className={`${tdNumCls} ${cashPlus}`}>{formatPaisa(totals.receiving_paisa)}</td>
                    <td className={`${tdNumCls} ${cashMinus}`}>{minus(totals.head_office_out_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(totals.drawer_expected_paisa)}</td>
                    <td className={tdNumCls} />
                    <td className={`${tdNumCls} ${totals.variance_paisa < 0 ? cashMinus : totals.variance_paisa > 0 ? cashPlus : ""}`}>
                      {signed(totals.variance_paisa)}
                    </td>
                  </tr>
                </tfoot>
              </table>
              {paging.pager}
            </div>
            {data.counter_history?.truncated && (
              <p className="mt-2 text-xs font-semibold text-muted">
                Showing the latest {data.counter_history.limit ?? 2000} sessions —
                narrow the date range for older sessions.
              </p>
            )}
          </>
        ))}
    </Card>
  );
}
