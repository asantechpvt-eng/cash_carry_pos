"use client";

// Retail Reports (060, Wave 1 c6/c7) — /retail/reports.
// Dead stock, slow/fast movers, stock ageing, and the rule-based
// suggested reorder list. Every figure comes from
// GET /api/retail/reports/stock-health; the reorder suggestion is a
// plain sales-velocity rule and is labelled exactly that way.

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { apiGet, apiPost } from "@/lib/client";
import {
  findReport,
  isReportGroupOpen,
  reportVisibleToRole,
  searchReportGroups,
  toggleReportGroup,
} from "@/lib/retail-reports-hub";
import { formatPaisa } from "@/lib/money";
import { formatAuditDetails } from "@/lib/retail-reports-c7";
import {
  filterLedgerCustomers,
  filterReportExpenses,
} from "@/lib/retail-list-search";
import {
  buildKhataReminderMessage,
  khataAgePhrase,
  waLink,
} from "@/lib/retail-whatsapp";
import {
  Card,
  EmptyNote,
  ErrorBox,
  PageHeader,
  StatCard,
  btnCls,
  btnGhostCls,
  inputCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  thCls,
  thNumCls,
  theadCls,
  trCls,
} from "../../components/ui";
import {
  ExceptionsSection,
  ExportButtons,
  ManualProfitsSection,
  DiscountedItemsSection,
  MissedSalesSection,
  MonthlyChartSection,
  PurchasesSection,
  ReportPrintShell,
  ReturnItemsSection,
  TopSellingSection,
  karachiMonthRangeDefaults,
  karachiToday,
  monthRangeDefaults,
} from "../components/ReportSections";
import { ZReportButton } from "../day-close/CashTruthSections";

interface Fact {
  product_id: string;
  sku: string;
  name: string;
  base_unit: string;
  stock_qty: number;
  stock_value_paisa: number;
  last_sale_date: string | null;
  units_sold_30d: number;
}
interface DeadRow extends Fact {
  days_since_last_sale: number | null;
}
interface Suggestion extends Fact {
  avg_daily_sales: number;
  days_of_stock_left: number | null;
  suggested_reorder_qty: number;
}
interface Report {
  generated_for_date: string;
  settings: { retail_dead_stock_days: number; retail_forecast_lead_days: number };
  dead_stock: DeadRow[];
  movers: { fast: Fact[]; slow: Fact[] };
  ageing: { key: string; label: string; qty: number; value_paisa: number; batch_count: number }[];
  suggested_reorder: Suggestion[];
}

function fmtQty(qty: number, unit: string): string {
  const n = Math.round(qty * 1000) / 1000;
  return `${Number.isInteger(n) ? String(n) : String(n)} ${unit}`;
}


// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Sales report by day (Phase 5) — the grouped day report from
// GET /api/retail/reports/sales, with the totals row as the table
// footer. The export buttons download the same grouped rows
// (sales-report kind); the per-bill detail export stays in the
// Export CSV card below.
// ---------------------------------------------------------------------------

interface SalesDayRow {
  key: string;
  bills: number;
  gross_paisa: number;
  discount_paisa: number;
  total_paisa: number;
  cash_paisa: number;
  card_paisa: number;
  credit_paisa: number;
  jazzcash_paisa: number;
  easypaisa_paisa: number;
  bank_transfer_paisa: number;
  cash_on_delivery_paisa: number;
  split_paisa: number;
}

interface SplitBreakdownEntry {
  method: string;
  label: string;
  amount_paisa: number;
}

function SalesReportSection() {
  const [range, setRange] = useState(monthRangeDefaults);
  const [report, setReport] = useState<{ rows: SalesDayRow[]; totals: SalesDayRow; branches: { id: string; name: string }[]; branch_filter: string; split_breakdown: SplitBreakdownEntry[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // (D2) Branch picker: "all" or one branch id. Shown only when
  // the tenant has more than one branch — a single-branch bakery
  // never sees a picker.
  const [branch, setBranch] = useState<string>("all");
  // (D5) Department filter: "all", one department id, or "general"
  // (lines carrying no department). Departments load best-effort —
  // a tenant without the module gets a 403 and no filter renders.
  const [department, setDepartment] = useState<string>("all");
  const [departments, setDepartments] = useState<{ id: string; name: string }[]>([]);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{ departments: { id: string; name: string }[] }>(
          "/api/retail/departments",
        );
        if (live) setDepartments(res.departments ?? []);
      } catch {
        if (live) setDepartments([]);
      }
    })();
    return () => { live = false; };
  }, []);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const query = new URLSearchParams({ from: range.from, to: range.to, groupBy: "day" });
        if (branch !== "all") query.set("branch", branch);
        if (department !== "all") query.set("department", department);
        const res = await apiGet<{ rows: SalesDayRow[]; totals: SalesDayRow; branches: { id: string; name: string }[]; branch_filter: string; split_breakdown?: SplitBreakdownEntry[] }>(
          `/api/retail/reports/sales?${query.toString()}`,
        );
        if (live) {
          setReport({ rows: res.rows, totals: res.totals, branches: res.branches ?? [], branch_filter: res.branch_filter ?? "all", split_breakdown: res.split_breakdown ?? [] });
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => { live = false; };
  }, [range, branch, department]);

  return (
    <Card title="Sales report — by day">
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="text-sm text-muted">
          From
          <input type="date" className={inputCls} value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} />
        </label>
        <label className="text-sm text-muted">
          To
          <input type="date" className={inputCls} value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} />
        </label>
        {report && report.branches.length > 1 && (
          <label className="text-sm text-muted">
            Branch
            <select className={inputCls} value={branch} onChange={(e) => setBranch(e.target.value)}>
              <option value="all">All branches</option>
              {report.branches.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>
          </label>
        )}
        {departments.length > 0 && (
          <label className="text-sm text-muted">
            Department
            <select className={inputCls} value={department} onChange={(e) => setDepartment(e.target.value)}>
              <option value="all">All departments</option>
              <option value="general">General (no department)</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </select>
          </label>
        )}
        <ExportButtons base="/api/retail/exports/sales-report" query={`from=${range.from}&to=${range.to}${branch !== "all" ? `&branch=${branch}` : ""}${department !== "all" ? `&department=${department}` : ""}`} />
        <span className="text-xs text-muted">Reconciles with day close, day for day. Exports follow the branch and department filters above.</span>
      </div>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading sales report…</p>}
      {report && (
        report.rows.length === 0 ? (
          <EmptyNote>No sales in this range.</EmptyNote>
        ) : (
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Day</th>
                  <th className={thNumCls}>Bills</th>
                  <th className={thNumCls}>Gross</th>
                  <th className={thNumCls}>Discount</th>
                  <th className={thNumCls}>Total</th>
                  <th className={thNumCls}>Cash</th>
                  <th className={thNumCls}>Card</th>
                  <th className={thNumCls}>Credit</th>
                  <th className={thNumCls}>JazzCash</th>
                  <th className={thNumCls}>EasyPaisa</th>
                  <th className={thNumCls}>Bank Transfer</th>
                  <th className={thNumCls}>COD</th>
                  <th className={thNumCls}>Split</th>
                </tr>
              </thead>
              <tbody>
                {report.rows.map((r) => (
                  <tr key={r.key} className={`border-t border-line ${trCls}`}>
                    <td className={tdCls}>{r.key}</td>
                    <td className={tdNumCls}>{r.bills}</td>
                    <td className={tdNumCls}>{formatPaisa(r.gross_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(r.discount_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(r.total_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(r.cash_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(r.card_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(r.credit_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(r.jazzcash_paisa ?? 0)}</td>
                    <td className={tdNumCls}>{formatPaisa(r.easypaisa_paisa ?? 0)}</td>
                    <td className={tdNumCls}>{formatPaisa(r.bank_transfer_paisa ?? 0)}</td>
                    <td className={tdNumCls}>{formatPaisa(r.cash_on_delivery_paisa ?? 0)}</td>
                    <td className={tdNumCls}>{formatPaisa(r.split_paisa ?? 0)}</td>
                  </tr>
                ))}
                <tr className={`border-t border-line ${trCls} font-semibold`}>
                  <td className={tdCls}>Total</td>
                  <td className={tdNumCls}>{report.totals.bills}</td>
                  <td className={tdNumCls}>{formatPaisa(report.totals.gross_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(report.totals.discount_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(report.totals.total_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(report.totals.cash_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(report.totals.card_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(report.totals.credit_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(report.totals.jazzcash_paisa ?? 0)}</td>
                  <td className={tdNumCls}>{formatPaisa(report.totals.easypaisa_paisa ?? 0)}</td>
                  <td className={tdNumCls}>{formatPaisa(report.totals.bank_transfer_paisa ?? 0)}</td>
                  <td className={tdNumCls}>{formatPaisa(report.totals.cash_on_delivery_paisa ?? 0)}</td>
                  <td className={tdNumCls}>{formatPaisa(report.totals.split_paisa ?? 0)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        )
      )}
      {report && report.split_breakdown.length > 0 && (
        <p className="text-xs text-muted">
          Split bills were paid by:{" "}
          {report.split_breakdown.map((e) => `${e.label} ${formatPaisa(e.amount_paisa)}`).join(" · ")}
          {" "}(these portions make up the Split column above).
        </p>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Purchases report (Phase 5) — goods received notes in the range.
// A GRN is a purchase once POSTED (180); drafts are listed with
// their status and only posted notes add stock.
// ---------------------------------------------------------------------------

interface PurchaseGrn {
  grn_no: string;
  created_at: string;
  supplier_name: string;
  status: string;
  item_count: number;
  total_cost_paisa: number;
  received_at: string | null;
}

// ---------------------------------------------------------------------------
// Consolidated report (Phase B/D5, spec §3.6) — per-branch and
// chain-consolidated sales + profit estimate, per-branch stock value
// + credit outstanding, per-department sales + profit, expiry
// alerts, and the supplier ledger with its attribution limitation
// stated on screen. The chain row is Σ branches by construction.
// ---------------------------------------------------------------------------

interface ConsolidatedData {
  from: string;
  to: string;
  branches: { id: string; name: string }[];
  departments: { id: string; name: string }[];
  scopes: { scheme: string; loyalty: string };
  per_branch: {
    branch_id: string | null;
    branch_name: string | null;
    bills: number;
    sales_paisa: number;
    profit_estimate_paisa: number;
    cash_paisa: number;
    card_paisa: number;
    credit_paisa: number;
  }[];
  chain: {
    bills: number;
    sales_paisa: number;
    profit_estimate_paisa: number;
    cash_paisa: number;
    card_paisa: number;
    credit_paisa: number;
  };
  stock_by_branch: { branch_id: string | null; branch_name: string | null; stock_value_paisa: number; batch_count: number }[];
  credit_by_branch: { branch_id: string | null; branch_name: string | null; outstanding_paisa: number }[];
  credit_unallocated_paisa: number;
  credit_total_outstanding_paisa: number;
  departments_cards: { department_id: string | null; department_name: string; sales_paisa: number; cost_paisa: number; profit_estimate_paisa: number }[];
  department_total_sales_paisa: number;
  expiry_by_branch: { branch_id: string | null; branch_name: string | null; expired_paisa: number; expiring_soon_paisa: number }[];
  supplier: { id: string; name: string; summary: { remainingBalancePaisa: number } }[];
  supplier_limitation: string;
}

function ConsolidatedReportSection() {
  const [range, setRange] = useState(monthRangeDefaults);
  const [report, setReport] = useState<ConsolidatedData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [branch, setBranch] = useState<string>("all");
  const [department, setDepartment] = useState<string>("all");

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const query = new URLSearchParams({ from: range.from, to: range.to });
        if (branch !== "all") query.set("branch", branch);
        if (department !== "all") query.set("department", department);
        const res = await apiGet<ConsolidatedData>(
          `/api/retail/reports/consolidated?${query.toString()}`,
        );
        if (live) {
          setReport(res);
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => { live = false; };
  }, [range, branch, department]);

  return (
    <Card title="Consolidated report — branches, departments, P&L">
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="text-sm text-muted">
          From
          <input type="date" className={inputCls} value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} />
        </label>
        <label className="text-sm text-muted">
          To
          <input type="date" className={inputCls} value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} />
        </label>
        {report && report.branches.length > 1 && (
          <label className="text-sm text-muted">
            Branch
            <select className={inputCls} value={branch} onChange={(e) => setBranch(e.target.value)}>
              <option value="all">All branches</option>
              {report.branches.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>
          </label>
        )}
        {report && report.departments.length > 0 && (
          <label className="text-sm text-muted">
            Department
            <select className={inputCls} value={department} onChange={(e) => setDepartment(e.target.value)}>
              <option value="all">All departments</option>
              <option value="general">General (no department)</option>
              {report.departments.map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </select>
          </label>
        )}
      </div>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading consolidated report…</p>}
      {report && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <StatCard label="Chain sales" value={formatPaisa(report.chain.sales_paisa)} sub={`${report.chain.bills} completed bills`} icon={<span aria-hidden>Rs</span>} />
            <StatCard label="Chain profit (est.)" value={formatPaisa(report.chain.profit_estimate_paisa)} sub="Sales minus cost at current prices" icon={<span aria-hidden>◈</span>} />
            <StatCard label="Stock value" value={formatPaisa(report.stock_by_branch.reduce((s, b) => s + b.stock_value_paisa, 0))} sub="All branches, at batch cost" icon={<span aria-hidden>▦</span>} />
            <StatCard label="Credit outstanding" value={formatPaisa(report.credit_total_outstanding_paisa)} sub="All customers, all branches" icon={<span aria-hidden>◈</span>} />
          </div>
          <p className="text-xs text-muted">
            Schemes: {report.scopes.scheme}-wide · Loyalty: {report.scopes.loyalty}-wide (Settings → Bakery / Department Store).
          </p>
          {report.per_branch.length > 0 && (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>Branch</th>
                    <th className={thNumCls}>Bills</th>
                    <th className={thNumCls}>Sales</th>
                    <th className={thNumCls}>Profit (est.)</th>
                    <th className={thNumCls}>Stock value</th>
                    <th className={thNumCls}>Credit outstanding</th>
                  </tr>
                </thead>
                <tbody>
                  {report.per_branch.map((row) => {
                    const stock = report.stock_by_branch.find((s) => s.branch_id === row.branch_id);
                    const credit = report.credit_by_branch.find((c) => c.branch_id === row.branch_id);
                    return (
                      <tr key={row.branch_id ?? "branch"} className={trCls}>
                        <td className={tdCls}>{row.branch_name ?? "Unknown branch"}</td>
                        <td className={tdNumCls}>{row.bills}</td>
                        <td className={tdNumCls}>{formatPaisa(row.sales_paisa)}</td>
                        <td className={tdNumCls}>{formatPaisa(row.profit_estimate_paisa)}</td>
                        <td className={tdNumCls}>{formatPaisa(stock?.stock_value_paisa ?? 0)}</td>
                        <td className={tdNumCls}>{formatPaisa(credit?.outstanding_paisa ?? 0)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {report.credit_unallocated_paisa !== 0 && (
            <p className="text-xs text-muted">
              Unallocated credit {formatPaisa(report.credit_unallocated_paisa)} — payments with no open credit-sale lot to settle (e.g. advance payments taken before any sale).
            </p>
          )}
          {report.departments_cards.length > 0 && (
            <div>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-faint">Per-department sales &amp; profit</p>
              <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                {report.departments_cards.map((d) => (
                  <StatCard
                    key={d.department_id ?? "general"}
                    label={d.department_name}
                    value={formatPaisa(d.sales_paisa)}
                    sub={`Profit (est.) ${formatPaisa(d.profit_estimate_paisa)}`}
                    icon={<span aria-hidden>▤</span>}
                  />
                ))}
              </div>
            </div>
          )}
          {report.expiry_by_branch.some((e) => e.expired_paisa > 0 || e.expiring_soon_paisa > 0) && (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>Branch</th>
                    <th className={thNumCls}>Expired stock value</th>
                    <th className={thNumCls}>Expiring within 30 days</th>
                  </tr>
                </thead>
                <tbody>
                  {report.expiry_by_branch.map((e) => (
                    <tr key={e.branch_id ?? "branch"} className={trCls}>
                      <td className={tdCls}>{e.branch_name ?? "Unknown branch"}</td>
                      <td className={tdNumCls}>{formatPaisa(e.expired_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(e.expiring_soon_paisa)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="text-xs text-muted">{report.supplier_limitation}</p>
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Sales insights (Wave 2 h7) — factual, rule-based figures over the
// last 7 or 30 days: daily trend, top products, top category, best
// counter. No forecasting — every number is a plain total of the
// period's completed sales.
// ---------------------------------------------------------------------------

interface Insights {
  days: number;
  trend: { date: string; revenue_paisa: number; units: number; bills: number }[];
  total_revenue_paisa: number;
  total_units: number;
  total_bills: number;
  top_by_revenue: { product_id: string; product_name: string; revenue_paisa: number; units: number }[];
  top_by_units: { product_id: string; product_name: string; revenue_paisa: number; units: number }[];
  top_category: { category: string; revenue_paisa: number } | null;
  best_counter: { counter_no: number; revenue_paisa: number; bills: number } | null;
}

function InsightsSection() {
  const [days, setDays] = useState(30);
  const [insights, setInsights] = useState<Insights | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{ insights: Insights }>(`/api/retail/reports/insights?days=${days}`);
        if (live) {
          setInsights(res.insights);
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => { live = false; };
  }, [days]);

  const maxRevenue = insights?.trend.reduce((m, t) => Math.max(m, t.revenue_paisa), 0) ?? 0;

  return (
    <Card title="Sales insights">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <span className="text-sm text-muted">Period:</span>
        {[7, 30].map((d) => (
          <button
            key={d}
            type="button"
            onClick={() => setDays(d)}
            className={days === d ? btnCls : btnGhostCls}
            aria-pressed={days === d}
          >
            Last {d} days
          </button>
        ))}
        <span className="ml-auto text-xs text-muted">
          Totals of completed sales in the period — no estimates.
        </span>
      </div>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {insights === null && !error && <p className="text-sm text-muted">Loading sales insights…</p>}
      {insights && (
        <>
          <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
            <StatCard label={`Revenue (last ${days} days)`} value={formatPaisa(insights.total_revenue_paisa)} sub={`${insights.total_bills} completed bills`} icon={<span aria-hidden>Rs</span>} />
            <StatCard label="Units Sold" value={String(insights.total_units)} sub="Base units across all bills" icon={<span aria-hidden>▦</span>} />
            <StatCard label="Top Category" value={insights.top_category?.category ?? "—"} sub={insights.top_category ? formatPaisa(insights.top_category.revenue_paisa) : "No sales in the period"} icon={<span aria-hidden>◈</span>} />
            <StatCard label="Best Counter" value={insights.best_counter ? `Counter ${insights.best_counter.counter_no}` : "—"} sub={insights.best_counter ? `${formatPaisa(insights.best_counter.revenue_paisa)} · ${insights.best_counter.bills} bills` : "No sales in the period"} icon={<span aria-hidden>▤</span>} />
          </div>

          <div className="mt-6">
            <p className="mb-2 text-sm font-medium text-ink2">Revenue by day</p>
            <ul className="space-y-1.5">
              {insights.trend.map((t) => (
                <li key={t.date} className="flex items-center gap-3 text-sm">
                  <span className="w-24 shrink-0 text-muted">{t.date}</span>
                  <span className="h-3 flex-1 overflow-hidden rounded bg-inset">
                    <span
                      className="block h-full rounded bg-emerald-500/70"
                      style={{ width: maxRevenue > 0 ? `${Math.max((t.revenue_paisa / maxRevenue) * 100, t.revenue_paisa > 0 ? 2 : 0)}%` : "0%" }}
                    />
                  </span>
                  <span className="tnum w-28 shrink-0 text-right font-medium text-ink">{formatPaisa(t.revenue_paisa)}</span>
                  <span className="tnum w-20 shrink-0 text-right text-muted">{t.units} units</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="mt-6 grid gap-6 xl:grid-cols-2">
            <div>
              <p className="mb-2 text-sm font-medium text-ink2">Top 10 products by revenue</p>
              {insights.top_by_revenue.length === 0 ? (
                <EmptyNote>No sales in this period.</EmptyNote>
              ) : (
                <div className={tableWrapCls}>
                  <table className="w-full text-sm">
                    <thead className={theadCls}>
                      <tr><th className={thCls}>Product</th><th className={thNumCls}>Revenue</th><th className={thNumCls}>Units</th></tr>
                    </thead>
                    <tbody>
                      {insights.top_by_revenue.map((p) => (
                        <tr key={p.product_id} className={`border-t border-line ${trCls}`}>
                          <td className={tdCls}>{p.product_name}</td>
                          <td className={tdNumCls}>{formatPaisa(p.revenue_paisa)}</td>
                          <td className={tdNumCls}>{p.units}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            <div>
              <p className="mb-2 text-sm font-medium text-ink2">Top 10 products by units sold</p>
              {insights.top_by_units.length === 0 ? (
                <EmptyNote>No sales in this period.</EmptyNote>
              ) : (
                <div className={tableWrapCls}>
                  <table className="w-full text-sm">
                    <thead className={theadCls}>
                      <tr><th className={thCls}>Product</th><th className={thNumCls}>Units</th><th className={thNumCls}>Revenue</th></tr>
                    </thead>
                    <tbody>
                      {insights.top_by_units.map((p) => (
                        <tr key={p.product_id} className={`border-t border-line ${trCls}`}>
                          <td className={tdCls}>{p.product_name}</td>
                          <td className={tdNumCls}>{p.units}</td>
                          <td className={tdNumCls}>{formatPaisa(p.revenue_paisa)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Sales tax report (Wave 3 i3) — per month, per tax rate: taxable
// sales and tax collected, from the STORED per-sale tax figures.
// The FBR status line is exact: the integration is not active, so
// this report supports the shop's own filing — nothing was
// submitted to any authority by the system.
// ---------------------------------------------------------------------------

interface TaxReport {
  month: string;
  tax_authority: string;
  gst_on_bills_enabled: boolean;
  fbr_status: string;
  groups: {
    tax_rate_percent: number;
    tax_authority: string;
    taxable_paisa: number;
    tax_paisa: number;
    bills: number;
  }[];
  total_taxable_paisa: number;
  total_tax_paisa: number;
}

function TaxSection() {
  const [month, setMonth] = useState(() =>
    new Date().toISOString().slice(0, 7),
  );
  const [report, setReport] = useState<TaxReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{ report: TaxReport }>(`/api/retail/reports/tax?month=${month}`);
        if (live) {
          setReport(res.report);
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => { live = false; };
  }, [month]);

  return (
    <Card title="Sales tax report">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <label className="text-sm text-muted">
          Month
          <input
            type="month"
            className={inputCls}
            value={month}
            onChange={(e) => setMonth(e.target.value)}
          />
        </label>
        <a href={`/api/retail/exports/tax?month=${month}`} className={btnGhostCls}>
          Export CSV — Sales Tax
        </a>
        <a href={`/api/retail/exports/tax?month=${month}&format=pdf`} className={btnGhostCls}>
          Export PDF — Sales Tax
        </a>
        <a href={`/api/retail/exports/tax?month=${month}&format=xlsx`} className={btnGhostCls}>
          Export Excel — Sales Tax
        </a>
        <span className="text-xs text-muted">
          Figures are the tax stored on each completed bill in the month.
        </span>
      </div>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report && (
        <>
          <p role="status" className="mb-4 rounded-xl border border-line bg-inset/50 px-3.5 py-2.5 text-sm text-muted">
            {report.fbr_status}. This report is for your own tax filing; keep your
            invoices and file with {report.tax_authority} as usual.
          </p>
          {!report.gst_on_bills_enabled && report.groups.length === 0 ? (
            <EmptyNote>
              GST on bills is off for this shop (System Configuration), so no tax is being
              stored on bills yet.
            </EmptyNote>
          ) : report.groups.length === 0 ? (
            <EmptyNote>No taxed sales in this month.</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>Authority</th>
                    <th className={thNumCls}>GST Rate</th>
                    <th className={thNumCls}>Bills</th>
                    <th className={thNumCls}>Taxable Sales</th>
                    <th className={thNumCls}>Tax Collected</th>
                  </tr>
                </thead>
                <tbody>
                  {report.groups.map((g) => (
                    <tr key={`${g.tax_authority}-${g.tax_rate_percent}`} className={`border-t border-line ${trCls}`}>
                      <td className={tdCls}>{g.tax_authority}</td>
                      <td className={tdNumCls}>{g.tax_rate_percent}%</td>
                      <td className={tdNumCls}>{g.bills}</td>
                      <td className={tdNumCls}>{formatPaisa(g.taxable_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(g.tax_paisa)}</td>
                    </tr>
                  ))}
                  <tr className={`border-t border-line ${trCls} font-semibold`}>
                    <td className={tdCls}>Total</td>
                    <td className={tdNumCls}>—</td>
                    <td className={tdNumCls}>{report.groups.reduce((a, g) => a + g.bills, 0)}</td>
                    <td className={tdNumCls}>{formatPaisa(report.total_taxable_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(report.total_tax_paisa)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Manual Profits (Phase 5, Xona parity) — hand-entered profit the till
// did not capture. The list is append-only (no edit/delete); a record
// never touches the journal or the sales totals.
// ---------------------------------------------------------------------------


// ---------------------------------------------------------------------------
// Expenses with categories (Phase 5, Xona parity) — read-only retail
// view over the shared expenses table. Creating, editing and voiding
// stay on the accounting screens; voided rows stay listed but are
// excluded from the totals.
// ---------------------------------------------------------------------------

interface ExpenseRow {
  id: string;
  expense_date: string;
  category_name: string;
  account_name: string;
  branch_name: string;
  amount_paisa: number;
  paid_from: string;
  note: string | null;
  status: string;
  created_by_name: string | null;
}

function ExpensesSection() {
  const [range, setRange] = useState(monthRangeDefaults);
  const [report, setReport] = useState<{
    expenses: ExpenseRow[];
    by_category: { category: string; total_paisa: number; count: number }[];
    total_paisa: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const visible = useMemo(
    () => filterReportExpenses(report?.expenses ?? [], query),
    [report, query],
  );

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{
          expenses: ExpenseRow[];
          by_category: { category: string; total_paisa: number; count: number }[];
          total_paisa: number;
        }>(`/api/retail/reports/expenses?from=${range.from}&to=${range.to}`);
        if (live) {
          setReport(res);
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => { live = false; };
  }, [range]);

  return (
    <Card title="Shop Accounting Transaction / Expense Report (A-06)">
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="text-sm text-muted">
          From
          <input type="date" className={inputCls} value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} />
        </label>
        <label className="text-sm text-muted">
          To
          <input type="date" className={inputCls} value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} />
        </label>
        <ExportButtons base="/api/retail/exports/expenses" query={`from=${range.from}&to=${range.to}`} />
        <span className="text-xs text-muted">
          {report ? `Total ${formatPaisa(report.total_paisa)} (active only; voided rows excluded)` : ""}
        </span>
      </div>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading Shop Accounting Transaction / Expense Report…</p>}
      {report && (
        <>
          {report.by_category.length > 0 && (
            <div className={`${tableWrapCls} mb-4`}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>Category</th>
                    <th className={thNumCls}>Entries</th>
                    <th className={thNumCls}>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {report.by_category.map((c) => (
                    <tr key={c.category} className={`border-t border-line ${trCls}`}>
                      <td className={`${tdCls} font-medium text-ink`}>{c.category}</td>
                      <td className={tdNumCls}>{c.count}</td>
                      <td className={tdNumCls}>{formatPaisa(c.total_paisa)}</td>
                    </tr>
                  ))}
                  <tr className={`border-t border-line ${trCls} font-semibold`}>
                    <td className={tdCls}>Total</td>
                    <td className={tdNumCls}>{report.by_category.reduce((s, c) => s + c.count, 0)}</td>
                    <td className={tdNumCls}>{formatPaisa(report.total_paisa)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
          {report.expenses.length === 0 ? (
            <EmptyNote>No expenses in this range.</EmptyNote>
          ) : visible.length === 0 ? (
            <EmptyNote>No expenses match this search.</EmptyNote>
          ) : (
            <>
              <div className="mb-4 flex flex-wrap items-end gap-3">
                <label className="text-sm text-muted">
                  Search
                  <input
                    type="text"
                    className={inputCls}
                    value={query}
                    placeholder="Search by category, note, account or branch"
                    onChange={(e) => setQuery(e.target.value)}
                    aria-label="Search report expenses"
                  />
                </label>
                <span className="text-xs text-muted">
                  {visible.length} of {report.expenses.length} expenses shown
                </span>
              </div>
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>Date</th>
                    <th className={thCls}>Category</th>
                    <th className={thCls}>Account</th>
                    <th className={thNumCls}>Amount</th>
                    <th className={thCls}>Paid From</th>
                    <th className={thCls}>Note</th>
                    <th className={thCls}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((e) => (
                    <tr key={e.id} className={`border-t border-line ${trCls}`}>
                      <td className={tdCls}>{e.expense_date}</td>
                      <td className={tdCls}>{e.category_name}</td>
                      <td className={tdCls}>{e.account_name}</td>
                      <td className={tdNumCls}>{formatPaisa(e.amount_paisa)}</td>
                      <td className={tdCls}>{e.paid_from}</td>
                      <td className={tdCls}>{e.note ?? "—"}</td>
                      <td className={tdCls}>{e.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            </>
          )}
        </>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Ledgers (Phase 5) — the customer credit ledgers, read from the
// existing credit API. NOTE: the xona-p4-ledgers branch sits at the
// same base commit as this one, so no Phase 4 hook exists to wire —
// this section reads GET /api/retail/credit directly, the same
// source the ledger screen and the ledgers export use.
// ---------------------------------------------------------------------------

interface LedgerCustomer {
  id: string;
  name: string;
  phone: string;
  customer_type: string;
  credit_limit_paisa: number;
  outstanding_paisa: number;
  usage_percent: number;
  over_limit: boolean;
  aging: { days0to30: number; days31to60: number; over60: number };
  last_purchase_at: string | null;
  last_payment_at: string | null;
}

function LedgersSection() {
  const [customers, setCustomers] = useState<LedgerCustomer[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const visible = useMemo(
    () => filterLedgerCustomers(customers ?? [], query),
    [customers, query],
  );

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{ customers: LedgerCustomer[] }>("/api/retail/credit");
        if (live) {
          setCustomers(res.customers);
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => { live = false; };
  }, []);

  const totalOutstanding = customers?.reduce((s, c) => s + c.outstanding_paisa, 0) ?? 0;

  return (
    <Card title="Customer ledgers — credit">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <ExportButtons base="/api/retail/exports/ledgers" />
        <span className="text-xs text-muted">
          {customers ? `${customers.length} customers · ${formatPaisa(totalOutstanding)} outstanding` : ""}
        </span>
        <label className="text-sm text-muted">
          Search
          <input
            type="text"
            className={inputCls}
            value={query}
            placeholder="Search by customer name or phone"
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search customer ledgers"
          />
        </label>
        {customers && query.trim() !== "" && (
          <span className="text-xs text-muted">
            {visible.length} of {customers.length} customers shown
          </span>
        )}
      </div>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {customers === null && !error && <p className="text-sm text-muted">Loading ledgers…</p>}
      {customers && (
        customers.length === 0 ? (
          <EmptyNote>No customers yet.</EmptyNote>
        ) : visible.length === 0 ? (
          <EmptyNote>No customers match this search.</EmptyNote>
        ) : (
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Customer</th>
                  <th className={thCls}>Phone</th>
                  <th className={thNumCls}>Credit Limit</th>
                  <th className={thNumCls}>Outstanding</th>
                  <th className={thNumCls}>Usage</th>
                  <th className={thNumCls}>Ageing 0–30</th>
                  <th className={thNumCls}>Ageing 31–60</th>
                  <th className={thNumCls}>Ageing 60+</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((c) => (
                  <tr key={c.id} className={`border-t border-line ${trCls}`}>
                    <td className={tdCls}><span className="font-medium text-ink">{c.name}</span>{c.over_limit ? <span className="ml-2 text-xs font-semibold text-red-600">Over limit</span> : null}</td>
                    <td className={tdCls}>{c.phone}</td>
                    <td className={tdNumCls}>{formatPaisa(c.credit_limit_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(c.outstanding_paisa)}</td>
                    <td className={tdNumCls}>{c.usage_percent}%</td>
                    <td className={tdNumCls}>{formatPaisa(c.aging.days0to30)}</td>
                    <td className={tdNumCls}>{formatPaisa(c.aging.days31to60)}</td>
                    <td className={tdNumCls}>{formatPaisa(c.aging.over60)}</td>
                  </tr>
                ))}
                <tr className={`border-t border-line ${trCls} font-semibold`}>
                  <td className={tdCls}>Total</td>
                  <td className={tdCls} />
                  <td className={tdNumCls} />
                  <td className={tdNumCls}>{formatPaisa(totalOutstanding)}</td>
                  <td className={tdNumCls} />
                  <td className={tdNumCls} />
                  <td className={tdNumCls} />
                  <td className={tdNumCls} />
                </tr>
              </tbody>
            </table>
          </div>
        )
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// CSV exports (Wave 2 h6)
// ---------------------------------------------------------------------------

function ExportsCard() {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const salesQuery = from || to ? `?${new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}) }).toString()}` : "";
  const salesHref = (format: string) =>
    `/api/retail/exports/sales${salesQuery}${salesQuery ? "&" : "?"}format=${format}`;
  const kindHref = (kind: string, format: string) => `/api/retail/exports/${kind}?format=${format}`;
  const kinds: { kind: string; label: string }[] = [
    { kind: "sales", label: "Sales (per bill)" },
    { kind: "stock-health", label: "Stock Health" },
    { kind: "products", label: "Products" },
    { kind: "stock", label: "Stock" },
    { kind: "credit", label: "Credit" },
    { kind: "tax", label: "Sales Tax" },
    // Candela C6 (175) — the formal A-suite exports.
    { kind: "customer-ageing", label: "Ageing Receivable Report (A-25)" },
    { kind: "card-banks", label: "Credit Card Banks Report (A-22 / A-26)" },
    { kind: "bank-summary", label: "Day Wise Bank Summary Report (A-27)" },
    { kind: "income-statement", label: "Shop Income Statement Report (A-01)" },
    { kind: "inventory-worth", label: "Net Inventory Worth Report (A-02)" },
    { kind: "receivable-payable", label: "Receivable and Payable Report (A-05)" },
    // Candela C7 — the audit extras.
    { kind: "bank-deposits", label: "Bank Deposit Summary Report (A-21)" },
    { kind: "customer-receipts", label: "Date Wise Customer Receipt/Payment Report (A-09)" },
    { kind: "supplier-payments", label: "Date Wise Supplier Payments Report (A-10)" },
    { kind: "cash-position", label: "Daily Cash Position Report (A-23)" },
    { kind: "product-profit", label: "Product Profit / Margin (G)" },
    { kind: "customer-sales", label: "Customer Sales / Visit Analysis (H)" },
    { kind: "salesperson-sales", label: "Sales by Salesperson (C-11)" },
    { kind: "discounted-items", label: "Discounted Items Detail (J23)" },
    { kind: "return-items", label: "Return Items Report" },
    { kind: "audit-trail", label: "Audit Trail (B)" },
  ];
  return (
    <Card title="Export CSV / PDF / Excel">
      <p className="mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Download shop data as CSV, PDF or Excel files for spreadsheets or record keeping.
        Every file carries the same figures as the report on this page. Receipts and
        customer statements are printed from their own screens.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm text-muted">
          Sales from
          <input type="date" className={inputCls} value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="text-sm text-muted">
          Sales to
          <input type="date" className={inputCls} value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
        <a href={salesHref("csv")} className={btnGhostCls}>Export CSV — Sales</a>
        <a href={salesHref("pdf")} className={btnGhostCls}>Export PDF — Sales</a>
        <a href={salesHref("xlsx")} className={btnGhostCls}>Export Excel — Sales</a>
      </div>
      <div className="mt-3 flex flex-wrap gap-3">
        {kinds.slice(1).map(({ kind, label }) => (
          <span key={kind} className="flex flex-wrap gap-2">
            <a href={kindHref(kind, "csv")} className={btnGhostCls}>Export CSV — {label}</a>
            <a href={kindHref(kind, "pdf")} className={btnGhostCls}>Export PDF — {label}</a>
            <a href={kindHref(kind, "xlsx")} className={btnGhostCls}>Export Excel — {label}</a>
          </span>
        ))}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Candela C6 (175) — the formal A-suite reports. Every section reads
// its own /api/retail/reports/* route and offers the same table as
// CSV / PDF / Excel through the matching export kind, so the file
// can never disagree with the screen. Ranges default to the
// Karachi-correct month (karachiMonthRangeDefaults) — and since DoE
// Train B the shared monthRangeDefaults is the same Karachi month,
// so the older sections above default identically.
// ---------------------------------------------------------------------------

interface AgeingBucket {
  key: string;
  label: string;
  amountPaisa: number;
}

interface AgeingRow {
  id: string;
  name: string;
  phone: string;
  credit_limit_paisa: number;
  outstanding_paisa: number;
  buckets: AgeingBucket[];
  last_payment_at: string | null;
}

function bucketAmount(row: AgeingRow, key: string): number {
  return row.buckets.find((b) => b.key === key)?.amountPaisa ?? 0;
}

function CustomerAgeingSection() {
  const [asOf, setAsOf] = useState(karachiToday);
  const [report, setReport] = useState<{
    business_name: string | null;
    rows: AgeingRow[];
    totals: { outstanding_paisa: number; buckets: AgeingBucket[] };
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{
          business_name: string | null;
          rows: AgeingRow[];
          totals: { outstanding_paisa: number; buckets: AgeingBucket[] };
        }>(`/api/retail/reports/customer-ageing?asOf=${asOf}`);
        if (live) {
          setReport(res);
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, [asOf]);

  const totalFor = (key: string) =>
    report?.totals.buckets.find((b) => b.key === key)?.amountPaisa ?? 0;

  return (
    <Card title="Ageing Receivable Report (A-25)">
      <p className="mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        What each customer owes, aged by how long it has been owed — oldest unpaid credit first,
        FIFO, from the credit ledger. The bucket totals tie exactly to the total outstanding, which
        ties to the credit ledger. Customers with no open balance do not appear here.
      </p>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="text-sm text-muted">
          As of
          <input type="date" className={inputCls} value={asOf} onChange={(e) => setAsOf(e.target.value)} />
        </label>
        <ExportButtons base="/api/retail/exports/customer-ageing" query={`asOf=${asOf}`} />
      </div>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading ageing report…</p>}
      {report && (
        <>
          <p className="mb-3 text-sm font-semibold text-ink">
            {report.business_name ?? "Ageing Receivable"} — as of {asOf}
          </p>
          {report.rows.length === 0 ? (
            <EmptyNote>No customer owes anything as of this date.</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>Customer</th>
                    <th className={thCls}>Phone</th>
                    <th className={thNumCls}>Credit Limit</th>
                    <th className={thNumCls}>Outstanding</th>
                    <th className={thNumCls}>Current 0–30</th>
                    <th className={thNumCls}>31–60 Days</th>
                    <th className={thNumCls}>61–90 Days</th>
                    <th className={thNumCls}>Over 90 Days</th>
                    <th className={thCls}>Last Payment</th>
                    <th className={thCls}>Remind</th>
                  </tr>
                </thead>
                <tbody>
                  {report.rows.map((r) => {
                    // (T9 3.2) One-click khata reminder from the
                    // ageing row — outstanding + the oldest bucket
                    // as the age phrase; hidden without a number.
                    const link = waLink(
                      r.phone,
                      buildKhataReminderMessage({
                        shopName: report.business_name ?? "AsanTech Retail POS",
                        customerName: r.name,
                        outstandingPaisa: r.outstanding_paisa,
                        agePhrase: khataAgePhrase({
                          over90: bucketAmount(r, "over_90"),
                          days61to90: bucketAmount(r, "61_90"),
                          days31to60: bucketAmount(r, "31_60"),
                        }),
                      }),
                    );
                    return (
                    <tr key={r.id} className={`border-t border-line ${trCls}`}>
                      <td className={`${tdCls} font-medium text-ink`}>{r.name}</td>
                      <td className={tdCls}>{r.phone}</td>
                      <td className={tdNumCls}>{formatPaisa(r.credit_limit_paisa)}</td>
                      <td className={`${tdNumCls} font-semibold text-ink`}>{formatPaisa(r.outstanding_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(bucketAmount(r, "current"))}</td>
                      <td className={tdNumCls}>{formatPaisa(bucketAmount(r, "31_60"))}</td>
                      <td className={tdNumCls}>{formatPaisa(bucketAmount(r, "61_90"))}</td>
                      <td className={tdNumCls}>{formatPaisa(bucketAmount(r, "over_90"))}</td>
                      <td className={tdCls}>{r.last_payment_at ? r.last_payment_at.slice(0, 10) : "—"}</td>
                      <td className={tdCls}>
                        {link ? (
                          <a
                            href={link}
                            target="_blank"
                            rel="noreferrer"
                            className="font-semibold text-emerald-400 hover:underline"
                          >
                            Remind
                          </a>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-line font-bold text-ink">
                    <td className={tdCls}>Total</td>
                    <td className={tdCls} />
                    <td className={tdNumCls} />
                    <td className={tdNumCls}>{formatPaisa(report.totals.outstanding_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(totalFor("current"))}</td>
                    <td className={tdNumCls}>{formatPaisa(totalFor("31_60"))}</td>
                    <td className={tdNumCls}>{formatPaisa(totalFor("61_90"))}</td>
                    <td className={tdNumCls}>{formatPaisa(totalFor("over_90"))}</td>
                    <td className={tdCls} />
                    <td className={tdCls} />
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

interface CardBankTotal {
  bank_id: string;
  bank_name: string;
  amount_paisa: number;
  bills: number;
}

interface CardBankDay {
  date: string;
  banks: CardBankTotal[];
  day_total_paisa: number;
  day_bills: number;
}

function CardBanksSection() {
  const [range, setRange] = useState(karachiMonthRangeDefaults);
  const [report, setReport] = useState<{
    business_name: string | null;
    by_day: CardBankDay[];
    by_bank: CardBankTotal[];
    grand_total_paisa: number;
    grand_bills: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{
          business_name: string | null;
          by_day: CardBankDay[];
          by_bank: CardBankTotal[];
          grand_total_paisa: number;
          grand_bills: number;
        }>(`/api/retail/reports/card-banks?from=${range.from}&to=${range.to}`);
        if (live) {
          setReport(res);
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, [range]);

  return (
    <Card title="Day wise Credit Card Banks Report (A-22)">
      <p className="mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Card and bank-transfer sales broken down by bank — day-wise (A-22) and per bank (A-26).
        Split sales contribute only their card / bank-transfer legs. &ldquo;Unassigned (no bank
        recorded)&rdquo; is money from before banks were recorded, or from sales made while no
        banks were defined — it is never re-attributed.
      </p>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="text-sm text-muted">
          From
          <input type="date" className={inputCls} value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} />
        </label>
        <label className="text-sm text-muted">
          To
          <input type="date" className={inputCls} value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} />
        </label>
        <ExportButtons base="/api/retail/exports/card-banks" query={`from=${range.from}&to=${range.to}`} />
      </div>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading card-by-bank report…</p>}
      {report && (
        <>
          <p className="mb-3 text-sm font-semibold text-ink">
            {report.business_name ?? "Day wise Credit Card Banks Report"} — {range.from} to {range.to}
          </p>
          {report.by_day.length === 0 ? (
            <EmptyNote>No card or bank-transfer sales in this range.</EmptyNote>
          ) : (
            <>
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Day</th>
                      <th className={thCls}>Bank</th>
                      <th className={thNumCls}>Amount</th>
                      <th className={thNumCls}>Bills</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.by_day.flatMap((d) =>
                      d.banks.map((b) => (
                        <tr key={`${d.date}::${b.bank_id}`} className={`border-t border-line ${trCls}`}>
                          <td className={tdCls}>{d.date}</td>
                          <td className={`${tdCls} font-medium text-ink`}>{b.bank_name}</td>
                          <td className={tdNumCls}>{formatPaisa(b.amount_paisa)}</td>
                          <td className={tdNumCls}>{b.bills}</td>
                        </tr>
                      )),
                    )}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-line font-bold text-ink">
                      <td className={tdCls}>Total</td>
                      <td className={tdCls} />
                      <td className={tdNumCls}>{formatPaisa(report.grand_total_paisa)}</td>
                      <td className={tdNumCls}>{report.grand_bills}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
              <p className="mb-2 mt-5 text-sm font-semibold text-ink">Shop Credit Card Bank Report (A-26)</p>
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Bank</th>
                      <th className={thNumCls}>Amount</th>
                      <th className={thNumCls}>Bills</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.by_bank.map((b) => (
                      <tr key={b.bank_id} className={`border-t border-line ${trCls}`}>
                        <td className={`${tdCls} font-medium text-ink`}>{b.bank_name}</td>
                        <td className={tdNumCls}>{formatPaisa(b.amount_paisa)}</td>
                        <td className={tdNumCls}>{b.bills}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-line font-bold text-ink">
                      <td className={tdCls}>Total</td>
                      <td className={tdNumCls}>{formatPaisa(report.grand_total_paisa)}</td>
                      <td className={tdNumCls}>{report.grand_bills}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </>
          )}
        </>
      )}
    </Card>
  );
}

interface BankDaySummary {
  date: string;
  bank_id: string;
  bank_name: string;
  card_paisa: number;
  bank_transfer_paisa: number;
  deposit_paisa: number;
  total_paisa: number;
}

function BankSummarySection() {
  const [range, setRange] = useState(karachiMonthRangeDefaults);
  const [report, setReport] = useState<{
    business_name: string | null;
    by_day: { date: string; banks: BankDaySummary[]; day_total_paisa: number }[];
    totals: { card_paisa: number; bank_transfer_paisa: number; deposit_paisa: number; total_paisa: number };
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{
          business_name: string | null;
          by_day: { date: string; banks: BankDaySummary[]; day_total_paisa: number }[];
          totals: { card_paisa: number; bank_transfer_paisa: number; deposit_paisa: number; total_paisa: number };
        }>(`/api/retail/reports/bank-summary?from=${range.from}&to=${range.to}`);
        if (live) {
          setReport(res);
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, [range]);

  return (
    <Card title="Day Wise Bank Summary Report (A-27)">
      <p className="mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        What reached each bank each day — card sales, bank transfers and bank deposits. A deposit
        or a card / transfer leg with no bank recorded lands under &ldquo;Unassigned (no bank
        recorded)&rdquo; so the summary still ties to the day&apos;s money.
      </p>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="text-sm text-muted">
          From
          <input type="date" className={inputCls} value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} />
        </label>
        <label className="text-sm text-muted">
          To
          <input type="date" className={inputCls} value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} />
        </label>
        <ExportButtons base="/api/retail/exports/bank-summary" query={`from=${range.from}&to=${range.to}`} />
      </div>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading bank summary…</p>}
      {report && (
        <>
          <p className="mb-3 text-sm font-semibold text-ink">
            {report.business_name ?? "Day Wise Bank Summary Report"} — {range.from} to {range.to}
          </p>
          {report.by_day.length === 0 ? (
            <EmptyNote>No card, bank-transfer or deposit money in this range.</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>Day</th>
                    <th className={thCls}>Bank</th>
                    <th className={thNumCls}>Card</th>
                    <th className={thNumCls}>Bank Transfer</th>
                    <th className={thNumCls}>Deposits</th>
                    <th className={thNumCls}>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {report.by_day.flatMap((d) =>
                    d.banks.map((b) => (
                      <tr key={`${d.date}::${b.bank_id}`} className={`border-t border-line ${trCls}`}>
                        <td className={tdCls}>{d.date}</td>
                        <td className={`${tdCls} font-medium text-ink`}>{b.bank_name}</td>
                        <td className={tdNumCls}>{formatPaisa(b.card_paisa)}</td>
                        <td className={tdNumCls}>{formatPaisa(b.bank_transfer_paisa)}</td>
                        <td className={tdNumCls}>{formatPaisa(b.deposit_paisa)}</td>
                        <td className={`${tdNumCls} font-semibold text-ink`}>{formatPaisa(b.total_paisa)}</td>
                      </tr>
                    )),
                  )}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-line font-bold text-ink">
                    <td className={tdCls}>Total</td>
                    <td className={tdCls} />
                    <td className={tdNumCls}>{formatPaisa(report.totals.card_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(report.totals.bank_transfer_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(report.totals.deposit_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(report.totals.total_paisa)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

interface IncomeStatementLine {
  label: string;
  amount_paisa: number;
  bold?: boolean;
  note?: string;
}

function IncomeStatementSection() {
  const [range, setRange] = useState(karachiMonthRangeDefaults);
  const [report, setReport] = useState<{
    business_name: string | null;
    statement: { lines: IncomeStatementLine[]; net_income_paisa: number };
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{
          business_name: string | null;
          statement: { lines: IncomeStatementLine[]; net_income_paisa: number };
        }>(`/api/retail/reports/income-statement?from=${range.from}&to=${range.to}`);
        if (live) {
          setReport(res);
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, [range]);

  return (
    <Card title="Shop Income Statement Report (A-01)">
      <p className="mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        The formal income statement: revenue ex-tax, discounts, returns, sales tax collected, net
        revenue, cost of goods sold at actual batch cost (net of returns), gross profit, expenses by
        category, manual profits and net income. Scheme and loyalty discounts are breakdown lines
        only — already inside Discounts, never subtracted twice.
      </p>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="text-sm text-muted">
          From
          <input type="date" className={inputCls} value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} />
        </label>
        <label className="text-sm text-muted">
          To
          <input type="date" className={inputCls} value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} />
        </label>
        <ExportButtons base="/api/retail/exports/income-statement" query={`from=${range.from}&to=${range.to}`} />
      </div>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading income statement…</p>}
      {report && (
        <>
          <div className="mb-3 text-center">
            <p className="text-lg font-bold text-ink">{report.business_name ?? "Shop Income Statement Report"}</p>
            <p className="text-sm font-semibold text-ink">Shop Income Statement Report (A-01)</p>
            <p className="text-sm text-muted">
              {range.from} to {range.to} · Generated {karachiToday()}
            </p>
          </div>
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Line</th>
                  <th className={thNumCls}>Amount</th>
                </tr>
              </thead>
              <tbody>
                {report.statement.lines.map((l) => (
                  <tr key={l.label} className={`border-t border-line ${trCls} ${l.bold ? "font-bold text-ink" : ""}`}>
                    <td className={tdCls}>
                      {l.label}
                      {l.note && <span className="block text-xs font-normal text-muted">{l.note}</span>}
                    </td>
                    <td className={tdNumCls}>{formatPaisa(l.amount_paisa)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Card>
  );
}

interface InventoryWorthLine {
  product_id: string;
  sku: string;
  name: string;
  unit: string;
  qty_on_hand: number;
  cost_value_paisa: number;
  retail_value_paisa: number;
  margin_paisa: number;
  margin_percent: number | null;
}

function InventoryWorthSection() {
  const [report, setReport] = useState<{
    business_name: string | null;
    lines: InventoryWorthLine[];
    total_qty: number;
    total_cost_paisa: number;
    total_retail_paisa: number;
    total_margin_paisa: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{
          business_name: string | null;
          lines: InventoryWorthLine[];
          total_qty: number;
          total_cost_paisa: number;
          total_retail_paisa: number;
          total_margin_paisa: number;
        }>("/api/retail/reports/inventory-worth");
        if (live) {
          setReport(res);
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  return (
    <Card title="Net Inventory Worth Report (A-02)">
      <p className="mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Stock on hand: what it cost (batch cost), what it would sell for at the retail price, and
        the margin between them. Retail value is quantity × current retail price; the footer is the
        sum of the rows above it.
      </p>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <ExportButtons base="/api/retail/exports/inventory-worth" />
      </div>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading inventory worth…</p>}
      {report && (
        <>
          <div className="mb-3 text-center">
            <p className="text-lg font-bold text-ink">{report.business_name ?? "Net Inventory Worth Report"}</p>
            <p className="text-sm font-semibold text-ink">Net Inventory Worth Report (A-02)</p>
            <p className="text-sm text-muted">As of {karachiToday()}</p>
          </div>
          {report.lines.length === 0 ? (
            <EmptyNote>No stock on hand.</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>SKU</th>
                    <th className={thCls}>Product</th>
                    <th className={thCls}>Unit</th>
                    <th className={thNumCls}>On Hand</th>
                    <th className={thNumCls}>Cost Value</th>
                    <th className={thNumCls}>Retail Value</th>
                    <th className={thNumCls}>Margin</th>
                    <th className={thNumCls}>Margin %</th>
                  </tr>
                </thead>
                <tbody>
                  {report.lines.map((l) => (
                    <tr key={l.product_id} className={`border-t border-line ${trCls}`}>
                      <td className={tdCls}>{l.sku}</td>
                      <td className={`${tdCls} font-medium text-ink`}>{l.name}</td>
                      <td className={tdCls}>{l.unit}</td>
                      <td className={tdNumCls}>{Math.round(l.qty_on_hand * 1000) / 1000}</td>
                      <td className={tdNumCls}>{formatPaisa(l.cost_value_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(l.retail_value_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(l.margin_paisa)}</td>
                      <td className={tdNumCls}>{l.margin_percent === null ? "—" : `${l.margin_percent}%`}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-line font-bold text-ink">
                    <td className={tdCls}>Total</td>
                    <td className={tdCls} />
                    <td className={tdCls} />
                    <td className={tdNumCls}>{Math.round(report.total_qty * 1000) / 1000}</td>
                    <td className={tdNumCls}>{formatPaisa(report.total_cost_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(report.total_retail_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(report.total_margin_paisa)}</td>
                    <td className={tdNumCls} />
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

interface ReceivablePayableRow {
  id: string;
  name: string;
  phone: string;
  billed_paisa: number;
  paid_paisa: number;
  outstanding_paisa: number;
  group_name?: string | null;
}

interface ReceivableGroupSummary {
  group: string;
  customers: number;
  outstanding_paisa: number;
}

function ReceivablePayableSection() {
  const [range, setRange] = useState(karachiMonthRangeDefaults);
  const [report, setReport] = useState<{
    business_name: string | null;
    customers: ReceivablePayableRow[];
    suppliers: ReceivablePayableRow[];
    customer_groups?: ReceivableGroupSummary[];
    receivable_paisa: number;
    payable_paisa: number;
    net_position_paisa: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{
          business_name: string | null;
          customers: ReceivablePayableRow[];
          suppliers: ReceivablePayableRow[];
          customer_groups?: ReceivableGroupSummary[];
          receivable_paisa: number;
          payable_paisa: number;
          net_position_paisa: number;
        }>(`/api/retail/reports/receivable-payable?from=${range.from}&to=${range.to}`);
        if (live) {
          setReport(res);
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, [range]);

  return (
    <Card title="Receivable and Payable Report (A-05)">
      <p className="mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        What customers owe the shop and what the shop owes suppliers. Billed and paid are the
        range&apos;s activity; outstanding is always all-time, so it reconciles with the ledgers.
        Rows with no balance and no activity in the range do not appear.
      </p>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="text-sm text-muted">
          From
          <input type="date" className={inputCls} value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} />
        </label>
        <label className="text-sm text-muted">
          To
          <input type="date" className={inputCls} value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} />
        </label>
        <ExportButtons base="/api/retail/exports/receivable-payable" query={`from=${range.from}&to=${range.to}`} />
      </div>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading Receivable and Payable Report…</p>}
      {report && (
        <>
          <div className="mb-3 text-center">
            <p className="text-lg font-bold text-ink">{report.business_name ?? "Receivable and Payable"}</p>
            <p className="text-sm font-semibold text-ink">Receivable and Payable Report (A-05)</p>
            <p className="text-sm text-muted">
              {range.from} to {range.to} · Generated {karachiToday()}
            </p>
          </div>
          <div className="mb-5 grid grid-cols-3 gap-4">
            <StatCard label="Receivable" value={formatPaisa(report.receivable_paisa)} sub="Customers owe the shop" icon={<span aria-hidden>←</span>} />
            <StatCard label="Payable" value={formatPaisa(report.payable_paisa)} sub="The shop owes suppliers" icon={<span aria-hidden>→</span>} />
            <StatCard
              label="Net Position"
              value={formatPaisa(report.net_position_paisa)}
              sub="Receivable minus payable"
              icon={<span aria-hidden>∑</span>}
              alert={report.net_position_paisa < 0}
            />
          </div>
          <p className="mb-2 text-sm font-semibold text-ink">Receivable — customers</p>
          {report.customers.length === 0 ? (
            <EmptyNote>No customer balances or activity in this range.</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>Customer</th>
                    <th className={thCls}>Phone</th>
                    <th className={thCls}>Group</th>
                    <th className={thNumCls}>Billed</th>
                    <th className={thNumCls}>Paid</th>
                    <th className={thNumCls}>Outstanding</th>
                  </tr>
                </thead>
                <tbody>
                  {report.customers.map((c) => (
                    <tr key={c.id} className={`border-t border-line ${trCls}`}>
                      <td className={`${tdCls} font-medium text-ink`}>{c.name}</td>
                      <td className={tdCls}>{c.phone}</td>
                      <td className={tdCls}>{c.group_name ?? "—"}</td>
                      <td className={tdNumCls}>{formatPaisa(c.billed_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(c.paid_paisa)}</td>
                      <td className={`${tdNumCls} font-semibold text-ink`}>{formatPaisa(c.outstanding_paisa)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-line font-bold text-ink">
                    <td className={tdCls}>Total receivable</td>
                    <td className={tdCls} />
                    <td className={tdCls} />
                    <td className={tdNumCls} />
                    <td className={tdNumCls} />
                    <td className={tdNumCls}>{formatPaisa(report.receivable_paisa)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
          {(report.customer_groups ?? []).length > 0 && (
            <>
              <p className="mb-2 mt-5 text-sm font-semibold text-ink">Receivable by Customer Group</p>
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Group</th>
                      <th className={thNumCls}>Customers</th>
                      <th className={thNumCls}>Outstanding</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(report.customer_groups ?? []).map((g) => (
                      <tr key={g.group} className={`border-t border-line ${trCls}`}>
                        <td className={`${tdCls} font-medium text-ink`}>{g.group}</td>
                        <td className={tdNumCls}>{g.customers}</td>
                        <td className={`${tdNumCls} font-semibold text-ink`}>{formatPaisa(g.outstanding_paisa)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-line font-bold text-ink">
                      <td className={tdCls}>Total receivable</td>
                      <td className={tdNumCls} />
                      <td className={tdNumCls}>{formatPaisa(report.receivable_paisa)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </>
          )}
          <p className="mb-2 mt-5 text-sm font-semibold text-ink">Payable — suppliers</p>
          {report.suppliers.length === 0 ? (
            <EmptyNote>No supplier balances or activity in this range.</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>Supplier</th>
                    <th className={thCls}>Phone</th>
                    <th className={thNumCls}>Billed</th>
                    <th className={thNumCls}>Paid</th>
                    <th className={thNumCls}>Outstanding</th>
                  </tr>
                </thead>
                <tbody>
                  {report.suppliers.map((s) => (
                    <tr key={s.id} className={`border-t border-line ${trCls}`}>
                      <td className={`${tdCls} font-medium text-ink`}>{s.name}</td>
                      <td className={tdCls}>{s.phone}</td>
                      <td className={tdNumCls}>{formatPaisa(s.billed_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(s.paid_paisa)}</td>
                      <td className={`${tdNumCls} font-semibold text-ink`}>{formatPaisa(s.outstanding_paisa)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-line font-bold text-ink">
                    <td className={tdCls}>Total payable</td>
                    <td className={tdCls} />
                    <td className={tdNumCls} />
                    <td className={tdNumCls} />
                    <td className={tdNumCls}>{formatPaisa(report.payable_paisa)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Candela C7 — the audit extras (A-21, A-09, A-10, A-23, G, B).
// Same shape as the C6 sections above: Karachi month defaults,
// ExportButtons to the matching export kind, formal header with the
// shop name, and a totals footer that ties to the rows.
// ---------------------------------------------------------------------------

interface SupplierPayableRow {
  id: string;
  name: string;
  phone: string;
  payable_paisa: number;
}

interface SupplierPayablesBranch {
  branch_id: string;
  branch_name: string;
  suppliers: SupplierPayableRow[];
  total_payable_paisa: number;
}

function SupplierPayablesSection() {
  const [branch, setBranch] = useState<string>("all");
  const [branches, setBranches] = useState<{ id: string; name: string }[]>([]);
  const [report, setReport] = useState<{
    business_name: string | null;
    branch_filter: string;
    branches: SupplierPayablesBranch[];
    total_payable_paisa: number;
    consolidated_total_paisa: number;
    unattributed_paisa: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{
          business_name: string | null;
          branch_filter: string;
          branches: SupplierPayablesBranch[];
          total_payable_paisa: number;
          consolidated_total_paisa: number;
          unattributed_paisa: number;
        }>(`/api/retail/reports/supplier-payables?branch=${encodeURIComponent(branch)}`);
        if (live) {
          setReport(res);
          setError(null);
          if (branch === "all") {
            setBranches(res.branches.map((b) => ({ id: b.branch_id, name: b.branch_name })));
          }
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, [branch]);

  return (
    <Card title="Supplier Payables by Branch">
      <p className="mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Part of the Receivable and Payable Report (A-05) — what the shop owes each supplier, per branch — the exact per-branch payable
        (GRNs of the branch, stored-branch returns and stored-branch manual rows,
        migration 177), from the same ledger the Supplier Ledger screen uses. The
        branches below always reconcile: consolidated = all branches + unattributed,
        where unattributed is legacy rows written before any branch was recorded.
      </p>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        {branches.length > 1 && (
          <label className="text-sm text-muted">
            Branch
            <select className={inputCls} value={branch} onChange={(e) => setBranch(e.target.value)}>
              <option value="all">All branches</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>
          </label>
        )}
        <ExportButtons base="/api/retail/exports/supplier-payables" query={`branch=${branch}`} />
      </div>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading supplier payables…</p>}
      {report && (
        <>
          <p className="mb-3 text-sm font-semibold text-ink">
            {report.business_name ?? "Supplier Payables"} —{" "}
            {report.branch_filter === "all" ? "all branches" : (report.branches[0]?.branch_name ?? "")}
          </p>
          {report.branches.length === 0 || report.branches.every((b) => b.suppliers.length === 0) ? (
            <EmptyNote>No supplier payables.</EmptyNote>
          ) : (
            <>
              {report.branches.map((b) => (
                <div key={b.branch_id} className="mb-5">
                  <p className="mb-2 text-sm font-semibold text-ink">{b.branch_name}</p>
                  {b.suppliers.length === 0 ? (
                    <EmptyNote>No payables at this branch.</EmptyNote>
                  ) : (
                    <div className={tableWrapCls}>
                      <table className="w-full text-sm">
                        <thead className={theadCls}>
                          <tr>
                            <th className={thCls}>Supplier</th>
                            <th className={thCls}>Phone</th>
                            <th className={thNumCls}>Payable (Rs)</th>
                          </tr>
                        </thead>
                        <tbody>
                          {b.suppliers.map((s) => (
                            <tr key={s.id} className={`border-t border-line ${trCls}`}>
                              <td className={`${tdCls} font-medium text-ink`}>{s.name}</td>
                              <td className={tdCls}>{s.phone || "—"}</td>
                              <td className={tdNumCls}>{formatPaisa(s.payable_paisa)}</td>
                            </tr>
                          ))}
                        </tbody>
                        <tfoot>
                          <tr className="border-t-2 border-line font-bold text-ink">
                            <td className={tdCls} colSpan={2}>{b.branch_name} total</td>
                            <td className={tdNumCls}>{formatPaisa(b.total_payable_paisa)}</td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  )}
                </div>
              ))}
              <p className="text-sm text-muted">
                Branches total {formatPaisa(report.total_payable_paisa)} · Consolidated{" "}
                {formatPaisa(report.consolidated_total_paisa)}
                {report.unattributed_paisa !== 0 && (
                  <> · Unattributed (legacy rows, no branch) {formatPaisa(report.unattributed_paisa)}</>
                )}
              </p>
            </>
          )}
        </>
      )}
    </Card>
  );
}

interface BankDepositDayRow {
  date: string;
  bank_id: string;
  bank_name: string;
  amount_paisa: number;
  deposits: number;
}

interface BankDepositDetailRow {
  date: string;
  bank_id: string | null;
  bank_name: string | null;
  amount_paisa: number;
  note: string | null;
  counter_no: number;
  created_by_name: string | null;
  created_at: string;
}

function BankDepositsSection() {
  const [range, setRange] = useState(karachiMonthRangeDefaults);
  const [report, setReport] = useState<{
    business_name: string | null;
    entries: BankDepositDetailRow[];
    summary: {
      by_day: { date: string; banks: BankDepositDayRow[]; day_total_paisa: number; day_deposits: number }[];
      by_bank: BankDepositDayRow[];
      grand_total_paisa: number;
      grand_deposits: number;
    };
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{
          business_name: string | null;
          entries: BankDepositDetailRow[];
          summary: {
            by_day: { date: string; banks: BankDepositDayRow[]; day_total_paisa: number; day_deposits: number }[];
            by_bank: BankDepositDayRow[];
            grand_total_paisa: number;
            grand_deposits: number;
          };
        }>(`/api/retail/reports/bank-deposits?from=${range.from}&to=${range.to}`);
        if (live) {
          setReport(res);
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, [range]);

  return (
    <Card title="Bank Deposit Summary Report (A-21)">
      <p className="mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Every bank deposit in the range, grouped by day and by bank. A deposit with no bank
        recorded lands under &ldquo;Unassigned (no bank recorded)&rdquo; so the summary still ties
        to the day&apos;s money.
      </p>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="text-sm text-muted">
          From
          <input type="date" className={inputCls} value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} />
        </label>
        <label className="text-sm text-muted">
          To
          <input type="date" className={inputCls} value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} />
        </label>
        <ExportButtons base="/api/retail/exports/bank-deposits" query={`from=${range.from}&to=${range.to}`} />
      </div>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading bank deposits…</p>}
      {report && (
        <>
          <p className="mb-3 text-sm font-semibold text-ink">
            {report.business_name ?? "Bank Deposit Summary Report"} — {range.from} to {range.to}
          </p>
          {report.summary.by_day.length === 0 ? (
            <EmptyNote>No bank deposits in this range.</EmptyNote>
          ) : (
            <>
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Day</th>
                      <th className={thCls}>Bank</th>
                      <th className={thNumCls}>Amount</th>
                      <th className={thNumCls}>Deposits</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.summary.by_day.flatMap((d) =>
                      d.banks.map((b) => (
                        <tr key={`${d.date}::${b.bank_id}`} className={`border-t border-line ${trCls}`}>
                          <td className={tdCls}>{d.date}</td>
                          <td className={`${tdCls} font-medium text-ink`}>{b.bank_name}</td>
                          <td className={tdNumCls}>{formatPaisa(b.amount_paisa)}</td>
                          <td className={tdNumCls}>{b.deposits}</td>
                        </tr>
                      )),
                    )}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-line font-bold text-ink">
                      <td className={tdCls}>Total</td>
                      <td className={tdCls} />
                      <td className={tdNumCls}>{formatPaisa(report.summary.grand_total_paisa)}</td>
                      <td className={tdNumCls}>{report.summary.grand_deposits}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
              <p className="mb-2 mt-5 text-sm font-semibold text-ink">Deposits in this range</p>
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Day</th>
                      <th className={thCls}>Bank</th>
                      <th className={thNumCls}>Amount</th>
                      <th className={thNumCls}>Counter</th>
                      <th className={thCls}>Recorded By</th>
                      <th className={thCls}>Note</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.entries.map((e, i) => (
                      <tr key={`${e.created_at}::${i}`} className={`border-t border-line ${trCls}`}>
                        <td className={tdCls}>{e.date}</td>
                        <td className={`${tdCls} font-medium text-ink`}>{e.bank_name ?? "Unassigned (no bank recorded)"}</td>
                        <td className={tdNumCls}>{formatPaisa(e.amount_paisa)}</td>
                        <td className={tdNumCls}>{e.counter_no}</td>
                        <td className={tdCls}>{e.created_by_name ?? "—"}</td>
                        <td className={tdCls}>{e.note ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}
    </Card>
  );
}

interface CustomerReceiptRow {
  date: string;
  customer_id: string;
  customer_name: string;
  kind: string;
  amount_paisa: number;
  note: string | null;
  sale_id: string | null;
  created_at: string;
  created_by_name: string | null;
  received_paisa: number;
  billed_paisa: number;
  balance_paisa: number;
}

function CustomerReceiptsSection() {
  const [range, setRange] = useState(karachiMonthRangeDefaults);
  const [report, setReport] = useState<{
    business_name: string | null;
    rows: CustomerReceiptRow[];
    by_day: { date: string; billed_paisa: number; received_paisa: number; adjustments_paisa: number; openings_paisa: number; closing_balance_paisa: number }[];
    by_customer: { customer_id: string; customer_name: string; billed_paisa: number; received_paisa: number; net_paisa: number }[];
    totals: { billed_paisa: number; received_paisa: number; adjustments_paisa: number; openings_paisa: number; opening_balance_paisa: number; closing_balance_paisa: number };
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{
          business_name: string | null;
          rows: CustomerReceiptRow[];
          by_day: { date: string; billed_paisa: number; received_paisa: number; adjustments_paisa: number; openings_paisa: number; closing_balance_paisa: number }[];
          by_customer: { customer_id: string; customer_name: string; billed_paisa: number; received_paisa: number; net_paisa: number }[];
          totals: { billed_paisa: number; received_paisa: number; adjustments_paisa: number; openings_paisa: number; opening_balance_paisa: number; closing_balance_paisa: number };
        }>(`/api/retail/reports/customer-receipts?from=${range.from}&to=${range.to}`);
        if (live) {
          setReport(res);
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, [range]);

  return (
    <Card title="Date Wise Customer Receipt/Payment Report (A-09)">
      <p className="mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Every credit-ledger entry in the range — billed on credit, received from customers,
        adjustments and openings — with a running outstanding balance. The balance starts at
        what customers owed before the range, so the last row is what they owe at the end of it.
      </p>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="text-sm text-muted">
          From
          <input type="date" className={inputCls} value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} />
        </label>
        <label className="text-sm text-muted">
          To
          <input type="date" className={inputCls} value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} />
        </label>
        <ExportButtons base="/api/retail/exports/customer-receipts" query={`from=${range.from}&to=${range.to}`} />
      </div>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading customer receipts…</p>}
      {report && (
        <>
          <p className="mb-3 text-sm font-semibold text-ink">
            {report.business_name ?? "Date Wise Customer Receipt/Payment Report"} — {range.from} to {range.to}
          </p>
          <p className="mb-3 text-sm text-muted">
            Opening outstanding before the range: <span className="font-semibold text-ink">{formatPaisa(report.totals.opening_balance_paisa)}</span>
            {" "}· Billed {formatPaisa(report.totals.billed_paisa)} · Received {formatPaisa(report.totals.received_paisa)}
            {" "}· Closing outstanding: <span className="font-semibold text-ink">{formatPaisa(report.totals.closing_balance_paisa)}</span>
          </p>
          {report.rows.length === 0 ? (
            <EmptyNote>No credit-ledger entries in this range.</EmptyNote>
          ) : (
            <>
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Day</th>
                      <th className={thCls}>Billed</th>
                      <th className={thCls}>Received</th>
                      <th className={thCls}>Adjustments</th>
                      <th className={thCls}>Openings</th>
                      <th className={thCls}>Closing Balance</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.by_day.map((d) => (
                      <tr key={d.date} className={`border-t border-line ${trCls}`}>
                        <td className={tdCls}>{d.date}</td>
                        <td className={tdNumCls}>{formatPaisa(d.billed_paisa)}</td>
                        <td className={tdNumCls}>{formatPaisa(d.received_paisa)}</td>
                        <td className={tdNumCls}>{formatPaisa(d.adjustments_paisa)}</td>
                        <td className={tdNumCls}>{formatPaisa(d.openings_paisa)}</td>
                        <td className={`${tdNumCls} font-semibold text-ink`}>{formatPaisa(d.closing_balance_paisa)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-line font-bold text-ink">
                      <td className={tdCls}>Total</td>
                      <td className={tdNumCls}>{formatPaisa(report.totals.billed_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(report.totals.received_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(report.totals.adjustments_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(report.totals.openings_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(report.totals.closing_balance_paisa)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
              <p className="mb-2 mt-5 text-sm font-semibold text-ink">Entries in this range</p>
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Day</th>
                      <th className={thCls}>Customer</th>
                      <th className={thCls}>Type</th>
                      <th className={thNumCls}>Amount</th>
                      <th className={thNumCls}>Balance</th>
                      <th className={thCls}>Note</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.rows.map((r, i) => (
                      <tr key={`${r.created_at}::${i}`} className={`border-t border-line ${trCls}`}>
                        <td className={tdCls}>{r.date}</td>
                        <td className={`${tdCls} font-medium text-ink`}>{r.customer_name}</td>
                        <td className={tdCls}>{r.kind === "credit_sale" ? "Billed (credit sale)" : r.kind === "payment" ? "Received" : r.kind}</td>
                        <td className={tdNumCls}>{formatPaisa(r.amount_paisa)}</td>
                        <td className={tdNumCls}>{formatPaisa(r.balance_paisa)}</td>
                        <td className={tdCls}>{r.note ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}
    </Card>
  );
}

interface SupplierPaymentRow {
  date: string;
  supplier_id: string;
  supplier_name: string;
  amount_paisa: number;
  note: string | null;
  created_at: string;
  created_by_name: string | null;
}

function SupplierPaymentsSection() {
  const [range, setRange] = useState(karachiMonthRangeDefaults);
  const [report, setReport] = useState<{
    business_name: string | null;
    rows: SupplierPaymentRow[];
    by_day: { date: string; paid_paisa: number; payments: number }[];
    by_supplier: { supplier_id: string; supplier_name: string; paid_paisa: number; payments: number }[];
    grand_paid_paisa: number;
    grand_payments: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{
          business_name: string | null;
          rows: SupplierPaymentRow[];
          by_day: { date: string; paid_paisa: number; payments: number }[];
          by_supplier: { supplier_id: string; supplier_name: string; paid_paisa: number; payments: number }[];
          grand_paid_paisa: number;
          grand_payments: number;
        }>(`/api/retail/reports/supplier-payments?from=${range.from}&to=${range.to}`);
        if (live) {
          setReport(res);
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, [range]);

  return (
    <Card title="Date Wise Supplier Payments Report (A-10)">
      <p className="mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Money paid to suppliers in the range, by day and by supplier. Purchases are not here —
        a received GRN is the purchase truth and lives on the purchases report, so this can
        never double-count a purchase as a payment.
      </p>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="text-sm text-muted">
          From
          <input type="date" className={inputCls} value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} />
        </label>
        <label className="text-sm text-muted">
          To
          <input type="date" className={inputCls} value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} />
        </label>
        <ExportButtons base="/api/retail/exports/supplier-payments" query={`from=${range.from}&to=${range.to}`} />
      </div>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading supplier payments…</p>}
      {report && (
        <>
          <p className="mb-3 text-sm font-semibold text-ink">
            {report.business_name ?? "Supplier Payments"} — {range.from} to {range.to}
          </p>
          {report.rows.length === 0 ? (
            <EmptyNote>No supplier payments in this range.</EmptyNote>
          ) : (
            <>
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Day</th>
                      <th className={thNumCls}>Paid</th>
                      <th className={thNumCls}>Payments</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.by_day.map((d) => (
                      <tr key={d.date} className={`border-t border-line ${trCls}`}>
                        <td className={tdCls}>{d.date}</td>
                        <td className={tdNumCls}>{formatPaisa(d.paid_paisa)}</td>
                        <td className={tdNumCls}>{d.payments}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-line font-bold text-ink">
                      <td className={tdCls}>Total</td>
                      <td className={tdNumCls}>{formatPaisa(report.grand_paid_paisa)}</td>
                      <td className={tdNumCls}>{report.grand_payments}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
              <p className="mb-2 mt-5 text-sm font-semibold text-ink">Per supplier</p>
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Supplier</th>
                      <th className={thNumCls}>Paid</th>
                      <th className={thNumCls}>Payments</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.by_supplier.map((s) => (
                      <tr key={s.supplier_id} className={`border-t border-line ${trCls}`}>
                        <td className={`${tdCls} font-medium text-ink`}>{s.supplier_name}</td>
                        <td className={tdNumCls}>{formatPaisa(s.paid_paisa)}</td>
                        <td className={tdNumCls}>{s.payments}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}
    </Card>
  );
}

interface CashPositionRow {
  date: string;
  float_paisa: number;
  cash_sales_paisa: number;
  split_cash_paisa: number;
  customer_receipts_paisa: number;
  cash_refunds_paisa: number;
  supplier_payments_paisa: number;
  expenses_paisa: number;
  safe_drops_paisa: number;
  bank_deposits_paisa: number;
  expected_closing_paisa: number;
  counted_cash_paisa: number | null;
  variance_paisa: number | null;
  card_paisa: number;
  bank_transfer_paisa: number;
  credit_paisa: number;
  cod_paisa: number;
  voids_count: number;
  voids_paisa: number;
  counters_count: number;
  counted_counters: number;
}

function CashPositionSection() {
  const [range, setRange] = useState(karachiMonthRangeDefaults);
  const [report, setReport] = useState<{
    business_name: string | null;
    days: CashPositionRow[];
    totals: {
      float_paisa: number; cash_sales_paisa: number; split_cash_paisa: number;
      customer_receipts_paisa: number; cash_refunds_paisa: number; supplier_payments_paisa: number;
      expenses_paisa: number; safe_drops_paisa: number; bank_deposits_paisa: number;
      expected_closing_paisa: number; counted_cash_paisa: number | null; variance_paisa: number | null;
      card_paisa: number; bank_transfer_paisa: number; credit_paisa: number; cod_paisa: number;
      voids_count: number; voids_paisa: number;
    };
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{
          business_name: string | null;
          days: CashPositionRow[];
          totals: {
            float_paisa: number; cash_sales_paisa: number; split_cash_paisa: number;
            customer_receipts_paisa: number; cash_refunds_paisa: number; supplier_payments_paisa: number;
            expenses_paisa: number; safe_drops_paisa: number; bank_deposits_paisa: number;
            expected_closing_paisa: number; counted_cash_paisa: number | null; variance_paisa: number | null;
            card_paisa: number; bank_transfer_paisa: number; credit_paisa: number; cod_paisa: number;
            voids_count: number; voids_paisa: number;
          };
        }>(`/api/retail/reports/cash-position?from=${range.from}&to=${range.to}`);
        if (live) {
          setReport(res);
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, [range]);

  return (
    <Card title="Daily Cash Position Report (A-23)">
      <p className="mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        The cash that should be in the drawer at the end of each day — float + cash sales +
        split cash legs + customer receipts, less cash refunds, supplier payments, expenses,
        safe drops and bank deposits — against the physically counted cash and the variance.
        Card, bank-transfer, credit and Cash on Delivery sales are money that is not in the
        drawer, so they are shown separately below. Receipts, supplier payments and expenses
        are counted as cash here because those ledgers record no payment method.
      </p>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="text-sm text-muted">
          From
          <input type="date" className={inputCls} value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} />
        </label>
        <label className="text-sm text-muted">
          To
          <input type="date" className={inputCls} value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} />
        </label>
        <ExportButtons base="/api/retail/exports/cash-position" query={`from=${range.from}&to=${range.to}`} />
      </div>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading cash position…</p>}
      {report && (
        <>
          <p className="mb-3 text-sm font-semibold text-ink">
            {report.business_name ?? "Daily Cash Position Report"} — {range.from} to {range.to}
          </p>
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Day</th>
                  <th className={thNumCls}>Float</th>
                  <th className={thNumCls}>Cash Sales</th>
                  <th className={thNumCls}>Split Cash</th>
                  <th className={thNumCls}>Receipts</th>
                  <th className={thNumCls}>Refunds</th>
                  <th className={thNumCls}>Suppl. Paid</th>
                  <th className={thNumCls}>Expenses</th>
                  <th className={thNumCls}>Safe Drops</th>
                  <th className={thNumCls}>Deposits</th>
                  <th className={thNumCls}>Expected</th>
                  <th className={thNumCls}>Counted</th>
                  <th className={thNumCls}>Variance</th>
                </tr>
              </thead>
              <tbody>
                {report.days.map((d) => (
                  <tr key={d.date} className={`border-t border-line ${trCls}`}>
                    <td className={tdCls}>{d.date}</td>
                    <td className={tdNumCls}>{formatPaisa(d.float_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(d.cash_sales_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(d.split_cash_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(d.customer_receipts_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(d.cash_refunds_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(d.supplier_payments_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(d.expenses_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(d.safe_drops_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(d.bank_deposits_paisa)}</td>
                    <td className={`${tdNumCls} font-semibold text-ink`}>{formatPaisa(d.expected_closing_paisa)}</td>
                    <td className={tdNumCls}>{d.counted_cash_paisa === null ? "Not counted" : formatPaisa(d.counted_cash_paisa)}</td>
                    <td className={tdNumCls}>{d.variance_paisa === null ? "—" : formatPaisa(d.variance_paisa)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-line font-bold text-ink">
                  <td className={tdCls}>Total</td>
                  <td className={tdNumCls}>{formatPaisa(report.totals.float_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(report.totals.cash_sales_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(report.totals.split_cash_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(report.totals.customer_receipts_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(report.totals.cash_refunds_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(report.totals.supplier_payments_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(report.totals.expenses_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(report.totals.safe_drops_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(report.totals.bank_deposits_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(report.totals.expected_closing_paisa)}</td>
                  <td className={tdNumCls}>{report.totals.counted_cash_paisa === null ? "—" : formatPaisa(report.totals.counted_cash_paisa)}</td>
                  <td className={tdNumCls}>{report.totals.variance_paisa === null ? "—" : formatPaisa(report.totals.variance_paisa)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          <p className="mb-2 mt-5 text-sm font-semibold text-ink">Money not in the drawer (info only)</p>
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Day</th>
                  <th className={thNumCls}>Card</th>
                  <th className={thNumCls}>Bank Transfer</th>
                  <th className={thNumCls}>Credit</th>
                  <th className={thNumCls}>Cash on Delivery</th>
                  <th className={thNumCls}>Voids</th>
                </tr>
              </thead>
              <tbody>
                {report.days.map((d) => (
                  <tr key={d.date} className={`border-t border-line ${trCls}`}>
                    <td className={tdCls}>{d.date}</td>
                    <td className={tdNumCls}>{formatPaisa(d.card_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(d.bank_transfer_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(d.credit_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(d.cod_paisa)}</td>
                    <td className={tdNumCls}>{d.voids_count > 0 ? `${d.voids_count} · ${formatPaisa(d.voids_paisa)}` : "—"}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-line font-bold text-ink">
                  <td className={tdCls}>Total</td>
                  <td className={tdNumCls}>{formatPaisa(report.totals.card_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(report.totals.bank_transfer_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(report.totals.credit_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(report.totals.cod_paisa)}</td>
                  <td className={tdNumCls}>{report.totals.voids_count > 0 ? `${report.totals.voids_count} · ${formatPaisa(report.totals.voids_paisa)}` : "—"}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          <p className="mt-3 text-sm text-muted">
            The totals row sums the flows; the float, expected closing, counted and variance totals
            are the last day&apos;s values — a sum across days would count the same drawer twice.
          </p>
        </>
      )}
    </Card>
  );
}

interface ProductProfitRow {
  product_id: string;
  name: string;
  sku: string;
  unit: string;
  qty_sold: number;
  gross_paisa: number;
  discount_paisa: number;
  returns_paisa: number;
  net_revenue_paisa: number;
  net_cogs_paisa: number;
  gross_profit_paisa: number;
  margin_percent: number | null;
}

function ProductProfitSection() {
  const [range, setRange] = useState(karachiMonthRangeDefaults);
  const [report, setReport] = useState<{
    business_name: string | null;
    lines: ProductProfitRow[];
    totals: {
      qty_sold: number; gross_paisa: number; discount_paisa: number; returns_paisa: number;
      net_revenue_paisa: number; net_cogs_paisa: number; gross_profit_paisa: number;
      margin_percent: number | null;
    };
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{
          business_name: string | null;
          lines: ProductProfitRow[];
          totals: {
            qty_sold: number; gross_paisa: number; discount_paisa: number; returns_paisa: number;
            net_revenue_paisa: number; net_cogs_paisa: number; gross_profit_paisa: number;
            margin_percent: number | null;
          };
        }>(`/api/retail/reports/product-profit?from=${range.from}&to=${range.to}`);
        if (live) {
          setReport(res);
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, [range]);

  return (
    <Card title="Product Profit / Margin (G)">
      <p className="mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Per-product profit: revenue net of the bill discount allocated to the product and of
        returns, against COGS at actual batch cost net of returned batches. Best earners first.
        The totals tie to the income statement (A-01) when sales tax and receipt adjustments are
        0 — both are bill-level, never product-level.
      </p>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="text-sm text-muted">
          From
          <input type="date" className={inputCls} value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} />
        </label>
        <label className="text-sm text-muted">
          To
          <input type="date" className={inputCls} value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} />
        </label>
        <ExportButtons base="/api/retail/exports/product-profit" query={`from=${range.from}&to=${range.to}`} />
      </div>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading product profit…</p>}
      {report && (
        <>
          <p className="mb-3 text-sm font-semibold text-ink">
            {report.business_name ?? "Product Profit / Margin"} — {range.from} to {range.to}
          </p>
          {report.lines.length === 0 ? (
            <EmptyNote>No completed sales in this range.</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>Product</th>
                    <th className={thCls}>SKU</th>
                    <th className={thNumCls}>Qty Sold</th>
                    <th className={thNumCls}>Gross</th>
                    <th className={thNumCls}>Discount</th>
                    <th className={thNumCls}>Returns</th>
                    <th className={thNumCls}>Net Revenue</th>
                    <th className={thNumCls}>COGS</th>
                    <th className={thNumCls}>Gross Profit</th>
                    <th className={thNumCls}>Margin %</th>
                  </tr>
                </thead>
                <tbody>
                  {report.lines.map((l) => (
                    <tr key={l.product_id} className={`border-t border-line ${trCls}`}>
                      <td className={`${tdCls} font-medium text-ink`}>{l.name}</td>
                      <td className={tdCls}>{l.sku}</td>
                      <td className={tdNumCls}>{l.qty_sold} {l.unit}</td>
                      <td className={tdNumCls}>{formatPaisa(l.gross_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(l.discount_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(l.returns_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(l.net_revenue_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(l.net_cogs_paisa)}</td>
                      <td className={`${tdNumCls} font-semibold text-ink`}>{formatPaisa(l.gross_profit_paisa)}</td>
                      <td className={tdNumCls}>{l.margin_percent === null ? "—" : `${l.margin_percent}%`}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-line font-bold text-ink">
                    <td className={tdCls}>Total</td>
                    <td className={tdCls} />
                    <td className={tdNumCls}>{report.totals.qty_sold}</td>
                    <td className={tdNumCls}>{formatPaisa(report.totals.gross_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(report.totals.discount_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(report.totals.returns_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(report.totals.net_revenue_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(report.totals.net_cogs_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(report.totals.gross_profit_paisa)}</td>
                    <td className={tdNumCls}>{report.totals.margin_percent === null ? "—" : `${report.totals.margin_percent}%`}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

interface CustomerSalesRow {
  customer_id: string | null;
  customer_name: string;
  is_walk_in: boolean;
  visits: number;
  total_spent_paisa: number;
  avg_bill_paisa: number;
  first_visit: string;
  last_visit: string;
}

function CustomerSalesSection() {
  const [range, setRange] = useState(karachiMonthRangeDefaults);
  const [report, setReport] = useState<{
    business_name: string | null;
    customers: CustomerSalesRow[];
    totals: {
      customers: number; visits: number; total_spent_paisa: number; avg_bill_paisa: number;
    };
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{
          business_name: string | null;
          customers: CustomerSalesRow[];
          totals: {
            customers: number; visits: number; total_spent_paisa: number; avg_bill_paisa: number;
          };
        }>(`/api/retail/reports/customer-sales?from=${range.from}&to=${range.to}`);
        if (live) {
          setReport(res);
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, [range]);

  return (
    <Card title="Customer Sales / Visit Analysis (H)">
      <p className="mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Top customers by spend: how many bills each customer made (one bill is one visit), how
        much they spent net of returns, the average bill, and the first and last visit in the
        range. Bills with no customer attached are one &ldquo;Walking Customer&rdquo; row, so the
        totals tie to the completed sales in the range.
      </p>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="text-sm text-muted">
          From
          <input type="date" className={inputCls} value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} />
        </label>
        <label className="text-sm text-muted">
          To
          <input type="date" className={inputCls} value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} />
        </label>
        <ExportButtons base="/api/retail/exports/customer-sales" query={`from=${range.from}&to=${range.to}`} />
      </div>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading customer sales…</p>}
      {report && (
        <>
          <p className="mb-3 text-sm font-semibold text-ink">
            {report.business_name ?? "Customer Sales / Visit Analysis"} — {range.from} to {range.to}
          </p>
          {report.customers.length === 0 ? (
            <EmptyNote>No completed sales in this range.</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>Customer</th>
                    <th className={thNumCls}>Visits (Bills)</th>
                    <th className={thNumCls}>Total Spent</th>
                    <th className={thNumCls}>Avg Bill</th>
                    <th className={thCls}>First Visit</th>
                    <th className={thCls}>Last Visit</th>
                  </tr>
                </thead>
                <tbody>
                  {report.customers.map((c) => (
                    <tr key={c.customer_id ?? "__walk_in__"} className={`border-t border-line ${trCls}`}>
                      <td className={`${tdCls} font-medium text-ink`}>
                        {c.customer_name}
                        {c.is_walk_in && <span className="ml-2 text-xs font-normal text-muted">no customer attached</span>}
                      </td>
                      <td className={tdNumCls}>{c.visits}</td>
                      <td className={`${tdNumCls} font-semibold text-ink`}>{formatPaisa(c.total_spent_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(c.avg_bill_paisa)}</td>
                      <td className={tdCls}>{c.first_visit}</td>
                      <td className={tdCls}>{c.last_visit}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-line font-bold text-ink">
                    <td className={tdCls}>Total ({report.totals.customers} customer{report.totals.customers === 1 ? "" : "s"})</td>
                    <td className={tdNumCls}>{report.totals.visits}</td>
                    <td className={tdNumCls}>{formatPaisa(report.totals.total_spent_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(report.totals.avg_bill_paisa)}</td>
                    <td className={tdCls} />
                    <td className={tdCls} />
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

interface SalespersonSalesRow {
  salesperson_id: string | null;
  salesperson_name: string;
  salesperson_code: string | null;
  is_none: boolean;
  bills: number;
  lines: number;
  qty: number;
  gross_paisa: number;
  discount_paisa: number;
  net_paisa: number;
}

// (188, Candela completion T5 — Candela C-11/C-12) Sales by
// Salesperson: the combined rule — a line belongs to its own
// salesperson (SP Code) when it has one, else to the bill's
// salesperson, else to "No salesperson".
function SalespersonSalesSection() {
  const [range, setRange] = useState(karachiMonthRangeDefaults);
  const [report, setReport] = useState<{
    business_name: string | null;
    salespersons: SalespersonSalesRow[];
    totals: {
      salespersons: number; bills: number; lines: number; qty: number;
      gross_paisa: number; discount_paisa: number; net_paisa: number;
    };
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{
          business_name: string | null;
          salespersons: SalespersonSalesRow[];
          totals: {
            salespersons: number; bills: number; lines: number; qty: number;
            gross_paisa: number; discount_paisa: number; net_paisa: number;
          };
        }>(`/api/retail/reports/salesperson-sales?from=${range.from}&to=${range.to}`);
        if (live) {
          setReport(res);
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, [range]);

  return (
    <Card title="Sales by Salesperson (C-11)">
      <p className="mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Who sold what: per salesperson, the bills they sold on, the lines and quantity, and
        gross, line discount and net. A line belongs to its own salesperson (the SP Code
        column) when it has one, otherwise to the bill&apos;s salesperson; lines with
        neither are one &ldquo;No salesperson&rdquo; row. Gross is the line total plus its
        line discount — bill-level discount and tax are not spread across salespersons. A
        bill split between two salespersons counts once in each row.
      </p>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="text-sm text-muted">
          From
          <input type="date" className={inputCls} value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} />
        </label>
        <label className="text-sm text-muted">
          To
          <input type="date" className={inputCls} value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} />
        </label>
        <ExportButtons base="/api/retail/exports/salesperson-sales" query={`from=${range.from}&to=${range.to}`} />
      </div>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading sales by salesperson…</p>}
      {report && (
        <>
          <p className="mb-3 text-sm font-semibold text-ink">
            {report.business_name ?? "Sales by Salesperson"} — {range.from} to {range.to}
          </p>
          {report.salespersons.length === 0 ? (
            <EmptyNote>No completed sales in this range.</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>SP Code</th>
                    <th className={thCls}>Salesperson</th>
                    <th className={thNumCls}>Bills</th>
                    <th className={thNumCls}>Lines</th>
                    <th className={thNumCls}>Qty Sold</th>
                    <th className={thNumCls}>Gross</th>
                    <th className={thNumCls}>Discount</th>
                    <th className={thNumCls}>Net</th>
                  </tr>
                </thead>
                <tbody>
                  {report.salespersons.map((s) => (
                    <tr key={s.salesperson_id ?? "__none__"} className={`border-t border-line ${trCls}`}>
                      <td className={`${tdCls} font-mono`}>{s.salesperson_code ?? "—"}</td>
                      <td className={`${tdCls} font-medium text-ink`}>
                        {s.salesperson_name}
                        {s.is_none && <span className="ml-2 text-xs font-normal text-muted">no salesperson on the bill</span>}
                      </td>
                      <td className={tdNumCls}>{s.bills}</td>
                      <td className={tdNumCls}>{s.lines}</td>
                      <td className={tdNumCls}>{s.qty}</td>
                      <td className={tdNumCls}>{formatPaisa(s.gross_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(s.discount_paisa)}</td>
                      <td className={`${tdNumCls} font-semibold text-ink`}>{formatPaisa(s.net_paisa)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-line font-bold text-ink">
                    <td className={tdCls} />
                    <td className={tdCls}>Total ({report.totals.bills} bill{report.totals.bills === 1 ? "" : "s"})</td>
                    <td className={tdNumCls}>{report.totals.bills}</td>
                    <td className={tdNumCls}>{report.totals.lines}</td>
                    <td className={tdNumCls}>{report.totals.qty}</td>
                    <td className={tdNumCls}>{formatPaisa(report.totals.gross_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(report.totals.discount_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(report.totals.net_paisa)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

interface AuditTrailRow {
  id: string;
  created_at: string;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  details: Record<string, unknown>;
  ip_address: string | null;
  actor_user_id: string | null;
  actor_name: string | null;
}

function AuditTrailSection() {
  const [range, setRange] = useState(karachiMonthRangeDefaults);
  const [actionFilter, setActionFilter] = useState("");
  const [actorFilter, setActorFilter] = useState("");
  const [report, setReport] = useState<{
    business_name: string | null;
    rows: AuditTrailRow[];
    total: number;
    actions: string[];
    actors: { id: string; name: string }[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const params = new URLSearchParams({ from: range.from, to: range.to });
        if (actionFilter) params.set("action", actionFilter);
        if (actorFilter) params.set("actor", actorFilter);
        const res = await apiGet<{
          business_name: string | null;
          rows: AuditTrailRow[];
          total: number;
          actions: string[];
          actors: { id: string; name: string }[];
        }>(`/api/retail/reports/audit-trail?${params.toString()}`);
        if (live) {
          setReport(res);
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, [range, actionFilter, actorFilter]);

  const exportQuery = (() => {
    const params = new URLSearchParams({ from: range.from, to: range.to });
    if (actionFilter) params.set("action", actionFilter);
    if (actorFilter) params.set("actor", actorFilter);
    return params.toString();
  })();

  return (
    <Card title="Audit Trail (B)">
      <p className="mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        The append-only record of sensitive actions for this shop — logins, discounts, voids,
        price changes, settings changes — newest first. Filter by action or by the person who
        did it. The list shows the latest 500 matching rows.
      </p>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="text-sm text-muted">
          From
          <input type="date" className={inputCls} value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} />
        </label>
        <label className="text-sm text-muted">
          To
          <input type="date" className={inputCls} value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} />
        </label>
        <label className="text-sm text-muted">
          Action
          <select className={inputCls} value={actionFilter} onChange={(e) => setActionFilter(e.target.value)}>
            <option value="">All actions</option>
            {(report?.actions ?? []).map((a) => (
              <option key={a} value={a}>{a}</option>
            ))}
          </select>
        </label>
        <label className="text-sm text-muted">
          Actor
          <select className={inputCls} value={actorFilter} onChange={(e) => setActorFilter(e.target.value)}>
            <option value="">Everyone</option>
            {(report?.actors ?? []).map((a) => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
          </select>
        </label>
        <ExportButtons base="/api/retail/exports/audit-trail" query={exportQuery} />
      </div>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading audit trail…</p>}
      {report && (
        <>
          <p className="mb-3 text-sm font-semibold text-ink">
            {report.business_name ?? "Audit Trail"} — {range.from} to {range.to}
          </p>
          <p className="mb-3 text-sm text-muted">
            Showing {report.rows.length} of {report.total} matching rows (latest first).
          </p>
          {report.rows.length === 0 ? (
            <EmptyNote>No audit entries in this range.</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>Date / Time</th>
                    <th className={thCls}>Actor</th>
                    <th className={thCls}>Action</th>
                    <th className={thCls}>Entity</th>
                    <th className={thCls}>Details</th>
                  </tr>
                </thead>
                <tbody>
                  {report.rows.map((r) => (
                    <tr key={r.id} className={`border-t border-line ${trCls}`}>
                      <td className={tdCls}>{new Date(r.created_at).toLocaleString("en-GB", { timeZone: "Asia/Karachi" })}</td>
                      <td className={`${tdCls} font-medium text-ink`}>{r.actor_name ?? "System"}</td>
                      <td className={tdCls}>{r.action}</td>
                      <td className={tdCls}>{r.entity_type ? `${r.entity_type}${r.entity_id ? ` · ${r.entity_id}` : ""}` : "—"}</td>
                      <td className={tdCls}>{formatAuditDetails(r.details)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

function ZReportsSection() {
  const [date, setDate] = useState(karachiToday);
  const [kind, setKind] = useState<"Z" | "X">("Z");

  return (
    <Card title="Receipt Printer Reports (Z / X)">
      <p className="mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        The receipt-printer reports: the Z slip is the end-of-day close for the drawer; the X slip
        is the same figures mid-day, for the day so far. The X slip changes nothing — it only
        reads — and says so on the slip itself, so a mid-day check can never be mistaken for the
        close.
      </p>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="text-sm text-muted">
          Date
          <input type="date" className={inputCls} value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <span className="inline-flex overflow-hidden rounded-lg border border-line" role="group" aria-label="Report kind">
          {(["Z", "X"] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setKind(k)}
              aria-pressed={kind === k}
              className={`px-3 py-2 text-sm font-bold ${kind === k ? "bg-[#1b2f4a] text-white" : "text-muted hover:text-ink"}`}
            >
              {k === "Z" ? "Z — End of Day" : "X — Mid-Day"}
            </button>
          ))}
        </span>
      </div>
      {/* The key remounts the slip on a date/kind change, so a slip
          loaded for one day or kind never lingers under another. */}
      <ZReportButton key={`${kind}-${date}`} date={date} branch="all" counter="" kind={kind} />
    </Card>
  );
}

// Stock health (the page's original block): stat cards, suggested
// reorder, dead stock, fast/slow movers and stock ageing, all from
// GET /api/retail/reports/stock-health. Extracted verbatim from the
// old stacked page so the hub can open it as its own report view.
function StockHealthSection() {
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{ report: Report }>("/api/retail/reports/stock-health");
        if (live) setReport(res.report);
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => { live = false; };
  }, []);

  const deadDays = report?.settings.retail_dead_stock_days ?? 90;
  const leadDays = report?.settings.retail_forecast_lead_days ?? 7;
  const ageingValue = report?.ageing.reduce((s, b) => s + b.value_paisa, 0) ?? 0;

  return (
    <div className="space-y-6">
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading stock health…</p>}

      {report && (
        <>
          <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
            <StatCard label="Dead Stock Products" value={String(report.dead_stock.length)} sub={`Stock on hand, no sale in ${deadDays} days`} icon={<span aria-hidden>▦</span>} alert={report.dead_stock.length > 0} />
            <StatCard label="Dead Stock Value" value={formatPaisa(report.dead_stock.reduce((s, d) => s + d.stock_value_paisa, 0))} sub="Valued at batch cost" icon={<span aria-hidden>Rs</span>} />
            <StatCard label="Ageing Stock Value" value={formatPaisa(ageingValue)} sub="All batches on hand, at cost" icon={<span aria-hidden>◷</span>} />
            <StatCard label="Reorder Suggestions" value={String(report.suggested_reorder.length)} sub={`Lead time ${leadDays} days (setting)`} icon={<span aria-hidden>↻</span>} />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-muted">Stock health export:</span>
            <ExportButtons base="/api/retail/exports/stock-health" />
          </div>

          <Card title="Suggested reorder (based on recent sales)">
            <p className="mb-4 max-w-3xl text-sm leading-relaxed text-muted">
              For each product: average daily sales over the last 30 days, how many days the
              current stock lasts at that rate, and the quantity needed to cover the lead
              time of {leadDays} days. Adjust the lead time in System Configuration.
            </p>
            {report.suggested_reorder.length === 0 ? (
              <EmptyNote>No reorder suggestions. Current stock covers the lead time for every product at its recent sales rate.</EmptyNote>
            ) : (
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Product</th>
                      <th className={thNumCls}>Stock on Hand</th>
                      <th className={thNumCls}>Avg Daily Sales (30d)</th>
                      <th className={thNumCls}>Days of Stock Left</th>
                      <th className={thNumCls}>Suggested Reorder Qty</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.suggested_reorder.map((s) => (
                      <tr key={s.product_id} className={`border-t border-line ${trCls}`}>
                        <td className={tdCls}><span className="font-medium text-ink">{s.name}</span> <span className="text-xs text-faint">{s.sku}</span></td>
                        <td className={tdNumCls}>{fmtQty(s.stock_qty, s.base_unit)}</td>
                        <td className={tdNumCls}>{s.avg_daily_sales} / day</td>
                        <td className={tdNumCls}>{s.days_of_stock_left === null ? "—" : `${s.days_of_stock_left} days`}</td>
                        <td className={`${tdNumCls} font-semibold text-ink`}>{fmtQty(s.suggested_reorder_qty, s.base_unit)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card title={`Dead stock — no sale in ${deadDays} days`}>
            {report.dead_stock.length === 0 ? (
              <EmptyNote>No dead stock. Every stocked product has sold within the dead-stock window.</EmptyNote>
            ) : (
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Product</th>
                      <th className={thNumCls}>Stock on Hand</th>
                      <th className={thNumCls}>Stock Value</th>
                      <th className={thCls}>Last Sale</th>
                      <th className={thNumCls}>Days Since Last Sale</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.dead_stock.map((d) => (
                      <tr key={d.product_id} className={`border-t border-line ${trCls}`}>
                        <td className={tdCls}><span className="font-medium text-ink">{d.name}</span> <span className="text-xs text-faint">{d.sku}</span></td>
                        <td className={tdNumCls}>{fmtQty(d.stock_qty, d.base_unit)}</td>
                        <td className={tdNumCls}>{formatPaisa(d.stock_value_paisa)}</td>
                        <td className={tdCls}>{d.last_sale_date ?? "Never sold"}</td>
                        <td className={tdNumCls}>{d.days_since_last_sale === null ? "—" : d.days_since_last_sale}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <div className="grid gap-6 xl:grid-cols-2">
            <Card title="Fast movers — last 30 days">
              {report.movers.fast.length === 0 ? (
                <EmptyNote>No sales in the last 30 days.</EmptyNote>
              ) : (
                <div className={tableWrapCls}>
                  <table className="w-full text-sm">
                    <thead className={theadCls}>
                      <tr><th className={thCls}>Product</th><th className={thNumCls}>Units Sold</th></tr>
                    </thead>
                    <tbody>
                      {report.movers.fast.slice(0, 10).map((f) => (
                        <tr key={f.product_id} className={`border-t border-line ${trCls}`}>
                          <td className={tdCls}>{f.name}</td>
                          <td className={tdNumCls}>{fmtQty(f.units_sold_30d, f.base_unit)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
            <Card title="Slow movers — last 30 days">
              {report.movers.slow.length === 0 ? (
                <EmptyNote>No sales in the last 30 days.</EmptyNote>
              ) : (
                <div className={tableWrapCls}>
                  <table className="w-full text-sm">
                    <thead className={theadCls}>
                      <tr><th className={thCls}>Product</th><th className={thNumCls}>Units Sold</th></tr>
                    </thead>
                    <tbody>
                      {report.movers.slow.slice(0, 10).map((f) => (
                        <tr key={f.product_id} className={`border-t border-line ${trCls}`}>
                          <td className={tdCls}>{f.name}</td>
                          <td className={tdNumCls}>{fmtQty(f.units_sold_30d, f.base_unit)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </div>

          <Card title="Stock ageing — by batch age">
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>Batch Age</th>
                    <th className={thNumCls}>Batches</th>
                    <th className={thNumCls}>Quantity on Hand</th>
                    <th className={thNumCls}>Value at Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {report.ageing.map((b) => (
                    <tr key={b.key} className={`border-t border-line ${trCls}`}>
                      <td className={`${tdCls} font-medium text-ink`}>{b.label}</td>
                      <td className={tdNumCls}>{b.batch_count}</td>
                      <td className={tdNumCls}>{Math.round(b.qty * 1000) / 1000}</td>
                      <td className={tdNumCls}>{formatPaisa(b.value_paisa)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-3 text-sm text-muted">Batch age is measured from the date each batch was received. Older stock is valued at its batch cost.</p>
          </Card>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Reports hub (Dec 1, 2026 — owner complaint: the old page stacked
// every report into one endless scroll). The hub shows grouped
// report cards (lib/retail-reports-hub.ts); opening a card renders
// ONLY that report's existing section, unchanged. Each report is
// deep-linkable as /retail/reports?report=<id>; the back button and
// the browser back both return to the hub. Role visibility mirrors
// the server gates (all /api/retail/reports/* are owner/supervisor;
// Customer ledgers reads /api/retail/credit, which also allows
// cashier) — the APIs keep enforcing the real gate.
// ---------------------------------------------------------------------------

const REPORT_SECTIONS: Record<string, () => ReactNode> = {
  "sales-by-day": () => <SalesReportSection />,
  "return-items": () => <ReturnItemsSection />,
  "sales-insights": () => <InsightsSection />,
  "top-selling": () => <TopSellingSection />,
  "salesperson-sales": () => <SalespersonSalesSection />,
  "discounted-items": () => <DiscountedItemsSection />,
  "missed-sales": () => <MissedSalesSection />,
  "cashier-exceptions": () => <ExceptionsSection />,
  purchases: () => <PurchasesSection />,
  "stock-health": () => <StockHealthSection />,
  "inventory-worth": () => <InventoryWorthSection />,
  "product-profit": () => <ProductProfitSection />,
  "customer-ledgers": () => <LedgersSection />,
  "customer-ageing": () => <CustomerAgeingSection />,
  "customer-sales": () => <CustomerSalesSection />,
  "customer-receipts": () => <CustomerReceiptsSection />,
  "supplier-payables": () => <SupplierPayablesSection />,
  "supplier-payments": () => <SupplierPaymentsSection />,
  "income-statement": () => <IncomeStatementSection />,
  "receivable-payable": () => <ReceivablePayableSection />,
  "cash-position": () => <CashPositionSection />,
  "bank-deposits": () => <BankDepositsSection />,
  "bank-summary": () => <BankSummarySection />,
  "card-banks": () => <CardBanksSection />,
  expenses: () => <ExpensesSection />,
  "manual-profits": () => <ManualProfitsSection />,
  "sales-tax": () => <TaxSection />,
  consolidated: () => <ConsolidatedReportSection />,
  "z-reports": () => <ZReportsSection />,
  "audit-trail": () => <AuditTrailSection />,
  exports: () => <ExportsCard />,
};

// Session key for the hub return position (owner Dec 7, 2026 —
// Back from a report must land on the same report, not the top).
const HUB_RETURN_KEY = "retail.reports.hub-return.v1";

export default function ReportsApp() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [query, setQuery] = useState("");
  const [role, setRole] = useState<string | null>(null);
  // Collapsible groups (owner Dec 1): every group starts open; the
  // reader can close the ones they don't need. A running search
  // auto-expands every matching group.
  const [closedGroups, setClosedGroups] = useState<ReadonlySet<string>>(new Set());
  // Return position (owner Dec 7, 2026): opening a report swaps the
  // hub's scroll container for the (shorter) report view, and the
  // browser clamps the hub container's scrollTop to 0 — so Back
  // landed at the top and the user had to scroll again. Save the
  // position + report id before opening, restore on return.
  const hubScrollRef = useRef<HTMLDivElement | null>(null);
  const [returnToId, setReturnToId] = useState<string | null>(null);

  useEffect(() => {
    void fetch("/api/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setRole((d?.role as string | undefined) ?? null))
      .catch(() => {});
  }, []);

  const active = findReport(searchParams.get("report"));
  const activeVisible = active ? reportVisibleToRole(active, role) : false;
  const groups = useMemo(() => searchReportGroups(query, role), [query, role]);
  const searching = query.trim().length > 0;
  // The monthly chart API is owner/supervisor like every report API;
  // an unknown role (still loading) keeps it visible.
  const canSeeMonthly = role === null || role === "owner" || role === "supervisor";

  // push (not replace) so the browser back button returns to the hub.
  const openReport = (id: string) => {
    try {
      sessionStorage.setItem(
        HUB_RETURN_KEY,
        JSON.stringify({
          reportId: id,
          top: hubScrollRef.current?.scrollTop ?? 0,
          winY: typeof window !== "undefined" ? window.scrollY : 0,
        }),
      );
    } catch {
      // Private mode / storage blocked — Back still works, it just
      // lands at the top as before.
    }
    router.push(`/retail/reports?report=${id}`, { scroll: false });
  };
  const backToHub = () => router.replace("/retail/reports", { scroll: false });

  // Restore the saved hub position when coming back from a report
  // (in-app Back button and the browser back button both land here
  // with `active` going from a report to nothing).
  useEffect(() => {
    if (active) return;
    let raw: string | null = null;
    try {
      raw = sessionStorage.getItem(HUB_RETURN_KEY);
    } catch {
      return;
    }
    if (!raw) return;
    try {
      sessionStorage.removeItem(HUB_RETURN_KEY);
    } catch {
      // Keep going — the entry is stale but harmless.
    }
    let saved: { reportId?: string; top?: number; winY?: number } = {};
    try {
      saved = JSON.parse(raw) as typeof saved;
    } catch {
      return;
    }
    const id = saved.reportId;
    if (!id) return;
    // Re-open the report's group if the reader had closed it.
    setClosedGroups((prev) => {
      const group = groups.find((g) => g.reports.some((r) => r.id === id));
      if (!group || !prev.has(group.title)) return prev;
      const next = new Set(prev);
      next.delete(group.title);
      return next;
    });
    // Briefly highlight the report card so the eye lands on it.
    setReturnToId(id);
    const clear = window.setTimeout(() => setReturnToId(null), 3000);
    // Restore after paint so the groups have rendered.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const el = hubScrollRef.current;
        if (el && typeof saved.top === "number") el.scrollTop = saved.top;
        if (typeof saved.winY === "number") window.scrollTo(0, saved.winY);
        // Fallback: if the saved position no longer shows the card
        // (layout shifted), bring the card itself into view.
        const card = document.getElementById(`report-card-${id}`);
        if (card) {
          const rect = card.getBoundingClientRect();
          if (rect.top < 0 || rect.bottom > window.innerHeight) {
            card.scrollIntoView({ block: "nearest" });
          }
        }
      });
    });
    return () => window.clearTimeout(clear);
    // Runs when `active` flips report -> hub; `groups` is read only
    // to find the card's group.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  if (active && activeVisible) {
    return (
      <div className="retail-neat retail-fit space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" onClick={backToHub} className={btnGhostCls}>
            ← All reports
          </button>
          <span className="text-sm text-muted">{active.title}</span>
          {/* Print (owner Dec 3, 2026: "hr reports ka print nikal
              skyn") — on EVERY report page, including the sections
              with no export buttons of their own. The shell below
              is what the printout carries. */}
          <button
            type="button"
            onClick={() => window.print()}
            className={`${btnGhostCls} ml-auto`}
          >
            Print
          </button>
        </div>
        <div className="retail-scroll">
          <ReportPrintShell title={active.title}>
            {REPORT_SECTIONS[active.id]?.()}
          </ReportPrintShell>
        </div>
      </div>
    );
  }

  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Reports"
        subtitle="Pick a report below — each one opens on its own screen. Every report can be printed or downloaded as CSV, PDF or Excel."
        back={{ href: "/retail/dashboard", label: "Dashboard" }}
        tone="light"
      />

      <div ref={hubScrollRef} className="retail-scroll space-y-4">
      <div className="max-w-md">
        <label className="text-sm text-muted">
          Search reports
          <input
            type="search"
            className={inputCls}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="e.g. ledger, A-01, dead stock, return, tax"
            aria-label="Search reports"
          />
        </label>
      </div>

      {groups.length === 0 ? (
        <EmptyNote>
          {searching
            ? `No report matches “${query.trim()}”. Try a shorter word — for example “sales”, “bank” or “ledger”.`
            : "No reports are available for this account."}
        </EmptyNote>
      ) : (
        groups.map((group) => {
          const open = isReportGroupOpen(group.title, closedGroups, searching);
          return (
          <div key={group.title} className="space-y-2.5">
            <h2>
              <button
                type="button"
                aria-expanded={open}
                onClick={() => setClosedGroups((prev) => toggleReportGroup(prev, group.title))}
                className="flex items-center gap-2 rounded-md px-1 py-0.5 text-left text-[13px] font-semibold uppercase tracking-[0.08em] text-faint transition hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60"
              >
                <span
                  aria-hidden
                  className={`inline-block text-[10px] leading-none transition-transform duration-200 ${open ? "rotate-90" : ""}`}
                >
                  ▶
                </span>
                {group.title}
                <span className="text-xs font-normal normal-case tracking-normal text-muted">
                  {group.reports.length} {group.reports.length === 1 ? "report" : "reports"}
                </span>
              </button>
            </h2>
            <p className="px-1 text-xs leading-relaxed text-muted">{group.description}</p>
            {open && (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {group.reports.map((report) => (
                <button
                  key={report.id}
                  id={`report-card-${report.id}`}
                  type="button"
                  onClick={() => openReport(report.id)}
                  className={`min-w-0 rounded-xl border border-line bg-panel p-3.5 text-left shadow-sm transition duration-200 hover:border-line2 hover:bg-raised/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 active:scale-[0.99] ${report.id === returnToId ? "border-emerald-500 ring-2 ring-emerald-500/70" : ""}`}
                >
                  <span className="flex items-start justify-between gap-2">
                    <span className="min-w-0 break-words text-[13px] font-semibold leading-snug text-ink">
                      {report.title}
                    </span>
                    <span aria-hidden className="shrink-0 text-sm text-muted">→</span>
                  </span>
                  <span className="mt-1 block break-words text-xs leading-relaxed text-muted">
                    {report.description}
                  </span>
                </button>
              ))}
            </div>
            )}
          </div>
          );
        })
      )}

      {/* Monthly chart lives at the END of the page now (owner Dec 7,
          2026 — the client did not like the graph sitting on top of
          the reports list). Same chart, same visibility rule, just
          below the list instead of above it. */}
      {!searching && canSeeMonthly && <MonthlyChartSection />}
      </div>
    </div>
  );
}
