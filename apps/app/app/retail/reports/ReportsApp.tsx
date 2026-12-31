"use client";

// Retail Reports (060, Wave 1 c6/c7) — /retail/reports.
// Dead stock, slow/fast movers, stock ageing, and the rule-based
// suggested reorder list. Every figure comes from
// GET /api/retail/reports/stock-health; the reorder suggestion is a
// plain sales-velocity rule and is labelled exactly that way.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { apiGet, apiPost } from "@/lib/client";
import {
  RETAIL_BRANCH_CHANGED_EVENT,
  readStoredRetailBranch,
  writeRetailBranchSelection,
} from "@/lib/retail-branch-selection";
import {
  findReport,
  defaultClosedGroups,
  isReportGroupOpen,
  reportVisibleToRole,
  searchReportGroups,
  toggleReportGroup,
} from "@/lib/retail-reports-hub";
import { formatPaisa } from "@/lib/money";
import { CashFlowBadge } from "@/lib/CashFlowBadge";
import { cashFlowOfAmount, isCashMethod } from "@/lib/cash-flow-label";
import {
  netUnitPriceAfterDefaultDiscount,
  type DefaultDiscountValue,
} from "@/lib/retail-schemes";
import {
  DeadStockDiscountButton,
  discountLabel,
} from "../components/DeadStockDiscount";
import { formatAuditDetails } from "@/lib/retail-reports-c7";
import {
  PRICE_HISTORY_FIELD_LABELS,
  type PriceHistoryRow,
  type PriceHistorySourceSlug,
} from "@/lib/retail-price-history-store";
import {
  filterLedgerCustomers,
  filterReportExpenses,
  matchesQuery,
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
  MenuBackButtons,
  StatCard,
  btnCls,
  btnGhostCls,
  inputCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  reportThCls,
  reportThNumCls,
  reportTheadCls,
  reportTotalsRowCls,
  trCls,
} from "../../components/ui";
import { ReportMoney, ReportHeaderBand } from "@/lib/retail-report-design-components";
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
  ReportSearchField,
  AuditReportSection,
  TopSellingSection,
  usePagedRows,
  karachiMonthRangeDefaults,
  karachiToday,
  monthRangeDefaults,
} from "../components/ReportSections";
import { ZReportButton } from "../day-close/CashTruthSections";
import { LedgerBalancePlain, LedgerRangeFilter, downloadCsv } from "../ledgers/shared";
import type { LedgerRange } from "@/lib/retail-ledgers";
import { buildCsv } from "@/lib/retail-csv";
import type { StockRow } from "@/lib/retail-stock-store";
import { useBranchLock } from "../components/useBranchLock";
import type { TransferReportRow } from "@/lib/retail-transfer-store";
import { transferCategoryLabel, transferLocationLabel } from "@/lib/retail-transfer";
import {
  FilterDateRange,
  FilterPicker,
  FilterSelect,
  PremiumFilterBar,
  karachiMonthRange,
  useRetailCustomers,
  useRetailSuppliers,
  useRetailDepartments,
  useRetailProductSearch,
  type PickerOption,
} from "../components/PremiumFilterBar";
import { CustomReportBuilder } from "../components/CustomReportBuilder";
import { CounterSessionReportSection } from "./CounterSessionReportSection";
import { DailyClosingReportSection } from "./DailyClosingReportSection";
import { DataMovementReportSection } from "./DataMovementReportSection";
import { NimbusReportFilter } from "../components/NimbusReportFilter";
import { SafeDownloadButton } from "../components/SafeDownload";

interface Fact {
  product_id: string;
  sku: string;
  name: string;
  base_unit: string;
  stock_qty: number;
  stock_value_paisa: number;
  last_sale_date: string | null;
  units_sold_30d: number;
  category: string | null;
  retail_price_paisa: number;
  default_discount?: DefaultDiscountValue | null;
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
  /** Total dead products in the filtered set (all pages). */
  dead_stock_total: number;
  /** Locked value of the filtered dead set (all pages). */
  dead_stock_value_paisa: number;
  /** Dead totals before the category filter (threshold + search
   *  still apply) — the stat cards use these. */
  dead_stock_total_all: number;
  dead_stock_value_all_paisa: number;
  /** Idle threshold the list was built with (days). */
  dead_stock_days: number;
  /** Per-category counts inside the dead set (chip bar). */
  category_counts: { category: string | null; count: number }[];
  movers: { fast: Fact[]; slow: Fact[] };
  ageing: { key: string; label: string; qty: number; value_paisa: number; batch_count: number }[];
  suggested_reorder: Suggestion[];
  window_days?: number;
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
  gross_sales_paisa?: number;
  returns_paisa?: number;
  net_sales_paisa?: number;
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

interface ItemSalesRow {
  key: string;
  product_id: string;
  product_name: string;
  sku: string;
  bills: number;
  qty: number;
  gross_paisa: number;
  discount_paisa: number;
  total_paisa: number;
}

interface SplitBreakdownEntry {
  method: string;
  label: string;
  amount_paisa: number;
}

/** (Owner Dec 30, 2026) One day of Product Profit (G) for the
 *  C-01 optional Profit / Margin / Loss columns. */
interface DailyProfitRow {
  date: string;
  net_revenue_paisa: number;
  gross_profit_paisa: number;
  loss_paisa: number;
  margin_percent: number | null;
}

function SalesReportSection() {
  const searchParams = useSearchParams();
  const [range, setRange] = useState(monthRangeDefaults);
  const [report, setReport] = useState<{ rows: SalesDayRow[]; totals: SalesDayRow; branches: { id: string; name: string }[]; branch_filter: string; split_breakdown: SplitBreakdownEntry[]; daily_profit: DailyProfitRow[]; daily_profit_totals: { gross_profit_paisa: number; loss_paisa: number; margin_percent: number | null } | null } | null>(null);
  // Optional Profit / Margin / Loss columns (owner Dec 30, 2026):
  // all OFF by default — the by-day report stays exactly as it
  // was until the user turns a column on; the download follows.
  const [profitCols, setProfitCols] = useState({ profit: false, margin: false, loss: false });
  const profitOn = profitCols.profit || profitCols.margin || profitCols.loss;
  const [itemReport, setItemReport] = useState<{ rows: ItemSalesRow[]; totals: { bills: number; qty: number; gross_paisa: number; discount_paisa: number; total_paisa: number } } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // (D2) Branch picker: "all" or one branch id. Shown only when
  // the tenant has more than one branch — a single-branch bakery
  // never sees a picker. (Dec 8, 2026 — Branch Switcher) The header
  // switcher owns the selection: this picker follows it and writes
  // through the same shared selection so the header badge stays in
  // sync.
  const [branch, setBranchState] = useState<string>(() => {
    if (typeof window === "undefined") return "all";
    const url = new URLSearchParams(window.location.search).get("branch");
    return url ?? readStoredRetailBranch() ?? "all";
  });
  const setBranch = useCallback((next: string) => {
    setBranchState(next);
    writeRetailBranchSelection(next);
  }, []);
  const branchLock = useBranchLock();
  useEffect(() => {
    if (branchLock.ready && !branchLock.canSwitch && branchLock.boundBranchId) {
      setBranchState(branchLock.boundBranchId);
    }
  }, [branchLock.ready, branchLock.canSwitch, branchLock.boundBranchId]);
  useEffect(() => {
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (typeof detail === "string" && detail !== "") setBranchState(detail);
    };
    window.addEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
    return () =>
      window.removeEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
  }, []);
  // (D5) Department filter: "all", one department id, or "general"
  // (lines carrying no department). Departments load best-effort —
  // a tenant without the module gets a 403 and no filter renders.
  // The hub carries its department scope here (?department=).
  const [department, setDepartment] = useState<string>(() => searchParams.get("department") ?? "all");
  const [departments, setDepartments] = useState<{ id: string; name: string }[]>([]);
  // Nimbus filter panel (owner Dec 7, 2026): one customer, one
  // item (type the code, or F1 for the list), one supplier, and
  // the Report Type (Day / Items / Branch / Counter). The Apply
  // checkboxes are Nimbus parity with real effect — off means the
  // pick is ignored. GENERATE REPORT re-runs the fetch below.
  const [customer, setCustomer] = useState<PickerOption | null>(null);
  const [item, setItem] = useState<PickerOption | null>(null);
  const [supplier, setSupplier] = useState<string>("all");
  const [reportType, setReportType] = useState<string>("day");
  const [applyDepartment, setApplyDepartment] = useState(true);
  const [applyItem, setApplyItem] = useState(true);
  const [generation, setGeneration] = useState(0);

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
        const query = new URLSearchParams({ from: range.from, to: range.to, groupBy: reportType });
        if (branch !== "all") query.set("branch", branch);
        if (applyDepartment && department !== "all") query.set("department", department);
        if (customer) query.set("customer_id", customer.id);
        if (applyItem && item) query.set("product_id", item.id);
        if (supplier !== "all") query.set("supplier_id", supplier);
        if (profitOn && reportType === "day") query.set("profit", "1");
        const res = await apiGet<{ rows: SalesDayRow[]; totals: SalesDayRow; branches: { id: string; name: string }[]; branch_filter: string; split_breakdown?: SplitBreakdownEntry[]; daily_profit?: DailyProfitRow[]; daily_profit_totals?: { gross_profit_paisa: number; loss_paisa: number; margin_percent: number | null }; itemRows?: ItemSalesRow[]; itemTotals?: { bills: number; qty: number; gross_paisa: number; discount_paisa: number; total_paisa: number } }>(
          `/api/retail/reports/sales?${query.toString()}`,
        );
        if (live) {
          if (reportType === "item") {
            setItemReport({
              rows: res.itemRows ?? [],
              totals: res.itemTotals ?? { bills: 0, qty: 0, gross_paisa: 0, discount_paisa: 0, total_paisa: 0 },
            });
            setReport(null);
          } else {
            setReport({ rows: res.rows, totals: res.totals, branches: res.branches ?? [], branch_filter: res.branch_filter ?? "all", split_breakdown: res.split_breakdown ?? [], daily_profit: res.daily_profit ?? [], daily_profit_totals: res.daily_profit_totals ?? null });
            setItemReport(null);
          }
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => { live = false; };
  }, [range, branch, department, customer, item, supplier, reportType, applyDepartment, applyItem, generation, profitOn]);

  const exportQuery = `from=${range.from}&to=${range.to}&groupBy=${reportType}${branch !== "all" ? `&branch=${branch}` : ""}${applyDepartment && department !== "all" ? `&department=${department}` : ""}${customer ? `&customer_id=${customer.id}` : ""}${applyItem && item ? `&product_id=${item.id}` : ""}${supplier !== "all" ? `&supplier_id=${supplier}` : ""}${reportType === "day" && profitOn ? `&profit_cols=${[profitCols.profit ? "profit" : "", profitCols.margin ? "margin" : "", profitCols.loss ? "loss" : ""].filter(Boolean).join(",")}` : ""}`;
  const profitByDay = new Map((report?.daily_profit ?? []).map((d) => [d.date, d]));
  const showProfitCols = reportType === "day" && profitOn;
  const itemPaging = usePagedRows(itemReport?.rows ?? []);
  const salesPaging = usePagedRows(report?.rows ?? []);
  return (
    <Card title="Store Sales Report (C-01)">
      <ReportHeaderBand
        title="Store Sales Report"
        code="C-01"
        shop="Alkareem Cash and Carry"
        meta={[`${range.from} to ${range.to}`, branch === "all" ? "All branches" : "Branch selected"]}
      />
      <NimbusReportFilter
        title="Filter sales"
        range={range}
        onRangeChange={setRange}
        customer={{ value: customer, onPick: setCustomer, onClear: () => setCustomer(null) }}
        item={{ value: item, onPick: setItem, onClear: () => setItem(null) }}
        supplier={{ value: supplier, onChange: setSupplier }}
        department={{ value: department, onChange: setDepartment }}
        reportType={{
          value: reportType,
          onChange: setReportType,
          options: [
            { value: "day", label: "By day" },
            { value: "item", label: "Items" },
            { value: "branch", label: "By store" },
            { value: "counter", label: "By counter" },
          ],
        }}
        branch={
          report && report.branches.length > 1 && branchLock.canSwitch
            ? {
                value: branch,
                onChange: setBranch,
                options: [{ value: "all", label: "All branches" }, ...report.branches.map((b) => ({ value: b.id, label: b.name }))],
              }
            : undefined
        }
        applyDepartment={{ checked: applyDepartment, onChange: setApplyDepartment }}
        applyItem={{ checked: applyItem, onChange: setApplyItem }}
        onGenerate={() => setGeneration((g) => g + 1)}
        hasActiveFilters={branch !== "all" || department !== "all" || customer !== null || item !== null || supplier !== "all" || reportType !== "day"}
        onClear={() => {
          setBranch("all");
          setDepartment("all");
          setCustomer(null);
          setItem(null);
          setSupplier("all");
          setReportType("day");
          setApplyDepartment(true);
          setApplyItem(true);
        }}
        resultText={
          itemReport
            ? `${itemReport.rows.length} ${itemReport.rows.length === 1 ? "item" : "items"}`
            : report
              ? `${report.rows.length} ${report.rows.length === 1 ? "day" : "days"}`
              : undefined
        }
        activeChips={[
          ...(branch !== "all"
            ? [{ key: "branch", label: `Branch: ${report?.branches.find((b) => b.id === branch)?.name ?? branch}`, onRemove: () => setBranch("all") }]
            : []),
          ...(applyDepartment && department !== "all"
            ? [{ key: "department", label: `Department: ${department === "general" ? "General (no department)" : departments.find((d) => d.id === department)?.name ?? department}`, onRemove: () => setDepartment("all") }]
            : []),
          ...(customer ? [{ key: "customer", label: `Customer: ${customer.label}`, onRemove: () => setCustomer(null) }] : []),
          ...(applyItem && item ? [{ key: "item", label: `Item: ${item.label}`, onRemove: () => setItem(null) }] : []),
          ...(supplier !== "all"
            ? [{ key: "supplier", label: "Supplier", onRemove: () => setSupplier("all") }]
            : []),
        ]}
        exportBase="/api/retail/exports/sales-report"
        exportQuery={exportQuery}
      />
      <p className="mt-2 text-xs text-muted">
        {reportType === "day"
          ? "Reconciles with day close, day for day."
          : reportType === "item"
            ? "Gross sales per item — returns are not netted per item here; see Product Profit (G) or the Return Items report."
            : "Exports follow the filters above."}
      </p>
      {reportType === "day" && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5" role="group" aria-label="Profit columns">
          <span className="mr-1 text-xs font-bold uppercase tracking-wider text-ink">Columns</span>
          {([
            ["profit", "Profit"],
            ["margin", "Margin %"],
            ["loss", "Loss"],
          ] as const).map(([key, label]) => {
            const on = profitCols[key];
            return (
              <button
                key={key}
                type="button"
                aria-pressed={on}
                onClick={() => setProfitCols((c) => ({ ...c, [key]: !c[key] }))}
                className={`rounded-full px-2.5 py-1 text-xs font-semibold transition ${
                  on
                    ? "bg-grad-primary text-white"
                    : "border border-line bg-inset/40 text-ink2 hover:border-emerald-500/50"
                }`}
              >
                {label}
              </button>
            );
          })}
          <span className="text-xs text-muted">
            Optional — off, the report stays as it was; on, the download carries the same columns.
          </span>
        </div>
      )}
      {showProfitCols && (
        <p className="mt-2 text-xs text-muted">
          Profit, Margin and Loss follow Product Profit (G): profit is the day&apos;s net sales minus the
          batch cost of the goods sold, and Loss is the total lost on items sold below cost that day.
        </p>
      )}
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && itemReport === null && !error && <p className="text-sm text-muted">Loading sales report…</p>}
      {itemReport && (
        itemReport.rows.length === 0 ? (
          <EmptyNote>No sales in this range.</EmptyNote>
        ) : (
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={reportTheadCls}>
                <tr>
                  <th className={reportThCls}>Item</th>
                  <th className={reportThCls}>Code</th>
                  <th className={reportThNumCls}>Bills</th>
                  <th className={reportThNumCls}>Qty</th>
                  <th className={reportThNumCls}>Gross Sales</th>
                  <th className={reportThNumCls}>Discount</th>
                  <th className={reportThNumCls}>Net Sales</th>
                </tr>
              </thead>
              <tbody>
                {itemPaging.paged.map((r) => (
                  <tr key={r.key} className={`border-t border-line ${trCls}`}>
                    <td className={`${tdCls} font-medium text-ink`}>{r.product_name}</td>
                    <td className={tdCls}>{r.sku}</td>
                    <td className={tdNumCls}>{r.bills}</td>
                    <td className={tdNumCls}>{r.qty}</td>
                    <td className={tdNumCls}><ReportMoney paisa={r.gross_paisa} mode="in" /></td>
                    <td className={tdNumCls}><ReportMoney paisa={r.discount_paisa} mode="out" /></td>
                    <td className={tdNumCls}><ReportMoney paisa={r.total_paisa} mode="in" /></td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className={reportTotalsRowCls}>
                  <td className={tdCls}>Total</td>
                  <td className={tdCls} />
                  <td className={tdNumCls}>{itemReport.totals.bills}</td>
                  <td className={tdNumCls}>{itemReport.totals.qty}</td>
                  <td className={tdNumCls}><ReportMoney paisa={itemReport.totals.gross_paisa} mode="in" /></td>
                  <td className={tdNumCls}><ReportMoney paisa={itemReport.totals.discount_paisa} mode="out" /></td>
                  <td className={tdNumCls}><ReportMoney paisa={itemReport.totals.total_paisa} mode="in" /></td>
                </tr>
              </tfoot>
            </table>
          {itemPaging.pager}
          </div>
        )
      )}
      {report && (
        report.rows.length === 0 ? (
          <EmptyNote>No sales in this range.</EmptyNote>
        ) : (
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={reportTheadCls}>
                <tr>
                  <th className={reportThCls}>Day</th>
                  <th className={reportThNumCls}>Bills</th>
                  <th className={reportThNumCls}>Gross Sales</th>
                  <th className={reportThNumCls}>Returns</th>
                  <th className={reportThNumCls}>Net Sales</th>
                  <th className={reportThNumCls}>Discount</th>
                  <th className={reportThNumCls}>Cash</th>
                  <th className={reportThNumCls}>Card</th>
                  <th className={reportThNumCls}>Credit</th>
                  <th className={reportThNumCls}>JazzCash</th>
                  <th className={reportThNumCls}>EasyPaisa</th>
                  <th className={reportThNumCls}>Bank Transfer</th>
                  <th className={reportThNumCls}>COD</th>
                  <th className={reportThNumCls}>Split</th>
                  {showProfitCols && profitCols.profit && <th className={reportThNumCls}>Profit</th>}
                  {showProfitCols && profitCols.margin && <th className={reportThNumCls}>Margin %</th>}
                  {showProfitCols && profitCols.loss && <th className={reportThNumCls}>Loss</th>}
                </tr>
              </thead>
              <tbody>
                {salesPaging.paged.map((r) => (
                  <tr key={r.key} className={`border-t border-line ${trCls}`}>
                    <td className={tdCls}>{r.key}</td>
                    <td className={tdNumCls}>{r.bills}</td>
                    <td className={tdNumCls}><ReportMoney paisa={r.gross_sales_paisa ?? r.total_paisa} mode="in" /></td>
                    <td className={tdNumCls}><ReportMoney paisa={r.returns_paisa ?? 0} mode="out" /></td>
                    <td className={tdNumCls}><ReportMoney paisa={r.net_sales_paisa ?? r.total_paisa} mode="in" /></td>
                    <td className={tdNumCls}><ReportMoney paisa={r.discount_paisa} mode="out" /></td>
                    <td className={tdNumCls}><ReportMoney paisa={r.cash_paisa} mode="in" /></td>
                    <td className={tdNumCls}><ReportMoney paisa={r.card_paisa} mode="in" /></td>
                    <td className={tdNumCls}><ReportMoney paisa={r.credit_paisa} mode="in" /></td>
                    <td className={tdNumCls}><ReportMoney paisa={r.jazzcash_paisa ?? 0} mode="in" /></td>
                    <td className={tdNumCls}><ReportMoney paisa={r.easypaisa_paisa ?? 0} mode="in" /></td>
                    <td className={tdNumCls}><ReportMoney paisa={r.bank_transfer_paisa ?? 0} mode="in" /></td>
                    <td className={tdNumCls}><ReportMoney paisa={r.cash_on_delivery_paisa ?? 0} mode="in" /></td>
                    <td className={tdNumCls}><ReportMoney paisa={r.split_paisa ?? 0} mode="in" /></td>
                    {showProfitCols && profitCols.profit && <td className={tdNumCls}><ReportMoney paisa={profitByDay.get(r.key)?.gross_profit_paisa ?? 0} /></td>}
                    {showProfitCols && profitCols.margin && <td className={tdNumCls}>{profitByDay.get(r.key)?.margin_percent == null ? "—" : `${profitByDay.get(r.key)!.margin_percent}%`}</td>}
                    {showProfitCols && profitCols.loss && <td className={tdNumCls}><ReportMoney paisa={profitByDay.get(r.key)?.loss_paisa ?? 0} mode="out" /></td>}
                  </tr>
                ))}
                <tr className={reportTotalsRowCls}>
                  <td className={tdCls}>Total</td>
                  <td className={tdNumCls}>{report.totals.bills}</td>
                  <td className={tdNumCls}><ReportMoney paisa={report.totals.gross_sales_paisa ?? report.totals.total_paisa} mode="in" /></td>
                  <td className={tdNumCls}><ReportMoney paisa={report.totals.returns_paisa ?? 0} mode="out" /></td>
                  <td className={tdNumCls}><ReportMoney paisa={report.totals.net_sales_paisa ?? report.totals.total_paisa} mode="in" /></td>
                  <td className={tdNumCls}><ReportMoney paisa={report.totals.discount_paisa} mode="out" /></td>
                  <td className={tdNumCls}><ReportMoney paisa={report.totals.cash_paisa} mode="in" /></td>
                  <td className={tdNumCls}><ReportMoney paisa={report.totals.card_paisa} mode="in" /></td>
                  <td className={tdNumCls}><ReportMoney paisa={report.totals.credit_paisa} mode="in" /></td>
                  <td className={tdNumCls}><ReportMoney paisa={report.totals.jazzcash_paisa ?? 0} mode="in" /></td>
                  <td className={tdNumCls}><ReportMoney paisa={report.totals.easypaisa_paisa ?? 0} mode="in" /></td>
                  <td className={tdNumCls}><ReportMoney paisa={report.totals.bank_transfer_paisa ?? 0} mode="in" /></td>
                  <td className={tdNumCls}><ReportMoney paisa={report.totals.cash_on_delivery_paisa ?? 0} mode="in" /></td>
                  <td className={tdNumCls}><ReportMoney paisa={report.totals.split_paisa ?? 0} mode="in" /></td>
                  {showProfitCols && profitCols.profit && <td className={tdNumCls}><ReportMoney paisa={report.daily_profit_totals?.gross_profit_paisa ?? 0} /></td>}
                  {showProfitCols && profitCols.margin && <td className={tdNumCls}>{report.daily_profit_totals?.margin_percent == null ? "—" : `${report.daily_profit_totals.margin_percent}%`}</td>}
                  {showProfitCols && profitCols.loss && <td className={tdNumCls}><ReportMoney paisa={report.daily_profit_totals?.loss_paisa ?? 0} mode="out" /></td>}
                </tr>
              </tbody>
            </table>
          {salesPaging.pager}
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
  // (Dec 8, 2026 — Branch Switcher) The header switcher owns the
  // selection: this picker follows it and writes through the same
  // shared selection so the header badge stays in sync.
  const [branch, setBranchState] = useState<string>(() => {
    if (typeof window === "undefined") return "all";
    const url = new URLSearchParams(window.location.search).get("branch");
    return url ?? readStoredRetailBranch() ?? "all";
  });
  const setBranch = useCallback((next: string) => {
    setBranchState(next);
    writeRetailBranchSelection(next);
  }, []);
  const branchLock = useBranchLock();
  useEffect(() => {
    if (branchLock.ready && !branchLock.canSwitch && branchLock.boundBranchId) {
      setBranchState(branchLock.boundBranchId);
    }
  }, [branchLock.ready, branchLock.canSwitch, branchLock.boundBranchId]);
  useEffect(() => {
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (typeof detail === "string" && detail !== "") setBranchState(detail);
    };
    window.addEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
    return () =>
      window.removeEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
  }, []);
  const [department, setDepartment] = useState<string>("all");
  // No-bakery sweep (Dec 7 2026): the "(Settings → Bakery /
  // Department Store)" hint points at a card a retail tenant never
  // sees — show it only for bakery / department-store tenants.
  const [businessType, setBusinessType] = useState<string | null>(null);

  useEffect(() => {
    apiGet<{ businessType?: string }>("/api/me")
      .then((d) => {
        if (d?.businessType) setBusinessType(d.businessType);
      })
      .catch(() => {});
  }, []);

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
      <PremiumFilterBar defaultCollapsed title="Filter" hasActiveFilters={false}>
        <FilterDateRange range={range} onChange={setRange} />
        {report && report.branches.length > 1 && branchLock.canSwitch && (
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
      </PremiumFilterBar>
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
            Schemes: {report.scopes.scheme}-wide · Loyalty: {report.scopes.loyalty}-wide
            {(businessType === "bakery" || businessType === "department_store") &&
              " (Settings → Bakery / Department Store)"}
            .
          </p>
          {report.per_branch.length > 0 && (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={reportTheadCls}>
                  <tr>
                    <th className={reportThCls}>Branch</th>
                    <th className={reportThNumCls}>Bills</th>
                    <th className={reportThNumCls}>Sales</th>
                    <th className={reportThNumCls}>Profit (est.)</th>
                    <th className={reportThNumCls}>Stock value</th>
                    <th className={reportThNumCls}>Credit outstanding</th>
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
              <p className="mb-2 text-xs font-bold uppercase tracking-wider text-ink">Per-department sales &amp; profit</p>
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
                <thead className={reportTheadCls}>
                  <tr>
                    <th className={reportThCls}>Branch</th>
                    <th className={reportThNumCls}>Expired stock value</th>
                    <th className={reportThNumCls}>Expiring within 30 days</th>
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
                    <thead className={reportTheadCls}>
                      <tr><th className={reportThCls}>Product</th><th className={reportThNumCls}>Revenue</th><th className={reportThNumCls}>Units</th></tr>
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
                    <thead className={reportTheadCls}>
                      <tr><th className={reportThCls}>Product</th><th className={reportThNumCls}>Units</th><th className={reportThNumCls}>Revenue</th></tr>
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
        <SafeDownloadButton url={`/api/retail/exports/tax?month=${month}`} className={btnGhostCls}>
          Export CSV — Sales Tax
        </SafeDownloadButton>
        <SafeDownloadButton url={`/api/retail/exports/tax?month=${month}&format=pdf`} className={btnGhostCls}>
          Export PDF — Sales Tax
        </SafeDownloadButton>
        <SafeDownloadButton url={`/api/retail/exports/tax?month=${month}&format=xlsx`} className={btnGhostCls}>
          Export Excel — Sales Tax
        </SafeDownloadButton>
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
                <thead className={reportTheadCls}>
                  <tr>
                    <th className={reportThCls}>Authority</th>
                    <th className={reportThNumCls}>GST Rate</th>
                    <th className={reportThNumCls}>Bills</th>
                    <th className={reportThNumCls}>Taxable Sales</th>
                    <th className={reportThNumCls}>Tax Collected</th>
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
// FBR / PRA invoice-wise sales tax reports (owner Dec 9, 2026
// "han bna do", Nimbus copy 5/5). One row per completed bill whose
// stored tax authority label matches. Figures are the tax stored
// on each bill — never recomputed, never invented (GST-off bills
// show Rs 0). NOT CONNECTED to either authority: nothing was sent
// to FBR/PRA and no FBR invoice number or QR exists yet.
// ---------------------------------------------------------------------------

interface TaxInvoiceUiRow {
  sale_id: string;
  invoice_no: string;
  invoice_at: string;
  buyer_name: string | null;
  buyer_tax_id: string | null;
  branch_name: string | null;
  cashier_name: string | null;
  payment_label: string;
  taxable_paisa: number;
  tax_rate_percent: number;
  tax_inclusive: boolean;
  tax_paisa: number;
  total_paisa: number;
}

function TaxInvoicesSection({ authority }: { authority: "FBR" | "PRA" }) {
  const title = authority === "FBR" ? "FBR Sales Tax Report" : "PRA Sales Tax Report";
  const [range, setRange] = useState(karachiMonthRangeDefaults);
  const [bills, setBills] = useState<string>("all");
  const [payment, setPayment] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [generation, setGeneration] = useState(0);
  const [branch, setBranchState] = useState<string>(() => {
    if (typeof window === "undefined") return "all";
    const url = new URLSearchParams(window.location.search).get("branch");
    return url ?? readStoredRetailBranch() ?? "all";
  });
  const setBranch = useCallback((next: string) => {
    setBranchState(next);
    writeRetailBranchSelection(next);
  }, []);
  const branchLock = useBranchLock();
  useEffect(() => {
    if (branchLock.ready && !branchLock.canSwitch && branchLock.boundBranchId) {
      setBranchState(branchLock.boundBranchId);
    }
  }, [branchLock.ready, branchLock.canSwitch, branchLock.boundBranchId]);
  useEffect(() => {
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (typeof detail === "string" && detail !== "") setBranchState(detail);
    };
    window.addEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
  }, []);

  const [report, setReport] = useState<{
    status_pill: string;
    gst_on_bills_enabled: boolean;
    tax_authority_setting: string;
    business_name: string | null;
    branches: { id: string; name: string }[];
    branch_filter: string;
    rows: TaxInvoiceUiRow[];
    totals: {
      bills: number; taxed_bills: number; untaxed_bills: number;
      taxable_paisa: number; tax_paisa: number; total_paisa: number;
    };
    total_rows: number;
    page: number;
    page_size: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const queryString = useCallback(
    (withPage: boolean) => {
      const query = new URLSearchParams({ from: range.from, to: range.to });
      if (branch !== "all") query.set("branch", branch);
      if (bills !== "all") query.set("bills", bills);
      if (payment !== "all") query.set("payment", payment);
      if (search.trim()) query.set("q", search.trim());
      if (withPage) {
        query.set("authority", authority);
        query.set("page", String(page));
        query.set("page_size", "50");
      }
      return query.toString();
    },
    [range, branch, bills, payment, search, page, authority],
  );

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<NonNullable<typeof report>>(
          `/api/retail/reports/tax-invoices?${queryString(true)}`,
        );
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
  }, [queryString, generation]);

  useEffect(() => {
    setPage(1);
  }, [range, branch, bills, payment, search]);

  const hasActiveFilters =
    bills !== "all" || payment !== "all" || search.trim() !== "" || branch !== "all";
  const totalPages = report ? Math.max(1, Math.ceil(report.total_rows / report.page_size)) : 1;

  return (
    <Card title={title}>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-3xl text-sm leading-relaxed text-muted">
          {authority === "FBR" ? (
            <>
              Invoice-wise sales tax record for FBR filing — taxable value (excluding
              tax), GST rate and amount, and total for every completed bill, from the
              tax stored on the bill. Bills sold with GST off show tax Rs 0; tax is
              never added here after the sale. Returns are not deducted in this
              report — see the Return Items and Deleted / Edited Bill Audit reports.
            </>
          ) : (
            <>
              Invoice-wise sales tax record for PRA (Punjab Revenue Authority) filing —
              taxable value (excluding tax), tax rate and amount, and total for every
              completed bill, from the tax stored on the bill. PRA covers sales tax on
              services in Punjab; this shop sells goods, so this report only carries
              bills whose tax authority was set to PRA in System Configuration. Bills
              sold with GST off show tax Rs 0. Returns are not deducted in this report.
            </>
          )}
        </p>
        <span className="inline-block shrink-0 rounded-full bg-amber-100 px-3 py-1 text-xs font-bold text-amber-800">
          {report?.status_pill ?? "Not connected — credentials needed"}
        </span>
      </div>
      <p role="status" className="mb-4 rounded-xl border border-line bg-inset/50 px-3.5 py-2.5 text-sm text-muted">
        This shop is not connected to {authority} yet — nothing in this report was sent
        to {authority}
        {authority === "FBR" ? ", and no FBR invoice number or QR is produced" : ""}.
        Use it for your own filing until the {authority} credentials are connected in
        System Configuration (Tax &amp; FBR).
        {report && !report.gst_on_bills_enabled
          ? " GST on bills is currently off (System Configuration → Weighing Scales, GST on Bills & Tax Authority), so new bills store no tax and show Rs 0 here. Turn GST on bills on and set the GST rate there to start storing tax on bills."
          : ""}
        {report && report.tax_authority_setting !== authority
          ? ` The tax authority in System Configuration is currently set to ${report.tax_authority_setting}, so new bills are labelled ${report.tax_authority_setting}, not ${authority}.`
          : ""}
      </p>
      <NimbusReportFilter
        title={`Filter ${authority} invoices`}
        range={range}
        onRangeChange={setRange}
        branch={
          report && report.branches.length > 1 && branchLock.canSwitch
            ? {
                value: branch,
                onChange: setBranch,
                options: [
                  { value: "all", label: "All branches" },
                  ...report.branches.map((b) => ({ value: b.id, label: b.name })),
                ],
              }
            : undefined
        }
        onGenerate={() => setGeneration((g) => g + 1)}
        hasActiveFilters={hasActiveFilters}
        onClear={() => {
          setBills("all");
          setPayment("all");
          setSearch("");
        }}
        resultText={
          report
            ? `${report.total_rows} ${report.total_rows === 1 ? "bill" : "bills"}`
            : undefined
        }
        activeChips={[
          ...(search.trim() ? [{ key: "q", label: `Search: ${search.trim()}`, onRemove: () => setSearch("") }] : []),
          ...(bills !== "all" ? [{ key: "bills", label: bills === "taxed" ? "Taxed bills only" : "Bills with no tax only", onRemove: () => setBills("all") }] : []),
        ]}
        exportBase={`/api/retail/exports/${authority === "FBR" ? "fbr-tax" : "pra-tax"}`}
        exportQuery={queryString(false)}
        extra={
          <>
            <label className="text-sm text-muted">
              Search Invoice / Buyer
              <input
                className={inputCls}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Invoice no. or buyer name"
              />
            </label>
            <label className="text-sm text-muted">
              Bills
              <select className={inputCls} value={bills} onChange={(e) => setBills(e.target.value)}>
                <option value="all">All bills</option>
                <option value="taxed">Taxed bills only</option>
                <option value="untaxed">Bills with no tax only</option>
              </select>
            </label>
            <label className="text-sm text-muted">
              Payment Type
              <select className={inputCls} value={payment} onChange={(e) => setPayment(e.target.value)}>
                <option value="all">All payment types</option>
                <option value="cash">Cash</option>
                <option value="card">Card</option>
                <option value="credit">Credit</option>
                <option value="split">Split</option>
                <option value="bank">Bank</option>
                <option value="wallet">Wallet</option>
              </select>
            </label>
          </>
        }
      />
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading {authority} report…</p>}
      {report && (
        <>
          <p className="mb-3 text-sm font-semibold text-ink">
            {report.business_name ?? title} — {range.from} to {range.to}
            {report.branches.length > 1
              ? ` — ${report.branch_filter === "all" ? "all branches" : (report.branches.find((b) => b.id === report.branch_filter)?.name ?? "")}`
              : ""}
          </p>
          <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-5">
            <StatCard label="Bills" value={String(report.totals.bills)} sub={`${report.totals.taxed_bills} taxed · ${report.totals.untaxed_bills} no tax`} icon={<span aria-hidden>#</span>} />
            <StatCard label="Taxable Value" value={formatPaisa(report.totals.taxable_paisa)} sub="Excluding tax" icon={<span aria-hidden>Rs</span>} />
            <StatCard label={authority === "FBR" ? "GST Amount" : "Tax Amount"} value={formatPaisa(report.totals.tax_paisa)} sub="Stored on bills" icon={<span aria-hidden>%</span>} />
            <StatCard label="Total (incl. tax)" value={formatPaisa(report.totals.total_paisa)} sub="Taxable + tax" icon={<span aria-hidden>Rs</span>} />
            <StatCard label="Status" value="Not connected" sub="Credentials needed" icon={<span aria-hidden>!</span>} />
          </div>
          {report.rows.length === 0 ? (
            <EmptyNote>
              No completed {authority} bills in this range with these filters.
              {report.tax_authority_setting !== authority
                ? ` New bills are currently labelled ${report.tax_authority_setting} in System Configuration.`
                : ""}
            </EmptyNote>
          ) : (
            <>
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={reportTheadCls}>
                    <tr>
                      <th className={reportThCls}>Invoice No. / Date</th>
                      <th className={reportThCls}>Buyer</th>
                      <th className={reportThCls}>Branch / Cashier</th>
                      <th className={reportThNumCls}>Taxable Value</th>
                      <th className={reportThNumCls}>GST Rate</th>
                      <th className={reportThNumCls}>GST Amount</th>
                      <th className={reportThNumCls}>Total</th>
                      <th className={reportThCls}>Payment</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.rows.map((r) => (
                      <tr key={r.sale_id} className={`border-t border-line ${trCls}`}>
                        <td className={`${tdCls} font-semibold text-ink`}>
                          {r.invoice_no}
                          <span className="block text-xs font-normal text-muted">
                            {billProfitDateTime(r.invoice_at)}
                          </span>
                        </td>
                        <td className={tdCls}>
                          {r.buyer_name ?? "Walking Customer"}
                          <span className="block text-xs text-muted">
                            NTN/CNIC: {r.buyer_tax_id ?? "Not captured"}
                          </span>
                        </td>
                        <td className={tdCls}>
                          {r.branch_name ?? "—"}
                          <span className="block text-xs text-muted">{r.cashier_name ?? "—"}</span>
                        </td>
                        <td className={tdNumCls}>{formatPaisa(r.taxable_paisa)}</td>
                        <td className={tdNumCls}>
                          {r.tax_paisa > 0
                            ? `${r.tax_rate_percent}%${r.tax_inclusive ? " incl." : ""}`
                            : "—"}
                        </td>
                        <td className={tdNumCls}>{formatPaisa(r.tax_paisa)}</td>
                        <td className={`${tdNumCls} font-semibold text-ink`}>
                          {formatPaisa(r.total_paisa)}
                        </td>
                        <td className={tdCls}>{r.payment_label}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className={reportTotalsRowCls}>
                      <td className={tdCls} colSpan={3}>
                        Total — {report.totals.bills} {report.totals.bills === 1 ? "bill" : "bills"}
                        {" "}({report.totals.taxed_bills} taxed, {report.totals.untaxed_bills} with no tax)
                      </td>
                      <td className={tdNumCls}>{formatPaisa(report.totals.taxable_paisa)}</td>
                      <td className={tdNumCls} />
                      <td className={tdNumCls}>{formatPaisa(report.totals.tax_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(report.totals.total_paisa)}</td>
                      <td className={tdCls} />
                    </tr>
                  </tfoot>
                </table>
              </div>
              {totalPages > 1 && (
                <div className="mt-3 flex items-center gap-3 text-sm">
                  <button
                    type="button"
                    className={btnGhostCls}
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                  >
                    ← Previous
                  </button>
                  <span className="text-muted">
                    Page {report.page} of {totalPages} — totals cover all {report.total_rows} bills
                  </span>
                  <button
                    type="button"
                    className={btnGhostCls}
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  >
                    Next →
                  </button>
                </div>
              )}
            </>
          )}
        </>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Other Income (Phase 5, Xona parity) — hand-entered profit the till
// did not capture. The list is append-only (no edit/delete); a record
// never touches the journal or the sales totals.
// ---------------------------------------------------------------------------


// ---------------------------------------------------------------------------
// Expenses with categories (Phase 5, Xona parity) — read-only retail
// view over the shared expenses table. Creating, editing and voiding
// stay on the accounting screens; voided rows stay listed but are
// excluded from the totals.
// ---------------------------------------------------------------------------

interface ReceivingRow {
  id: string;
  kind?: string;
  business_date: string;
  counter_no: number;
  amount_paisa: number;
  type_name?: string | null;
  party_name?: string | null;
  note: string | null;
  branch_name: string | null;
  created_by_name: string | null;
  /** How the receiving came — the API already returns it (cash /
   * bank_transfer / card). Only cash legs get a Cash+/Cash- badge. */
  payment_method?: string | null;
}

interface ExpenseRow {
  id: string;
  expense_date: string;
  category_name: string;
  account_name: string;
  branch_name: string;
  amount_paisa: number;
  paid_from: string;
  paid_to?: string | null;
  bank_name?: string | null;
  h_office_account_name?: string | null;
  note: string | null;
  status: string;
  created_by_name: string | null;
}


// ---------------------------------------------------------------------------
// ACC Account Report (owner Dec 10, 2026 ~01:38-01:39, exact
// name) — ACC Account in / Head Office out, date-wise with a
// running total: supplier payments, expenses, cash receiving,
// customer receipts. Owner/supervisor only (API 403 for cashier).
// ---------------------------------------------------------------------------

interface OwnerCapitalRow {
  date: string;
  direction: string;
  against_type: string;
  against_name: string | null;
  person: string | null;
  note: string | null;
  amount_paisa: number;
  running_total_paisa: number;
  branch_name: string | null;
  recorded_by: string | null;
}

function OwnerCapitalSection() {
  const [range, setRange] = useState(monthRangeDefaults);
  const [branch, setBranch] = useState("all");
  const [person, setPerson] = useState("");
  const [report, setReport] = useState<{
    rows: OwnerCapitalRow[];
    person_totals?: { person: string; capital_in_paisa: number; drawings_out_paisa: number; net_paisa: number }[];
    capital_in_paisa: number;
    drawings_out_paisa: number;
    net_paisa: number;
    all_branches: { id: string; name: string }[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{
          rows: OwnerCapitalRow[];
          person_totals?: { person: string; capital_in_paisa: number; drawings_out_paisa: number; net_paisa: number }[];
          capital_in_paisa: number;
          drawings_out_paisa: number;
          net_paisa: number;
          all_branches: { id: string; name: string }[];
        }>(
          `/api/retail/reports/owner-capital?from=${range.from}&to=${range.to}&branch=${branch}${person ? `&person=${encodeURIComponent(person)}` : ""}`,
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
  }, [range, branch, person]);

  const rowsPaging = usePagedRows(report?.rows ?? []);
  return (
    <Card title="ACC Account Report">
      <PremiumFilterBar defaultCollapsed title="Filter" hasActiveFilters={branch !== "all"}>
        <FilterDateRange range={range} onChange={setRange} />
        <label className="text-sm text-muted">
          Branch
          <select
            className={inputCls}
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
            aria-label="Branch"
          >
            <option value="all">All branches</option>
            {(report?.all_branches ?? []).map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </select>
        </label>
        <label className="text-sm text-muted">
          Person
          <select
            className={inputCls}
            value={person}
            onChange={(e) => setPerson(e.target.value)}
            aria-label="Person"
          >
            <option value="">All persons</option>
            {(report?.person_totals ?? []).map((t) => (
              <option key={t.person} value={t.person}>{t.person}</option>
            ))}
          </select>
        </label>
        <SafeDownloadButton
          className="text-sm font-semibold underline"
          url={`/api/retail/reports/owner-capital?from=${range.from}&to=${range.to}&branch=${branch}${person ? `&person=${encodeURIComponent(person)}` : ""}&format=csv`}
          requiredPermissions={["report:owner-capital"]}
        >
          Export CSV
        </SafeDownloadButton>
        <span className="text-xs text-muted">
          {report
            ? `Capital in ${formatPaisa(report.capital_in_paisa)} · Head Office ${formatPaisa(report.drawings_out_paisa)} · Net ${formatPaisa(report.net_paisa)}`
            : ""}
        </span>
      </PremiumFilterBar>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {(report?.person_totals ?? []).length > 0 && (
        <div className="mb-3 flex flex-wrap gap-2">
          {(report?.person_totals ?? []).map((t) => (
            <button
              key={t.person}
              type="button"
              onClick={() => setPerson(person === t.person ? "" : t.person)}
              className={`rounded-full border px-3 py-1 text-xs font-semibold ${person === t.person ? "border-emerald-500 bg-emerald-500/15 text-emerald-700" : "border-line text-ink2"}`}
            >
              {t.person} · In {formatPaisa(t.capital_in_paisa)} · Out {formatPaisa(t.drawings_out_paisa)} · Net {formatPaisa(t.net_paisa)}
            </button>
          ))}
        </div>
      )}

      {report === null && !error && (
        <p className="text-sm text-muted">Loading ACC Account Report…</p>
      )}
      {report && (report.rows.length === 0 ? (
        <EmptyNote>No ACC Account or Head Office entries in this range.</EmptyNote>
      ) : (
        <div className={tableWrapCls}>
          <table className="w-full text-sm">
            <thead className={reportTheadCls}>
              <tr>
                <th className={reportThCls}>Date</th>
                <th className={reportThCls}>Type</th>
                <th className={reportThCls}>Against</th>
                <th className={reportThCls}>Name</th>
                <th className={reportThCls}>Person</th>
                <th className={reportThCls}>Note</th>
                <th className={reportThCls}>Branch</th>
                <th className={reportThNumCls}>Capital In</th>
                <th className={reportThNumCls}>Head Office</th>
                <th className={reportThNumCls}>Running Total</th>
              </tr>
            </thead>
            <tbody>
              {rowsPaging.paged.map((r, i) => (
                <tr key={`${r.date}-${i}`} className={`border-t border-line ${trCls}`}>
                  <td className={tdCls}>{r.date}</td>
                  <td className={tdCls}>
                    <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-bold ${r.direction === "capital_in" ? "bg-emerald-500/12 text-emerald-600" : "bg-rose-500/12 text-rose-600"}`}>
                      {r.direction === "capital_in" ? "ACC Account" : "Head Office"}
                    </span>
                  </td>
                  <td className={tdCls}>{r.against_type}</td>
                  <td className={tdCls}>{r.against_name ?? "—"}</td>
                  <td className={`${tdCls} font-semibold`}>{r.person ?? "—"}</td>
                  <td className={tdCls}>{r.note ?? "—"}</td>
                  <td className={tdCls}>{r.branch_name ?? "—"}</td>
                  <td className={tdNumCls}>
                    {r.direction === "capital_in" ? formatPaisa(r.amount_paisa) : "—"}
                  </td>
                  <td className={r.direction === "drawings_out" ? `${tdNumCls} text-red-500` : tdNumCls}>
                    {r.direction === "drawings_out" ? `− ${formatPaisa(r.amount_paisa)}` : "—"}
                  </td>
                  <td className={r.running_total_paisa < 0 ? `${tdNumCls} font-semibold text-red-500` : `${tdNumCls} font-semibold`}>
                    {formatPaisa(r.running_total_paisa)}
                  </td>
                </tr>
              ))}
              <tr className={`border-t border-line ${trCls} font-semibold`}>
                <td className={tdCls} colSpan={7}>Total</td>
                <td className={tdNumCls}>{formatPaisa(report.capital_in_paisa)}</td>
                <td className={`${tdNumCls} text-red-500`}>− {formatPaisa(report.drawings_out_paisa)}</td>
                <td className={report.net_paisa < 0 ? `${tdNumCls} text-red-500` : tdNumCls}>
                  {formatPaisa(report.net_paisa)}
                </td>
              </tr>
            </tbody>
          </table>
        {rowsPaging.pager}
        </div>
      ))}
    </Card>
  );
}

interface HOfficeReportRow {
  account_id: string;
  account_name: string;
  opening_balance_paisa: number;
  received_paisa: number;
  paid_out_paisa: number;
  balance_paisa: number;
  entries?: {
    id: string;
    date: string;
    type: string;
    source: string;
    method: string;
    bank_name: string | null;
    amount_paisa: number;
    balance_paisa: number;
    note: string | null;
  }[];
}

function HOfficeSection() {
  const [range, setRange] = useState(monthRangeDefaults);
  const [branch, setBranch] = useState("all");
  const [account, setAccount] = useState("");
  const [report, setReport] = useState<{
    rows: HOfficeReportRow[];
    totals: { received_paisa: number; paid_out_paisa: number; balance_paisa: number };
    all_branches: { id: string; name: string }[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{
          rows: HOfficeReportRow[];
          totals: { received_paisa: number; paid_out_paisa: number; balance_paisa: number };
          all_branches: { id: string; name: string }[];
        }>(
          `/api/retail/reports/h-office?from=${range.from}&to=${range.to}&branch=${branch}${account ? `&account=${account}` : ""}`,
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
  }, [range, branch, account]);

  const drill = report?.rows.find((r) => r.account_id === account);
  const rowsPaging = usePagedRows(report?.rows ?? []);
  const drillPaging = usePagedRows(drill?.entries ?? []);
  return (
    <Card title="Head Office Report">
      <ReportHeaderBand title="Head Office Report" shop="Alkareem Cash and Carry" meta={[`${range.from} to ${range.to}`]} />
      <PremiumFilterBar defaultCollapsed title="Filter" hasActiveFilters={branch !== "all" || account !== ""}>
        <FilterDateRange range={range} onChange={setRange} />
        <label className="text-sm text-muted">
          Branch
          <select className={inputCls} value={branch} onChange={(e) => setBranch(e.target.value)} aria-label="Branch">
            <option value="all">All branches</option>
            {(report?.all_branches ?? []).map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </select>
        </label>
        <label className="text-sm text-muted">
          Account
          <select className={inputCls} value={account} onChange={(e) => setAccount(e.target.value)} aria-label="Head Office account">
            <option value="">All accounts</option>
            {(report?.rows ?? []).map((r) => (
              <option key={r.account_id} value={r.account_id}>{r.account_name}</option>
            ))}
          </select>
        </label>
        <SafeDownloadButton
          className="text-sm font-semibold underline"
          url={`/api/retail/reports/h-office?from=${range.from}&to=${range.to}&branch=${branch}${account ? `&account=${account}` : ""}&format=csv`}
          requiredPermissions={["report:h-office"]}
        >
          Export CSV
        </SafeDownloadButton>
        <span className="text-xs text-muted">
          {report
            ? `Received ${formatPaisa(report.totals.received_paisa)} · Paid Out ${formatPaisa(report.totals.paid_out_paisa)} · Balance ${formatPaisa(report.totals.balance_paisa)}`
            : ""}
        </span>
      </PremiumFilterBar>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading Head Office Report…</p>}
      {report && (report.rows.length === 0 ? (
        <EmptyNote>No Head Office account yet. Make one in the Head Office tab.</EmptyNote>
      ) : (
        <div className={tableWrapCls}>
          <table className="w-full text-sm">
            <thead className={reportTheadCls}>
              <tr>
                <th className={reportThCls}>Account</th>
                <th className={reportThNumCls}>Opening Balance</th>
                <th className={reportThNumCls}>Received</th>
                <th className={reportThNumCls}>Paid Out</th>
                <th className={reportThNumCls}>Balance</th>
              </tr>
            </thead>
            <tbody>
              {rowsPaging.paged.map((r) => (
                <tr key={r.account_id} className={`border-t border-line ${trCls}`}>
                  <td className={`${tdCls} font-semibold`}>
                    <button type="button" className="underline" onClick={() => setAccount(account === r.account_id ? "" : r.account_id)}>
                      {r.account_name}
                    </button>
                  </td>
                  <td className={tdNumCls}>{formatPaisa(r.opening_balance_paisa)}</td>
                  <td className={`${tdNumCls} font-semibold text-emerald-600`}>{formatPaisa(r.received_paisa)}</td>
                  <td className={`${tdNumCls} font-semibold text-red-500`}>{formatPaisa(r.paid_out_paisa)}</td>
                  <td className={tdNumCls}><ReportMoney paisa={r.balance_paisa} mode="auto" /></td>
                </tr>
              ))}
              <tr className={`border-t border-line ${trCls}`}>
                <td className={`${tdCls} font-bold`}>Total</td>
                <td className={tdNumCls}>—</td>
                <td className={`${tdNumCls} font-bold text-emerald-600`}>{formatPaisa(report.totals.received_paisa)}</td>
                <td className={`${tdNumCls} font-bold text-red-500`}>{formatPaisa(report.totals.paid_out_paisa)}</td>
                <td className={tdNumCls}><ReportMoney paisa={report.totals.balance_paisa} mode="auto" /></td>
              </tr>
            </tbody>
          </table>
        {rowsPaging.pager}
        </div>
      ))}
      {drill?.entries && (
        <div className={`${tableWrapCls} mt-4`}>
          <table className="w-full text-sm">
            <thead className={reportTheadCls}>
              <tr>
                <th className={reportThCls}>Date</th>
                <th className={reportThCls}>Type</th>
                <th className={reportThCls}>Source</th>
                <th className={reportThCls}>Method</th>
                <th className={reportThNumCls}>Amount</th>
                <th className={reportThNumCls}>Balance</th>
                <th className={reportThCls}>Note</th>
              </tr>
            </thead>
            <tbody>
              {drillPaging.paged.map((e) => (
                <tr key={e.id} className={`border-t border-line ${trCls}`}>
                  <td className={tdCls}>{e.date}</td>
                  <td className={tdCls}>{e.type === "received" ? "Received" : "Paid Out"}</td>
                  <td className={tdCls}>{e.source}</td>
                  <td className={tdCls}>{e.method === "bank_transfer" ? "Bank Transfer" : e.method === "card" ? "Card" : "Cash"}{e.bank_name ? ` — ${e.bank_name}` : ""}</td>
                  <td className={`${tdNumCls} font-semibold ${e.type === "received" ? "text-emerald-600" : "text-red-500"}`}>{formatPaisa(e.amount_paisa)}<CashFlowBadge direction={isCashMethod(e.method) ? (e.type === "received" ? "in" : "out") : null} /></td>
                  <td className={tdNumCls}><ReportMoney paisa={e.balance_paisa} mode="auto" /></td>
                  <td className={tdCls}>{e.note ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        {drillPaging.pager}
        </div>
      )}
    </Card>
  );
}

function ExpensesSection() {
  // (Dec 12, owner: Reports shortcut) the Expenses page links
  // here with its own range + manual=1, so the report opens on
  // the SAME figures as the page. A plain visit (hub card, no
  // params) keeps the current-month, all-rows defaults.
  const searchParams = useSearchParams();
  const [range, setRange] = useState(() => {
    const from = searchParams.get("from");
    const to = searchParams.get("to");
    const ok = (s: string | null): s is string =>
      !!s &&
      /^\d{4}-\d{2}-\d{2}$/.test(s) &&
      !Number.isNaN(new Date(`${s}T00:00:00Z`).getTime());
    if (ok(from) && ok(to) && from <= to) return { from, to };
    return monthRangeDefaults();
  });
  const [manualOnly] = useState(() => searchParams.get("manual") === "1");
  const [report, setReport] = useState<{
    expenses: ExpenseRow[];
    by_category: { category: string; total_paisa: number; count: number }[];
    total_paisa: number;
    receiving?: ReceivingRow[];
    receiving_total_paisa?: number;
    owner_cash_out_total_paisa?: number;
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
          receiving?: ReceivingRow[];
          receiving_total_paisa?: number;
          owner_cash_out_total_paisa?: number;
        }>(`/api/retail/reports/expenses?from=${range.from}&to=${range.to}${manualOnly ? "&manual=1" : ""}`);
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

  const rowsPaging = usePagedRows(visible);
  const receivingPaging = usePagedRows(report?.receiving ?? []);
  return (
    <Card title="Shop Accounting Transaction / Expense Report (A-06)">
      <PremiumFilterBar defaultCollapsed title="Filter" hasActiveFilters={false}>
        <FilterDateRange range={range} onChange={setRange} />
        <ExportButtons base="/api/retail/exports/expenses" query={`from=${range.from}&to=${range.to}${manualOnly ? "&manual=1" : ""}${query.trim() ? `&q=${encodeURIComponent(query.trim())}` : ""}`} />
        <span className="text-xs text-muted">
          {report ? `Total ${formatPaisa(report.total_paisa)} (active only; voided rows excluded)` : ""}
          {manualOnly ? " · Manual expenses only — same figures as the Expenses page for this range" : ""}
        </span>
      </PremiumFilterBar>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading Shop Accounting Transaction / Expense Report…</p>}
      {report && (
        <>
          {report.by_category.length > 0 && (
            <div className={`${tableWrapCls} mb-4`}>
              <table className="w-full text-sm">
                <thead className={reportTheadCls}>
                  <tr>
                    <th className={reportThCls}>Category</th>
                    <th className={reportThNumCls}>Entries</th>
                    <th className={reportThNumCls}>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {report.by_category.map((c) => (
                    <tr key={c.category} className={`border-t border-line ${trCls}`}>
                      <td className={`${tdCls} font-medium text-ink`}>{c.category}</td>
                      <td className={tdNumCls}>{c.count}</td>
                      <td className={tdNumCls}><ReportMoney paisa={c.total_paisa} mode="out" /></td>
                    </tr>
                  ))}
                  <tr className={`border-t border-line ${trCls} font-semibold`}>
                    <td className={tdCls}>Total</td>
                    <td className={tdNumCls}>{report.by_category.reduce((s, c) => s + c.count, 0)}</td>
                    <td className={tdNumCls}><ReportMoney paisa={report.total_paisa} mode="out" /></td>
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
                <thead className={reportTheadCls}>
                  <tr>
                    <th className={reportThCls}>Date</th>
                    <th className={reportThCls}>Category</th>
                    <th className={reportThCls}>Account</th>
                    <th className={reportThNumCls}>Amount</th>
                    <th className={reportThCls}>Paid From</th>
                    <th className={reportThCls}>Note</th>
                    <th className={reportThCls}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {rowsPaging.paged.map((e) => (
                    <tr key={e.id} className={`border-t border-line ${trCls}`}>
                      <td className={tdCls}>{e.expense_date}</td>
                      <td className={tdCls}>{e.category_name}</td>
                      <td className={tdCls}>{e.account_name}</td>
                      <td className={tdNumCls}><ReportMoney paisa={e.amount_paisa} mode="out" /><CashFlowBadge direction={e.paid_from === "cash" ? "out" : null} /></td>
                      <td className={tdCls}>{e.paid_from === "h_office" || e.paid_from === "owner_pocket" ? `Head Office${e.h_office_account_name ? ` — ${e.h_office_account_name}` : ""}` : e.paid_from === "bank" ? `Bank Transfer${e.bank_name ? ` — ${e.bank_name}` : ""}` : e.paid_from === "card" ? "Card" : "Cash"}</td>
                      <td className={tdCls}>{e.paid_to ? `To ${e.paid_to}${e.note ? ` — ${e.note}` : ""}` : (e.note ?? "—")}</td>
                      <td className={tdCls}>{e.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            {rowsPaging.pager}
            </div>
            </>
          )}
          <h3 className="mb-2 mt-6 text-sm font-bold text-ink">
            Till Receiving (cash in at counter)
          </h3>
          <p className="mb-3 text-xs text-muted">
            Money received at the counter without a bill or credit — the same
            entries that raise Shift Close expected cash. Total{" "}
            {formatPaisa(report.receiving_total_paisa ?? 0)} · Expenses{" "}
            {formatPaisa(report.total_paisa)} · Net{" "}
            <span className={(report.receiving_total_paisa ?? 0) - report.total_paisa < 0 ? "font-semibold text-red-500" : "font-semibold text-emerald-600"}>
              {formatPaisa((report.receiving_total_paisa ?? 0) - report.total_paisa)}
            </span>
          </p>
          {(report.receiving ?? []).length === 0 ? (
            <EmptyNote>No till receiving in this range.</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={reportTheadCls}>
                  <tr>
                    <th className={reportThCls}>Date</th>
                    <th className={reportThCls}>Type</th>
                    <th className={reportThCls}>Received for</th>
                    <th className={reportThCls}>Branch</th>
                    <th className={reportThCls}>Counter</th>
                    <th className={reportThCls}>Recorded by</th>
                    <th className={reportThNumCls}>Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {receivingPaging.paged.map((r) => (
                    <tr key={r.id} className={`border-t border-line ${trCls}`}>
                      <td className={tdCls}>{r.business_date}</td>
                      <td className={tdCls}>{r.kind === "owner_cash_out" ? "Head Office" : (r.type_name ?? "Other Income")}</td>
                      <td className={tdCls}>{r.party_name ? `${r.kind === "owner_cash_out" ? "Head Office —" : "From"} ${r.party_name}${r.note ? ` — ${r.note}` : ""}` : (r.note ?? "—")}</td>
                      <td className={tdCls}>{r.branch_name ?? "—"}</td>
                      <td className={tdCls}>{r.counter_no}</td>
                      <td className={tdCls}>{r.created_by_name ?? "—"}</td>
                      <td className={r.kind === "owner_cash_out" ? `${tdNumCls} text-red-500` : tdNumCls}>{r.kind === "owner_cash_out" ? `− ${formatPaisa(r.amount_paisa)}` : formatPaisa(r.amount_paisa)}<CashFlowBadge direction={isCashMethod(r.payment_method) ? (r.kind === "owner_cash_out" ? "out" : "in") : null} /></td>
                    </tr>
                  ))}
                  <tr className={`border-t border-line ${trCls} font-semibold`}>
                    <td className={tdCls} colSpan={6}>Total receiving − Head Office {formatPaisa(report.owner_cash_out_total_paisa ?? 0)}</td>
                    <td className={tdNumCls}>{formatPaisa((report.receiving_total_paisa ?? 0) - (report.owner_cash_out_total_paisa ?? 0))}</td>
                  </tr>
                </tbody>
              </table>
            {receivingPaging.pager}
            </div>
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

  const totalOutstanding = visible.reduce((s, c) => s + c.outstanding_paisa, 0);

  const rowsPaging = usePagedRows(visible);
  return (
    <Card title="Customer Ledger (A-03)">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <ExportButtons base="/api/retail/exports/ledgers" query={query.trim() ? `q=${encodeURIComponent(query.trim())}` : ""} />
        <span className="text-xs text-muted">
          {customers ? `${customers.length} customers · To receive from customers: ${formatPaisa(totalOutstanding)}` : ""}
        </span>
        <label className="text-sm text-muted">
          Search
          <input
            type="text"
            className={inputCls}
            value={query}
            placeholder="Search by customer name or phone"
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search customers"
          />
        </label>
        {customers && query.trim() !== "" && (
          <span className="text-xs text-muted">
            {visible.length} of {customers.length} customers shown
          </span>
        )}
      </div>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {customers === null && !error && <p className="text-sm text-muted">Loading customers…</p>}
      {customers && (
        customers.length === 0 ? (
          <EmptyNote>No customers yet.</EmptyNote>
        ) : visible.length === 0 ? (
          <EmptyNote>No customers match this search.</EmptyNote>
        ) : (
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={reportTheadCls}>
                <tr>
                  <th className={reportThCls}>Customer</th>
                  <th className={reportThCls}>Phone</th>
                  <th className={reportThNumCls}>Credit Limit</th>
                  <th className={reportThNumCls}>To Receive from Customer</th>
                  <th className={reportThNumCls}>Usage</th>
                  <th className={reportThNumCls}>Ageing 0–30</th>
                  <th className={reportThNumCls}>Ageing 31–60</th>
                  <th className={reportThNumCls}>Ageing 60+</th>
                </tr>
              </thead>
              <tbody>
                {rowsPaging.paged.map((c) => (
                  <tr key={c.id} className={`border-t border-line ${trCls}`}>
                    <td className={tdCls}><span className="font-medium text-ink">{c.name}</span>{c.over_limit ? <span className="ml-2 text-xs font-semibold text-red-600">Over limit</span> : null}</td>
                    <td className={tdCls}>{c.phone}</td>
                    <td className={tdNumCls}>{formatPaisa(c.credit_limit_paisa)}</td>
                    <td className={tdNumCls}><LedgerBalancePlain kind="customer" balancePaisa={c.outstanding_paisa} short /></td>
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
                  <td className={tdNumCls}><LedgerBalancePlain kind="customer" balancePaisa={totalOutstanding} short /></td>
                  <td className={tdNumCls} />
                  <td className={tdNumCls} />
                  <td className={tdNumCls} />
                  <td className={tdNumCls} />
                </tr>
              </tbody>
            </table>
          {rowsPaging.pager}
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
  const salesUrl = (format: string) =>
    `/api/retail/exports/sales${salesQuery}${salesQuery ? "&" : "?"}format=${format}&via=exports`;
  const kindUrl = (kind: string, format: string) => `/api/retail/exports/${kind}?format=${format}&via=exports`;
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
    { kind: "bill-profit", label: "Bill Wise Gross Profit" },
    { kind: "customer-sales", label: "Customer Sales / Visit Analysis (H)" },
    { kind: "salesperson-sales", label: "Sales by Salesperson (C-11)" },
    { kind: "discounted-items", label: "Discounted Items Detail (J23)" },
    { kind: "return-items", label: "Return Items Report" },
    { kind: "audit", label: "Audit Stock Report" },
    { kind: "audit-trail", label: "Audit Trail (B)" },
    { kind: "price-change-history", label: "Price Change History (B)" },
    { kind: "bill-audit", label: "Deleted / Edited Bill Audit (B)" },
    { kind: "fbr-tax", label: "FBR Sales Tax Report" },
    { kind: "pra-tax", label: "PRA Sales Tax Report" },
  ];
  return (
    <Card title="Export CSV / PDF / Excel">
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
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
        <SafeDownloadButton url={salesUrl("csv")} className={btnGhostCls}>Export CSV — Sales</SafeDownloadButton>
        <SafeDownloadButton url={salesUrl("pdf")} className={btnGhostCls}>Export PDF — Sales</SafeDownloadButton>
        <SafeDownloadButton url={salesUrl("xlsx")} className={btnGhostCls}>Export Excel — Sales</SafeDownloadButton>
      </div>
      <div className="mt-3 flex flex-wrap gap-3">
        {kinds.slice(1).map(({ kind, label }) => (
          <span key={kind} className="flex flex-wrap gap-2">
            <SafeDownloadButton url={kindUrl(kind, "csv")} className={btnGhostCls}>Export CSV — {label}</SafeDownloadButton>
            <SafeDownloadButton url={kindUrl(kind, "pdf")} className={btnGhostCls}>Export PDF — {label}</SafeDownloadButton>
            <SafeDownloadButton url={kindUrl(kind, "xlsx")} className={btnGhostCls}>Export Excel — {label}</SafeDownloadButton>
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
  const [query, setQuery] = useState("");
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

  const visibleRows = (report?.rows ?? []).filter((r) => matchesQuery([r.name, r.phone], query));
  const totalFor = (key: string) =>
    query.trim()
      ? visibleRows.reduce((sum, r) => sum + bucketAmount(r, key), 0)
      : report?.totals.buckets.find((b) => b.key === key)?.amountPaisa ?? 0;
  const visibleOutstanding = query.trim()
    ? visibleRows.reduce((sum, r) => sum + r.outstanding_paisa, 0)
    : report?.totals.outstanding_paisa ?? 0;

  const rowsPaging = usePagedRows(visibleRows);
  return (
    <Card title="Ageing Receivable Report (A-25)">
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        What each customer owes, aged by how long it has been owed — oldest unpaid credit first,
        FIFO, from the credit ledger. The bucket totals tie exactly to the total outstanding, which
        ties to the credit ledger. Customers with no open balance do not appear here.
      </p>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="text-sm text-muted">
          As of
          <input type="date" className={inputCls} value={asOf} onChange={(e) => setAsOf(e.target.value)} />
        </label>
        <ReportSearchField label="Search customer" value={query} onChange={setQuery} placeholder="Customer name or phone" />
        <ExportButtons base="/api/retail/exports/customer-ageing" query={`asOf=${asOf}${query.trim() ? `&q=${encodeURIComponent(query.trim())}` : ""}`} />
      </div>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading ageing report…</p>}
      {report && (
        <>
          <p className="mb-3 text-sm font-semibold text-ink">
            {report.business_name ?? "Ageing Receivable"} — as of {asOf}
          </p>
          {visibleRows.length === 0 ? (
            <EmptyNote>No customer owes anything as of this date.</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={reportTheadCls}>
                  <tr>
                    <th className={reportThCls}>Customer</th>
                    <th className={reportThCls}>Phone</th>
                    <th className={reportThNumCls}>Credit Limit</th>
                    <th className={reportThNumCls}>Outstanding</th>
                    <th className={reportThNumCls}>Current 0–30</th>
                    <th className={reportThNumCls}>31–60 Days</th>
                    <th className={reportThNumCls}>61–90 Days</th>
                    <th className={reportThNumCls}>Over 90 Days</th>
                    <th className={reportThCls}>Last Payment</th>
                    <th className={reportThCls}>Remind</th>
                  </tr>
                </thead>
                <tbody>
                  {rowsPaging.paged.map((r) => {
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
                  <tr className={reportTotalsRowCls}>
                    <td className={tdCls}>Total</td>
                    <td className={tdCls} />
                    <td className={tdNumCls} />
                    <td className={tdNumCls}>{formatPaisa(visibleOutstanding)}</td>
                    <td className={tdNumCls}>{formatPaisa(totalFor("current"))}</td>
                    <td className={tdNumCls}>{formatPaisa(totalFor("31_60"))}</td>
                    <td className={tdNumCls}>{formatPaisa(totalFor("61_90"))}</td>
                    <td className={tdNumCls}>{formatPaisa(totalFor("over_90"))}</td>
                    <td className={tdCls} />
                    <td className={tdCls} />
                  </tr>
                </tfoot>
              </table>
            {rowsPaging.pager}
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
  method?: "card" | "bank_transfer";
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
  const [query, setQuery] = useState("");
  const [report, setReport] = useState<{
    business_name: string | null;
    by_day: CardBankDay[];
    by_bank: CardBankTotal[];
    card_total_paisa?: number;
    bank_transfer_total_paisa?: number;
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
          card_total_paisa?: number;
          bank_transfer_total_paisa?: number;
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

  const bankHit = (b: CardBankTotal) =>
    matchesQuery([b.bank_name, b.method === "bank_transfer" ? "Bank Transfer" : "Card"], query);
  const visibleByDay = (report?.by_day ?? [])
    .map((d) => ({ ...d, banks: d.banks.filter(bankHit) }))
    .filter((d) => d.banks.length > 0);
  const visibleByBank = (report?.by_bank ?? []).filter(bankHit);
  const sumMethod = (method: string) =>
    visibleByBank.filter((b) => (b.method ?? "card") === method).reduce((sum, b) => sum + b.amount_paisa, 0);
  const cardTotal = query.trim() ? sumMethod("card") : report?.card_total_paisa ?? 0;
  const bankTransferTotal = query.trim() ? sumMethod("bank_transfer") : report?.bank_transfer_total_paisa ?? 0;
  const grandTotal = query.trim() ? visibleByBank.reduce((sum, b) => sum + b.amount_paisa, 0) : report?.grand_total_paisa ?? 0;
  const grandBills = query.trim() ? visibleByBank.reduce((sum, b) => sum + b.bills, 0) : report?.grand_bills ?? 0;

  return (
    <Card title="Day wise Credit Card Banks Report (A-22)">
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Card sales and bank-transfer sales shown separately — card money lands in the
        separate Card Bank, bank transfers in the bank account. Day-wise (A-22) and per
        bank (A-26). Split sales contribute only their card / bank-transfer legs. &ldquo;Unassigned (no bank
        recorded)&rdquo; is money from before banks were recorded, or from sales made while no
        banks were defined — it is never re-attributed.
      </p>
      <PremiumFilterBar defaultCollapsed title="Filter" hasActiveFilters={query.trim() !== ""}>
        <FilterDateRange range={range} onChange={setRange} />
        <ReportSearchField label="Search bank" value={query} onChange={setQuery} placeholder="Bank name or Card / Bank Transfer" />
        <ExportButtons base="/api/retail/exports/card-banks" query={`from=${range.from}&to=${range.to}${query.trim() ? `&q=${encodeURIComponent(query.trim())}` : ""}`} />
      </PremiumFilterBar>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading card-by-bank report…</p>}
      {report && (
        <>
          <p className="mb-3 text-sm font-semibold text-ink">
            {report.business_name ?? "Day wise Credit Card Banks Report"} — {range.from} to {range.to}
          </p>
          {visibleByDay.length === 0 ? (
            <EmptyNote>No card or bank-transfer sales in this range.</EmptyNote>
          ) : (
            <>
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={reportTheadCls}>
                    <tr>
                      <th className={reportThCls}>Day</th>
                      <th className={reportThCls}>Method</th>
                      <th className={reportThCls}>Bank</th>
                      <th className={reportThNumCls}>Amount</th>
                      <th className={reportThNumCls}>Bills</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleByDay.flatMap((d) =>
                      d.banks.map((b) => (
                        <tr key={`${d.date}::${b.bank_id}::${b.method ?? "card"}`} className={`border-t border-line ${trCls}`}>
                          <td className={tdCls}>{d.date}</td>
                          <td className={tdCls}>{b.method === "bank_transfer" ? "Bank Transfer" : "Card"}</td>
                          <td className={`${tdCls} font-medium text-ink`}>{b.bank_name}</td>
                          <td className={tdNumCls}><ReportMoney paisa={b.amount_paisa} mode="auto" /></td>
                          <td className={tdNumCls}>{b.bills}</td>
                        </tr>
                      )),
                    )}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-line font-semibold text-ink">
                      <td className={tdCls} colSpan={3}>Card total</td>
                      <td className={tdNumCls}><ReportMoney paisa={cardTotal} mode="auto" /></td>
                      <td className={tdCls} />
                    </tr>
                    <tr className="font-semibold text-ink">
                      <td className={tdCls} colSpan={3}>Bank Transfer total</td>
                      <td className={tdNumCls}><ReportMoney paisa={bankTransferTotal} mode="auto" /></td>
                      <td className={tdCls} />
                    </tr>
                    <tr className={reportTotalsRowCls}>
                      <td className={tdCls} colSpan={3}>Grand total (Card + Bank Transfer)</td>
                      <td className={tdNumCls}><ReportMoney paisa={grandTotal} mode="auto" /></td>
                      <td className={tdNumCls}>{grandBills}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
              <p className="mb-2 mt-5 text-sm font-semibold text-ink">Shop Credit Card Bank Report (A-26) — Card and Bank Transfer separate</p>
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={reportTheadCls}>
                    <tr>
                      <th className={reportThCls}>Method</th>
                      <th className={reportThCls}>Bank</th>
                      <th className={reportThNumCls}>Amount</th>
                      <th className={reportThNumCls}>Bills</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleByBank.map((b) => (
                      <tr key={`${b.bank_id}::${b.method ?? "card"}`} className={`border-t border-line ${trCls}`}>
                        <td className={tdCls}>{b.method === "bank_transfer" ? "Bank Transfer" : "Card"}</td>
                        <td className={`${tdCls} font-medium text-ink`}>{b.bank_name}</td>
                        <td className={tdNumCls}><ReportMoney paisa={b.amount_paisa} mode="auto" /></td>
                        <td className={tdNumCls}>{b.bills}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-line font-semibold text-ink">
                      <td className={tdCls} colSpan={2}>Card total</td>
                      <td className={tdNumCls}><ReportMoney paisa={cardTotal} mode="auto" /></td>
                      <td className={tdCls} />
                    </tr>
                    <tr className="font-semibold text-ink">
                      <td className={tdCls} colSpan={2}>Bank Transfer total</td>
                      <td className={tdNumCls}><ReportMoney paisa={bankTransferTotal} mode="auto" /></td>
                      <td className={tdCls} />
                    </tr>
                    <tr className={reportTotalsRowCls}>
                      <td className={tdCls} colSpan={2}>Grand total (Card + Bank Transfer)</td>
                      <td className={tdNumCls}><ReportMoney paisa={grandTotal} mode="auto" /></td>
                      <td className={tdNumCls}>{grandBills}</td>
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
  supplier_payment_paisa?: number;
  customer_receipt_paisa?: number;
  card_supplier_payment_paisa?: number;
  card_customer_receipt_paisa?: number;
  expense_payment_paisa?: number;
  card_expense_payment_paisa?: number;
  receiving_bank_transfer_paisa?: number;
  receiving_card_paisa?: number;
  head_office_payment_paisa?: number;
  card_head_office_payment_paisa?: number;
  card_total_paisa?: number;
  bank_total_paisa?: number;
  total_paisa: number;
}

function BankSummarySection() {
  const [range, setRange] = useState(karachiMonthRangeDefaults);
  const [query, setQuery] = useState("");
  const [report, setReport] = useState<{
    business_name: string | null;
    by_day: { date: string; banks: BankDaySummary[]; day_total_paisa: number }[];
    totals: { card_paisa: number; bank_transfer_paisa: number; deposit_paisa: number; supplier_payment_paisa?: number; customer_receipt_paisa?: number; card_supplier_payment_paisa?: number; card_customer_receipt_paisa?: number; expense_payment_paisa?: number; card_expense_payment_paisa?: number; receiving_bank_transfer_paisa?: number; receiving_card_paisa?: number; head_office_payment_paisa?: number; card_head_office_payment_paisa?: number; card_total_paisa?: number; bank_total_paisa?: number; total_paisa: number };
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{
          business_name: string | null;
          by_day: { date: string; banks: BankDaySummary[]; day_total_paisa: number }[];
          totals: { card_paisa: number; bank_transfer_paisa: number; deposit_paisa: number; supplier_payment_paisa?: number; customer_receipt_paisa?: number; card_supplier_payment_paisa?: number; card_customer_receipt_paisa?: number; expense_payment_paisa?: number; card_expense_payment_paisa?: number; receiving_bank_transfer_paisa?: number; receiving_card_paisa?: number; head_office_payment_paisa?: number; card_head_office_payment_paisa?: number; card_total_paisa?: number; bank_total_paisa?: number; total_paisa: number };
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

  const visibleByDay = (report?.by_day ?? [])
    .map((d) => ({ ...d, banks: d.banks.filter((b) => matchesQuery([b.bank_name, d.date], query)) }))
    .filter((d) => d.banks.length > 0);
  const visibleBanks = visibleByDay.flatMap((d) => d.banks);
  const sumField = (pick: (b: BankDaySummary) => number) =>
    visibleBanks.reduce((sum, b) => sum + pick(b), 0);
  const totals = report && query.trim()
    ? {
        card_paisa: sumField((b) => b.card_paisa),
        bank_transfer_paisa: sumField((b) => b.bank_transfer_paisa),
        deposit_paisa: sumField((b) => b.deposit_paisa),
        supplier_payment_paisa: sumField((b) => b.supplier_payment_paisa ?? 0),
        customer_receipt_paisa: sumField((b) => b.customer_receipt_paisa ?? 0),
        card_supplier_payment_paisa: sumField((b) => b.card_supplier_payment_paisa ?? 0),
        card_customer_receipt_paisa: sumField((b) => b.card_customer_receipt_paisa ?? 0),
        expense_payment_paisa: sumField((b) => b.expense_payment_paisa ?? 0),
        card_expense_payment_paisa: sumField((b) => b.card_expense_payment_paisa ?? 0),
        receiving_bank_transfer_paisa: sumField((b) => b.receiving_bank_transfer_paisa ?? 0),
        receiving_card_paisa: sumField((b) => b.receiving_card_paisa ?? 0),
        head_office_payment_paisa: sumField((b) => b.head_office_payment_paisa ?? 0),
        card_head_office_payment_paisa: sumField((b) => b.card_head_office_payment_paisa ?? 0),
        card_total_paisa: sumField((b) => b.card_total_paisa ?? b.card_paisa),
        bank_total_paisa: sumField((b) => b.bank_total_paisa ?? 0),
        total_paisa: sumField((b) => b.total_paisa),
      }
    : report?.totals;

  return (
    <Card title="Day Wise Bank Summary Report (A-27)">
      <ReportHeaderBand title="Day Wise Bank Summary" code="A-27" shop="Alkareem Cash and Carry" meta={[`${range.from} to ${range.to}`]} />
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Card money and bank money shown separately each day — card sales land in the
        separate Card Bank; bank transfers, deposits, customer receipts and supplier
        payments (negative) belong to the bank account. Till receivings by Bank Transfer
        and by Card count here too — a receiving that landed in a bank shows under
        Receiving in its bank&apos;s row, so the bank totals tie to the bank balances.
        A deposit or a card / transfer leg with no bank recorded lands under &ldquo;Unassigned (no bank
        recorded)&rdquo; so the summary still ties to the day&apos;s money.
      </p>
      <PremiumFilterBar defaultCollapsed title="Filter" hasActiveFilters={query.trim() !== ""}>
        <FilterDateRange range={range} onChange={setRange} />
        <ReportSearchField label="Search bank" value={query} onChange={setQuery} placeholder="Bank name or date" />
        <ExportButtons base="/api/retail/exports/bank-summary" query={`from=${range.from}&to=${range.to}${query.trim() ? `&q=${encodeURIComponent(query.trim())}` : ""}`} />
      </PremiumFilterBar>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading bank summary…</p>}
      {report && (
        <>
          <p className="mb-3 text-sm font-semibold text-ink">
            {report.business_name ?? "Day Wise Bank Summary Report"} — {range.from} to {range.to}
          </p>
          {visibleByDay.length === 0 ? (
            <EmptyNote>No card, bank-transfer, deposit or receiving money in this range.</EmptyNote>
          ) : (
            <>
              <p className="mb-2 text-sm font-semibold text-ink">Card — separate Card Bank</p>
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={reportTheadCls}>
                    <tr>
                      <th className={reportThCls}>Day</th>
                      <th className={reportThCls}>Card Bank</th>
                      <th className={reportThNumCls}>Card Sales</th>
                      <th className={reportThNumCls}>Card Receipts</th>
                      <th className={reportThNumCls}>Card Receiving</th>
                      <th className={reportThNumCls}>Card Supplier Payments</th>
                      <th className={reportThNumCls}>Card Expenses</th>
                      <th className={reportThNumCls}>Card Head Office</th>
                      <th className={reportThNumCls}>Card Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleByDay.flatMap((d) =>
                      d.banks
                        .filter((b) => (b.card_total_paisa ?? b.card_paisa) !== 0 || b.card_paisa !== 0)
                        .map((b) => (
                          <tr key={`card::${d.date}::${b.bank_id}`} className={`border-t border-line ${trCls}`}>
                            <td className={tdCls}>{d.date}</td>
                            <td className={`${tdCls} font-medium text-ink`}>{b.bank_name}</td>
                            <td className={tdNumCls}><ReportMoney paisa={b.card_paisa} mode="auto" /></td>
                            <td className={tdNumCls}><ReportMoney paisa={b.card_customer_receipt_paisa ?? 0} mode="auto" /></td>
                            <td className={tdNumCls}><ReportMoney paisa={b.receiving_card_paisa ?? 0} mode="in" /></td>
                            <td className={tdNumCls}><ReportMoney paisa={b.card_supplier_payment_paisa ?? 0} mode="out" /></td>
                            <td className={tdNumCls}><ReportMoney paisa={b.card_expense_payment_paisa ?? 0} mode="auto" /></td>
                            <td className={tdNumCls}><ReportMoney paisa={b.card_head_office_payment_paisa ?? 0} mode="auto" /></td>
                            <td className={`${tdNumCls} font-semibold text-ink`}><ReportMoney paisa={b.card_total_paisa ?? b.card_paisa} mode="auto" /></td>
                          </tr>
                        )),
                    )}
                  </tbody>
                  <tfoot>
                    <tr className={reportTotalsRowCls}>
                      <td className={tdCls} colSpan={2}>Card total</td>
                      <td className={tdNumCls}><ReportMoney paisa={totals!.card_paisa} mode="auto" /></td>
                      <td className={tdNumCls}><ReportMoney paisa={totals!.card_customer_receipt_paisa ?? 0} mode="auto" /></td>
                      <td className={tdNumCls}><ReportMoney paisa={totals!.receiving_card_paisa ?? 0} mode="in" /></td>
                      <td className={tdNumCls}><ReportMoney paisa={totals!.card_supplier_payment_paisa ?? 0} mode="out" /></td>
                      <td className={tdNumCls}><ReportMoney paisa={totals!.card_expense_payment_paisa ?? 0} mode="auto" /></td>
                      <td className={tdNumCls}><ReportMoney paisa={totals!.card_head_office_payment_paisa ?? 0} mode="auto" /></td>
                      <td className={tdNumCls}><ReportMoney paisa={totals!.card_total_paisa ?? totals!.card_paisa} mode="auto" /></td>
                    </tr>
                  </tfoot>
                </table>
              </div>
              <p className="mb-2 mt-5 text-sm font-semibold text-ink">Bank — bank account</p>
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={reportTheadCls}>
                    <tr>
                      <th className={reportThCls}>Day</th>
                      <th className={reportThCls}>Bank</th>
                      <th className={reportThNumCls}>Bank Transfer</th>
                      <th className={reportThNumCls}>Deposits</th>
                      <th className={reportThNumCls}>Receiving</th>
                      <th className={reportThNumCls}>Customer Receipts</th>
                      <th className={reportThNumCls}>Supplier Payments</th>
                      <th className={reportThNumCls}>Expenses</th>
                      <th className={reportThNumCls}>Head Office</th>
                      <th className={reportThNumCls}>Bank Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleByDay.flatMap((d) =>
                      d.banks
                        .filter((b) => (b.bank_total_paisa ?? 0) !== 0)
                        .map((b) => (
                          <tr key={`bank::${d.date}::${b.bank_id}`} className={`border-t border-line ${trCls}`}>
                            <td className={tdCls}>{d.date}</td>
                            <td className={`${tdCls} font-medium text-ink`}>{b.bank_name}</td>
                            <td className={tdNumCls}><ReportMoney paisa={b.bank_transfer_paisa} mode="auto" /></td>
                            <td className={tdNumCls}><ReportMoney paisa={b.deposit_paisa} mode="auto" /></td>
                            <td className={tdNumCls}><ReportMoney paisa={b.receiving_bank_transfer_paisa ?? 0} mode="in" /></td>
                            <td className={tdNumCls}><ReportMoney paisa={b.customer_receipt_paisa ?? 0} mode="auto" /></td>
                            <td className={tdNumCls}><ReportMoney paisa={b.supplier_payment_paisa ?? 0} mode="out" /></td>
                            <td className={tdNumCls}><ReportMoney paisa={b.expense_payment_paisa ?? 0} mode="auto" /></td>
                            <td className={tdNumCls}><ReportMoney paisa={b.head_office_payment_paisa ?? 0} mode="auto" /></td>
                            <td className={`${tdNumCls} font-semibold text-ink`}><ReportMoney paisa={b.bank_total_paisa ?? 0} mode="auto" /></td>
                          </tr>
                        )),
                    )}
                  </tbody>
                  <tfoot>
                    <tr className={reportTotalsRowCls}>
                      <td className={tdCls} colSpan={2}>Bank total</td>
                      <td className={tdNumCls}><ReportMoney paisa={totals!.bank_transfer_paisa} mode="auto" /></td>
                      <td className={tdNumCls}><ReportMoney paisa={totals!.deposit_paisa} mode="auto" /></td>
                      <td className={tdNumCls}><ReportMoney paisa={totals!.receiving_bank_transfer_paisa ?? 0} mode="in" /></td>
                      <td className={tdNumCls}><ReportMoney paisa={totals!.customer_receipt_paisa ?? 0} mode="auto" /></td>
                      <td className={tdNumCls}><ReportMoney paisa={totals!.supplier_payment_paisa ?? 0} mode="out" /></td>
                      <td className={tdNumCls}><ReportMoney paisa={totals!.expense_payment_paisa ?? 0} mode="auto" /></td>
                      <td className={tdNumCls}><ReportMoney paisa={totals!.head_office_payment_paisa ?? 0} mode="auto" /></td>
                      <td className={tdNumCls}><ReportMoney paisa={totals!.bank_total_paisa ?? 0} mode="auto" /></td>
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

interface IncomeStatementLine {
  label: string;
  amount_paisa: number;
  bold?: boolean;
  note?: string;
  record_type: string;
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
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        The formal income statement: revenue ex-tax, discounts, returns, sales tax collected, net
        revenue, cost of goods sold at actual batch cost (net of returns), gross profit, stock audit
        variance from finalized stock counts (a shortage lowers net income, a surplus raises it),
        expenses by category with Cash Shortage on its own line, Cash Extra on its own line, other
        income, receiving income and net income. Scheme and loyalty discounts are
        breakdown lines only — already inside Discounts, never subtracted twice. Every line shows
        its Record Type (Sale, Return, Expense, Cash Shortage, Cash Extra, Stock Audit, Other Income, Receiving or Total).
      </p>
      <PremiumFilterBar defaultCollapsed title="Filter" hasActiveFilters={false}>
        <FilterDateRange range={range} onChange={setRange} />
        <ExportButtons base="/api/retail/exports/income-statement" query={`from=${range.from}&to=${range.to}`} />
      </PremiumFilterBar>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading income statement…</p>}
      {report && (
        <>
          <ReportHeaderBand
            title="Shop Income Statement"
            code="A-01"
            shop={report.business_name}
            meta={[`${range.from} to ${range.to}`, `Generated ${karachiToday()}`]}
          />
          <div className={`${tableWrapCls} mx-auto max-w-3xl`}>
            <table className="w-full text-sm">
              <thead className={reportTheadCls}>
                <tr>
                  <th className={reportThCls}>Line</th>
                  <th className={reportThCls}>Record Type</th>
                  <th className={reportThNumCls}>Amount</th>
                </tr>
              </thead>
              <tbody>
                {report.statement.lines.map((l, idx) => (
                  <tr
                    key={l.label}
                    className={`border-t border-line ${trCls} ${
                      l.bold ? reportTotalsRowCls : idx % 2 === 1 ? "bg-inset/40" : ""
                    }`}
                  >
                    <td className={tdCls}>
                      {l.label}
                      {l.note && <span className="block text-xs font-normal text-muted">{l.note}</span>}
                    </td>
                    <td className={tdCls}>{l.record_type}</td>
                    <td className={tdNumCls}>
                      <ReportMoney paisa={l.amount_paisa} mode="auto" />
                    </td>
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
  is_active?: boolean;
  category: string;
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
    total_rows: number;
    page: number;
    page_size: number;
    total_qty: number;
    total_cost_paisa: number;
    total_retail_paisa: number;
    total_margin_paisa: number;
    categories: {
      category: string;
      products: number;
      total_qty: number;
      total_cost_paisa: number;
      total_retail_paisa: number;
      total_margin_paisa: number;
    }[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(100);
  const [sort, setSort] = useState("cost");
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQuery(query.trim());
      setPage(1);
    }, 400);
    return () => clearTimeout(t);
  }, [query]);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const params = new URLSearchParams({
          page: String(page),
          page_size: String(pageSize),
          sort,
        });
        if (debouncedQuery !== "") params.set("q", debouncedQuery);
        if (category !== "") params.set("category", category);
        const res = await apiGet<NonNullable<typeof report>>(
          `/api/retail/reports/inventory-worth?${params.toString()}`,
        );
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
  }, [page, pageSize, sort, debouncedQuery, category]);

  const totalPages = report ? Math.max(1, Math.ceil(report.total_rows / report.page_size)) : 1;
  const fromRow = report && report.total_rows > 0 ? (report.page - 1) * report.page_size + 1 : 0;
  const toRow = report ? Math.min(report.total_rows, report.page * report.page_size) : 0;
  const marginPercent =
    report && report.total_retail_paisa > 0
      ? Math.round((report.total_margin_paisa / report.total_retail_paisa) * 1000) / 10
      : null;
  const pageNumbers = (() => {
    const pages: number[] = [];
    const lo = Math.max(1, Math.min(page - 2, totalPages - 4));
    for (let n = lo; n <= Math.min(totalPages, lo + 4); n += 1) pages.push(n);
    return pages;
  })();
  const pager = report && report.total_rows > 0 && (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <button
        type="button"
        className={btnGhostCls}
        disabled={page <= 1}
        onClick={() => setPage((p) => Math.max(1, p - 1))}
      >
        ← Previous
      </button>
      {pageNumbers.map((n) => (
        <button
          key={n}
          type="button"
          className={n === report.page ? btnCls : btnGhostCls}
          onClick={() => setPage(n)}
          aria-current={n === report.page ? "page" : undefined}
        >
          {n}
        </button>
      ))}
      <button
        type="button"
        className={btnGhostCls}
        disabled={page >= totalPages}
        onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
      >
        Next →
      </button>
      <span className="text-muted">
        Showing {fromRow}–{toRow} of {report.total_rows} products
      </span>
    </div>
  );

  return (
    <Card title="Net Inventory Worth Report (A-02)">
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Stock on hand: what it cost (batch cost), what it would sell for at the retail price, and
        the margin between them. Totals cover every product in stock; the table shows one page at
        a time. Download carries the full report.
      </p>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading inventory worth…</p>}
      {report && (
        <>
          <div className="mb-4 grid grid-cols-2 gap-4 xl:grid-cols-5">
            <StatCard label="Total Cost Value" value={formatPaisa(report.total_cost_paisa)} sub="Stock at batch cost" icon={<span aria-hidden>Rs</span>} />
            <StatCard label="Total Retail Value" value={formatPaisa(report.total_retail_paisa)} sub="At current retail price" icon={<span aria-hidden>Rs</span>} />
            <StatCard label="Total Margin" value={formatPaisa(report.total_margin_paisa)} sub={marginPercent === null ? "Retail minus cost" : `${marginPercent}% of retail value`} icon={<span aria-hidden>%</span>} />
            <StatCard label="Products in Stock" value={String(report.total_rows)} sub={debouncedQuery === "" ? "With stock on hand" : "Matching your search"} icon={<span aria-hidden>▦</span>} />
            <StatCard label="On Hand Units" value={String(Math.round(report.total_qty * 1000) / 1000)} sub="All units in stock" icon={<span aria-hidden>#</span>} />
          </div>
          <div className="mb-4 grid grid-cols-1 items-end gap-3 sm:grid-cols-2 xl:grid-cols-4 2xl:grid-cols-6">
            <label className="block min-w-0 text-[11px] font-semibold uppercase leading-tight tracking-wide text-faint sm:col-span-2">
              Search product or SKU
              <input
                className={inputCls}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Type product name or SKU…"
                aria-label="Search product or SKU"
              />
            </label>
            <label className="block text-[11px] font-semibold uppercase leading-tight tracking-wide text-faint">
              Category
              <select
                className={inputCls}
                value={category}
                onChange={(e) => {
                  setCategory(e.target.value);
                  setPage(1);
                }}
                aria-label="Category"
              >
                <option value="">All Categories</option>
                {(report.categories ?? []).map((c) => (
                  <option key={c.category} value={c.category}>
                    {c.category} ({c.products})
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-[11px] font-semibold uppercase leading-tight tracking-wide text-faint">
              Sort by
              <select
                className={inputCls}
                value={sort}
                onChange={(e) => {
                  setSort(e.target.value);
                  setPage(1);
                }}
                aria-label="Sort by"
              >
                <option value="cost">Cost Value (high first)</option>
                <option value="retail">Retail Value (high first)</option>
                <option value="margin">Margin (high first)</option>
                <option value="qty">On Hand (high first)</option>
                <option value="name">Product Name (A–Z)</option>
              </select>
            </label>
            <label className="block text-[11px] font-semibold uppercase leading-tight tracking-wide text-faint">
              Rows per page
              <select
                className={inputCls}
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
                aria-label="Rows per page"
              >
                <option value={50}>50</option>
                <option value={100}>100</option>
                <option value={200}>200</option>
              </select>
            </label>
            <ExportButtons
              base="/api/retail/exports/inventory-worth"
              query={new URLSearchParams({
                ...(category !== "" ? { category } : {}),
                ...(debouncedQuery !== "" ? { q: debouncedQuery } : {}),
              }).toString()}
            />
          </div>
          {(report.categories ?? []).length > 1 && (
            <div className="mb-4">
              <p className="mb-2 text-sm font-semibold text-ink">Category Summary — click a category to filter</p>
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={reportTheadCls}>
                    <tr>
                      <th className={reportThCls}>Category</th>
                      <th className={reportThNumCls}>Products</th>
                      <th className={reportThNumCls}>On Hand</th>
                      <th className={reportThNumCls}>Cost Value</th>
                      <th className={reportThNumCls}>Retail Value</th>
                      <th className={reportThNumCls}>Margin</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.categories.map((c) => (
                      <tr
                        key={c.category}
                        className={`border-t border-line ${trCls} cursor-pointer ${category === c.category ? "bg-emerald-50 font-semibold" : ""}`}
                        onClick={() => {
                          setCategory(category === c.category ? "" : c.category);
                          setPage(1);
                        }}
                        title={category === c.category ? "Click to show all categories" : `Show only ${c.category}`}
                      >
                        <td className={`${tdCls} font-medium text-ink`}>{c.category}</td>
                        <td className={tdNumCls}>{c.products}</td>
                        <td className={tdNumCls}>{Math.round(c.total_qty * 1000) / 1000}</td>
                        <td className={tdNumCls}>{formatPaisa(c.total_cost_paisa)}</td>
                        <td className={tdNumCls}>{formatPaisa(c.total_retail_paisa)}</td>
                        <td className={tdNumCls}>{formatPaisa(c.total_margin_paisa)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className={reportTotalsRowCls}>
                      <td className={tdCls}>All Categories — Total</td>
                      <td className={tdNumCls}>{report.categories.reduce((sum, c) => sum + c.products, 0)}</td>
                      <td className={tdNumCls}>{Math.round(report.categories.reduce((sum, c) => sum + c.total_qty, 0) * 1000) / 1000}</td>
                      <td className={tdNumCls}>{formatPaisa(report.categories.reduce((sum, c) => sum + c.total_cost_paisa, 0))}</td>
                      <td className={tdNumCls}>{formatPaisa(report.categories.reduce((sum, c) => sum + c.total_retail_paisa, 0))}</td>
                      <td className={tdNumCls}>{formatPaisa(report.categories.reduce((sum, c) => sum + c.total_margin_paisa, 0))}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          )}
          <div className="mb-3 text-center">
            <p className="text-lg font-bold text-ink">{report.business_name ?? "Net Inventory Worth Report"}</p>
            <p className="text-sm font-semibold text-ink">Net Inventory Worth Report (A-02)</p>
            <p className="text-sm text-muted">As of {karachiToday()}</p>
          </div>
          {report.lines.length === 0 ? (
            <EmptyNote>{debouncedQuery === "" ? "No stock on hand." : "No product matches your search."}</EmptyNote>
          ) : (
            <>
              <div className="mb-3">{pager}</div>
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={reportTheadCls}>
                    <tr>
                      <th className={reportThCls}>SKU</th>
                      <th className={reportThCls}>Product</th>
                      <th className={reportThCls}>Category</th>
                      <th className={reportThCls}>Unit</th>
                      <th className={reportThNumCls}>On Hand</th>
                      <th className={reportThNumCls}>Cost Value</th>
                      <th className={reportThNumCls}>Retail Value</th>
                      <th className={reportThNumCls}>Margin</th>
                      <th className={reportThNumCls}>Margin %</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.lines.map((l) => (
                      <tr key={l.product_id} className={`border-t border-line ${trCls}`}>
                        <td className={tdCls}>{l.sku}</td>
                        <td className={`${tdCls} font-medium text-ink`}>
                          {l.name}
                          {l.is_active === false && (
                            <span className="ml-2 rounded-full bg-red-500/10 px-2 py-0.5 text-[11px] font-semibold text-red-600">Inactive</span>
                          )}
                        </td>
                        <td className={tdCls}>{l.category}</td>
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
                    <tr className={reportTotalsRowCls}>
                      <td className={tdCls}>Total</td>
                      <td className={tdCls}>{report.total_rows} products</td>
                      <td className={tdCls}>{category === "" ? "All Categories" : category}</td>
                      <td className={tdCls} />
                      <td className={tdNumCls}>{Math.round(report.total_qty * 1000) / 1000}</td>
                      <td className={tdNumCls}>{formatPaisa(report.total_cost_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(report.total_retail_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(report.total_margin_paisa)}</td>
                      <td className={tdNumCls}>{marginPercent === null ? "—" : `${marginPercent}%`}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
              <div className="mt-3">{pager}</div>
            </>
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
  const [query, setQuery] = useState("");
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

  const visibleCustomers = (report?.customers ?? []).filter((c) => matchesQuery([c.name, c.phone, c.group_name], query));
  const visibleSuppliers = (report?.suppliers ?? []).filter((x) => matchesQuery([x.name, x.phone], query));
  const receivableTotal = query.trim() ? visibleCustomers.reduce((sum, c) => sum + c.outstanding_paisa, 0) : report?.receivable_paisa ?? 0;
  const payableTotal = query.trim() ? visibleSuppliers.reduce((sum, x) => sum + x.outstanding_paisa, 0) : report?.payable_paisa ?? 0;
  const customersPaging = usePagedRows(visibleCustomers);
  const suppliersPaging = usePagedRows(visibleSuppliers);
  return (
    <Card title="Receivable and Payable Report (A-05)">
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        What customers owe the shop and what the shop owes suppliers. Billed and paid are the
        range&apos;s activity; outstanding is always all-time, so it reconciles with the ledgers.
        Rows with no balance and no activity in the range do not appear.
      </p>
      <PremiumFilterBar defaultCollapsed title="Filter" hasActiveFilters={query.trim() !== ""}>
        <FilterDateRange range={range} onChange={setRange} />
        <ReportSearchField label="Search customer / supplier" value={query} onChange={setQuery} placeholder="Name, phone or group" />
        <ExportButtons base="/api/retail/exports/receivable-payable" query={`from=${range.from}&to=${range.to}${query.trim() ? `&q=${encodeURIComponent(query.trim())}` : ""}`} />
      </PremiumFilterBar>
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
            <StatCard label="Receivable" value={formatPaisa(receivableTotal)} sub="Customers owe the shop" icon={<span aria-hidden>←</span>} />
            <StatCard label="Payable" value={formatPaisa(payableTotal)} sub="The shop owes suppliers" icon={<span aria-hidden>→</span>} />
            <StatCard
              label="Net Position"
              value={formatPaisa(query.trim() ? receivableTotal - payableTotal : report.net_position_paisa)}
              sub="Receivable minus payable"
              icon={<span aria-hidden>∑</span>}
              alert={(query.trim() ? receivableTotal - payableTotal : report.net_position_paisa) < 0}
            />
          </div>
          <p className="mb-2 text-sm font-semibold text-ink">Receivable — customers</p>
          {visibleCustomers.length === 0 ? (
            <EmptyNote>No customer balances or activity in this range.</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={reportTheadCls}>
                  <tr>
                    <th className={reportThCls}>Customer</th>
                    <th className={reportThCls}>Phone</th>
                    <th className={reportThCls}>Group</th>
                    <th className={reportThNumCls}>Billed</th>
                    <th className={reportThNumCls}>Paid</th>
                    <th className={reportThNumCls}>Outstanding</th>
                  </tr>
                </thead>
                <tbody>
                  {customersPaging.paged.map((c) => (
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
                  <tr className={reportTotalsRowCls}>
                    <td className={tdCls}>Total receivable</td>
                    <td className={tdCls} />
                    <td className={tdCls} />
                    <td className={tdNumCls} />
                    <td className={tdNumCls} />
                    <td className={tdNumCls}>{formatPaisa(receivableTotal)}</td>
                  </tr>
                </tfoot>
              </table>
            {customersPaging.pager}
            </div>
          )}
          {(report.customer_groups ?? []).length > 0 && (
            <>
              <p className="mb-2 mt-5 text-sm font-semibold text-ink">Receivable by Customer Group</p>
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={reportTheadCls}>
                    <tr>
                      <th className={reportThCls}>Group</th>
                      <th className={reportThNumCls}>Customers</th>
                      <th className={reportThNumCls}>Outstanding</th>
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
                    <tr className={reportTotalsRowCls}>
                      <td className={tdCls}>Total receivable</td>
                      <td className={tdNumCls} />
                      <td className={tdNumCls}>{formatPaisa(receivableTotal)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </>
          )}
          <p className="mb-2 mt-5 text-sm font-semibold text-ink">Payable — suppliers</p>
          {visibleSuppliers.length === 0 ? (
            <EmptyNote>No supplier balances or activity in this range.</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={reportTheadCls}>
                  <tr>
                    <th className={reportThCls}>Supplier</th>
                    <th className={reportThCls}>Phone</th>
                    <th className={reportThNumCls}>Billed</th>
                    <th className={reportThNumCls}>Paid</th>
                    <th className={reportThNumCls}>Outstanding</th>
                  </tr>
                </thead>
                <tbody>
                  {suppliersPaging.paged.map((s) => (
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
                  <tr className={reportTotalsRowCls}>
                    <td className={tdCls}>Total payable</td>
                    <td className={tdCls} />
                    <td className={tdNumCls} />
                    <td className={tdNumCls} />
                    <td className={tdNumCls}>{formatPaisa(payableTotal)}</td>
                  </tr>
                </tfoot>
              </table>
            {suppliersPaging.pager}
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
  // (Dec 8, 2026 — Branch Switcher) The header switcher owns the
  // selection: this picker follows it and writes through the same
  // shared selection so the header badge stays in sync.
  const [branch, setBranchState] = useState<string>(() => {
    if (typeof window === "undefined") return "all";
    const url = new URLSearchParams(window.location.search).get("branch");
    return url ?? readStoredRetailBranch() ?? "all";
  });
  const setBranch = useCallback((next: string) => {
    setBranchState(next);
    writeRetailBranchSelection(next);
  }, []);
  const branchLock = useBranchLock();
  useEffect(() => {
    if (branchLock.ready && !branchLock.canSwitch && branchLock.boundBranchId) {
      setBranchState(branchLock.boundBranchId);
    }
  }, [branchLock.ready, branchLock.canSwitch, branchLock.boundBranchId]);
  useEffect(() => {
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (typeof detail === "string" && detail !== "") setBranchState(detail);
    };
    window.addEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
    return () =>
      window.removeEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
  }, []);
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
  const [query, setQuery] = useState("");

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

  const visibleBranches = (report?.branches ?? [])
    .map((b) => ({
      ...b,
      suppliers: b.suppliers.filter((x) => matchesQuery([x.name, x.phone, b.branch_name], query)),
    }))
    .map((b) => ({ ...b, total_payable_paisa: query.trim() ? b.suppliers.reduce((sum, x) => sum + x.payable_paisa, 0) : b.total_payable_paisa }))
    .filter((b) => b.suppliers.length > 0);
  const visibleTotal = visibleBranches.reduce((sum, b) => sum + b.total_payable_paisa, 0);

  return (
    <Card title="Supplier Payables by Branch">
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Part of the Receivable and Payable Report (A-05) — what the shop owes each supplier, per branch — the exact per-branch payable
        (GRNs of the branch, stored-branch returns and stored-branch manual rows,
        migration 177), from the same ledger the Supplier Ledger screen uses. The
        branches below always reconcile: consolidated = all branches + unattributed,
        where unattributed is legacy rows written before any branch was recorded.
      </p>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        {branches.length > 1 && branchLock.canSwitch && (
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
        <ReportSearchField label="Search supplier" value={query} onChange={setQuery} placeholder="Supplier name or phone" />
        <ExportButtons base="/api/retail/exports/supplier-payables" query={`branch=${branch}${query.trim() ? `&q=${encodeURIComponent(query.trim())}` : ""}`} />
      </div>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading supplier payables…</p>}
      {report && (
        <>
          <p className="mb-3 text-sm font-semibold text-ink">
            {report.business_name ?? "Supplier Payables"} —{" "}
            {report.branch_filter === "all" ? "all branches" : (report.branches[0]?.branch_name ?? "")}
          </p>
          {visibleBranches.length === 0 ? (
            <EmptyNote>No supplier payables.</EmptyNote>
          ) : (
            <>
              {visibleBranches.map((b) => (
                <div key={b.branch_id} className="mb-5">
                  <p className="mb-2 text-sm font-semibold text-ink">{b.branch_name}</p>
                  {b.suppliers.length === 0 ? (
                    <EmptyNote>No payables at this branch.</EmptyNote>
                  ) : (
                    <div className={tableWrapCls}>
                      <table className="w-full text-sm">
                        <thead className={reportTheadCls}>
                          <tr>
                            <th className={reportThCls}>Supplier</th>
                            <th className={reportThCls}>Phone</th>
                            <th className={reportThNumCls}>Payable (Rs)</th>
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
                          <tr className={reportTotalsRowCls}>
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
                Branches total {formatPaisa(query.trim() ? visibleTotal : report.total_payable_paisa)} · Consolidated{" "}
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
  channel?: "card" | "bank";
  amount_paisa: number;
  deposits: number;
}

interface BankDepositDetailRow {
  date: string;
  bank_id: string | null;
  bank_name: string | null;
  amount_paisa: number;
  source: "bank_bill" | "split_bank" | "deposit" | "supplier_bank_payment" | "customer_bank_receipt" | "card_bill" | "split_card" | "supplier_card_payment" | "customer_card_receipt" | "expense_bank_payment" | "expense_card_payment" | "receiving_bank" | "receiving_card" | "head_office_bank_payment" | "head_office_card_payment";
  sale_id: string | null;
  customer_name: string | null;
  branch_id: string | null;
  branch_name: string | null;
  note: string | null;
  counter_no: number;
  created_by_name: string | null;
  created_at: string;
}

const BANK_DEPOSIT_SOURCE_LABEL: Record<BankDepositDetailRow["source"], string> = {
  bank_bill: "Bank bill",
  split_bank: "Split bill (bank part)",
  deposit: "Drawer deposit",
  supplier_bank_payment: "Supplier payment (out)",
  customer_bank_receipt: "Customer receipt (in)",
  card_bill: "Card bill",
  split_card: "Card — split bill (card part)",
  supplier_card_payment: "Card — supplier payment (out)",
  customer_card_receipt: "Card — customer receipt (in)",
  expense_bank_payment: "Expense (out)",
  expense_card_payment: "Card — expense (out)",
  receiving_bank: "Receiving (in)",
  receiving_card: "Card — receiving (in)",
  head_office_bank_payment: "Head Office (out)",
  head_office_card_payment: "Card — Head Office (out)",
};

function BankDepositsSection() {
  const [range, setRange] = useState(karachiMonthRangeDefaults);
  // Branch follows the header switcher (owner Dec 8, 2026); staff
  // are bound to their own branch and never see the picker.
  const [branch, setBranchState] = useState<string>(() => {
    if (typeof window === "undefined") return "all";
    const url = new URLSearchParams(window.location.search).get("branch");
    return url ?? readStoredRetailBranch() ?? "all";
  });
  const setBranch = useCallback((next: string) => {
    setBranchState(next);
    writeRetailBranchSelection(next);
  }, []);
  const branchLock = useBranchLock();
  useEffect(() => {
    if (branchLock.ready && !branchLock.canSwitch && branchLock.boundBranchId) {
      setBranchState(branchLock.boundBranchId);
    }
  }, [branchLock.ready, branchLock.canSwitch, branchLock.boundBranchId]);
  useEffect(() => {
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (typeof detail === "string" && detail !== "") setBranchState(detail);
    };
    window.addEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
  }, []);
  const [report, setReport] = useState<{
    business_name: string | null;
    branches: { id: string; name: string }[];
    branch_filter: string;
    entries: BankDepositDetailRow[];
    summary: {
      by_day: { date: string; banks: BankDepositDayRow[]; day_total_paisa: number; day_deposits: number }[];
      by_bank: BankDepositDayRow[];
      card_total_paisa?: number;
      bank_total_paisa?: number;
      grand_total_paisa: number;
      grand_deposits: number;
    };
    bank_balances?: { bank_id: string | null; bank_name: string; channel?: "card" | "bank"; balance_paisa: number }[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const query = new URLSearchParams({ from: range.from, to: range.to });
        if (branch !== "all") query.set("branch", branch);
        const res = await apiGet<NonNullable<typeof report>>(
          `/api/retail/reports/bank-deposits?${query.toString()}`,
        );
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
  }, [range, branch]);

  const exportQuery = `from=${range.from}&to=${range.to}${branch !== "all" ? `&branch=${branch}` : ""}${query.trim() ? `&q=${encodeURIComponent(query.trim())}` : ""}`;
  const visibleEntries = (report?.entries ?? []).filter((e) =>
    matchesQuery([e.bank_name, e.customer_name, e.branch_name, e.note, e.date, BANK_DEPOSIT_SOURCE_LABEL[e.source]], query),
  );
  const visibleByDay = (report?.summary.by_day ?? [])
    .map((d) => ({ ...d, banks: d.banks.filter((b) => matchesQuery([b.bank_name, d.date, b.channel === "card" ? "Card" : "Bank"], query)) }))
    .filter((d) => d.banks.length > 0);
  const visibleDayBanks = visibleByDay.flatMap((d) => d.banks);
  const cardTotal = query.trim() ? visibleDayBanks.filter((b) => b.channel === "card").reduce((sum, b) => sum + b.amount_paisa, 0) : report?.summary.card_total_paisa ?? 0;
  const bankTotal = query.trim() ? visibleDayBanks.filter((b) => b.channel !== "card").reduce((sum, b) => sum + b.amount_paisa, 0) : report?.summary.bank_total_paisa ?? 0;
  const grandTotal = query.trim() ? visibleDayBanks.reduce((sum, b) => sum + b.amount_paisa, 0) : report?.summary.grand_total_paisa ?? 0;
  const grandDeposits = query.trim() ? visibleDayBanks.reduce((sum, b) => sum + b.deposits, 0) : report?.summary.grand_deposits ?? 0;
  const rowsPaging = usePagedRows(visibleEntries);
  return (
    <Card title="Bank Deposit Summary Report (A-21)">
      <ReportHeaderBand title="Bank Deposit Summary" code="A-21" shop="Alkareem Cash and Carry" meta={[`${range.from} to ${range.to}`]} />
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Card money and bank money shown separately — card bills land in the separate
        Card Bank; bank-paid bills, split bank parts, drawer deposits, customer receipts
        and supplier payments (negative) belong to the bank account. Default range is
        this month; widen the dates or pick All branches if a row is missing.
      </p>
      <PremiumFilterBar defaultCollapsed title="Filter" hasActiveFilters={branch !== "all" || query.trim() !== ""}>
        <FilterDateRange range={range} onChange={setRange} />
        {report && report.branches.length > 1 && branchLock.canSwitch && (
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
        <ReportSearchField label="Search bank / customer" value={query} onChange={setQuery} placeholder="Bank, customer, source or date" />
        <ExportButtons base="/api/retail/exports/bank-deposits" query={exportQuery} />
      </PremiumFilterBar>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading bank deposits…</p>}
      {report && (
        <>
          <p className="mb-3 text-sm font-semibold text-ink">
            {report.business_name ?? "Bank Deposit Summary Report"} — {range.from} to {range.to}
            {report.branches.length > 1
              ? ` — ${report.branch_filter === "all" ? "all branches" : (report.branches.find((b) => b.id === report.branch_filter)?.name ?? "")}`
              : ""}
          </p>
          {(report.bank_balances ?? []).length > 0 && (
            <div className="mb-4 flex flex-wrap gap-2">
              {(report.bank_balances ?? []).map((b) => (
                <span
                  key={`${b.bank_id ?? "unassigned"}::${b.channel ?? "bank"}`}
                  className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm font-bold text-emerald-600"
                >
                  {b.bank_name} ({b.channel === "card" ? "Card" : "Bank"}) balance: {formatPaisa(b.balance_paisa)}
                </span>
              ))}
            </div>
          )}
          {visibleByDay.length === 0 ? (
            <EmptyNote>
              No bank movement between {range.from} and {range.to}
              {branch !== "all" ? " for the selected branch" : ""}. Widen the date
              range above, or pick All branches — bank bills, deposits, customer
              receipts and supplier bank payments all show here.
            </EmptyNote>
          ) : (
            <>
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={reportTheadCls}>
                    <tr>
                      <th className={reportThCls}>Day</th>
                      <th className={reportThCls}>Method</th>
                      <th className={reportThCls}>Bank</th>
                      <th className={reportThNumCls}>Amount</th>
                      <th className={reportThNumCls}>Entries</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleByDay.flatMap((d) =>
                      d.banks.map((b) => (
                        <tr key={`${d.date}::${b.bank_id}::${b.channel ?? "bank"}`} className={`border-t border-line ${trCls}`}>
                          <td className={tdCls}>{d.date}</td>
                          <td className={tdCls}>{b.channel === "card" ? "Card" : "Bank"}</td>
                          <td className={`${tdCls} font-medium text-ink`}>{b.bank_name}</td>
                          <td className={tdNumCls}><ReportMoney paisa={b.amount_paisa} mode="auto" /></td>
                          <td className={tdNumCls}>{b.deposits}</td>
                        </tr>
                      )),
                    )}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-line font-semibold text-ink">
                      <td className={tdCls} colSpan={3}>Card total</td>
                      <td className={tdNumCls}><ReportMoney paisa={cardTotal} mode="auto" /></td>
                      <td className={tdCls} />
                    </tr>
                    <tr className="font-semibold text-ink">
                      <td className={tdCls} colSpan={3}>Bank total</td>
                      <td className={tdNumCls}><ReportMoney paisa={bankTotal} mode="auto" /></td>
                      <td className={tdCls} />
                    </tr>
                    <tr className={reportTotalsRowCls}>
                      <td className={tdCls} colSpan={3}>Grand total (Card + Bank)</td>
                      <td className={tdNumCls}><ReportMoney paisa={grandTotal} mode="auto" /></td>
                      <td className={tdNumCls}>{grandDeposits}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
              <p className="mb-2 mt-5 text-sm font-semibold text-ink">Card and bank entries in this range</p>
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={reportTheadCls}>
                    <tr>
                      <th className={reportThCls}>Day</th>
                      <th className={reportThCls}>Bank</th>
                      <th className={reportThCls}>Type</th>
                      <th className={reportThCls}>Customer</th>
                      <th className={reportThCls}>Branch</th>
                      <th className={reportThNumCls}>Amount</th>
                      <th className={reportThNumCls}>Counter</th>
                      <th className={reportThCls}>Recorded By</th>
                      <th className={reportThCls}>Note</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rowsPaging.paged.map((e, i) => (
                      <tr key={`${e.created_at}::${i}`} className={`border-t border-line ${trCls}`}>
                        <td className={tdCls}>{e.date}</td>
                        <td className={`${tdCls} font-medium text-ink`}>{e.bank_name ?? "Unassigned (no bank recorded)"}</td>
                        <td className={tdCls}>{BANK_DEPOSIT_SOURCE_LABEL[e.source]}</td>
                        <td className={tdCls}>{e.customer_name ?? "—"}</td>
                        <td className={tdCls}>{e.branch_name ?? "—"}</td>
                        <td className={tdNumCls}><ReportMoney paisa={e.amount_paisa} mode="auto" /></td>
                        <td className={tdNumCls}>{e.counter_no}</td>
                        <td className={tdCls}>{e.created_by_name ?? "—"}</td>
                        <td className={tdCls}>{e.note ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              {rowsPaging.pager}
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
  const [query, setQuery] = useState("");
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

  const visibleRows = (report?.rows ?? []).filter((r) => matchesQuery([r.customer_name, r.kind, r.note, r.date, r.created_by_name], query));
  const billedTotal = query.trim() ? visibleRows.reduce((sum, r) => sum + r.billed_paisa, 0) : report?.totals.billed_paisa ?? 0;
  const receivedTotal = query.trim() ? visibleRows.reduce((sum, r) => sum + r.received_paisa, 0) : report?.totals.received_paisa ?? 0;
  const rowsPaging = usePagedRows(visibleRows);
  return (
    <Card title="Date Wise Customer Receipt/Payment Report (A-09)">
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Every credit-ledger entry in the range — billed on credit, received from customers,
        adjustments and openings — with a running outstanding balance. The balance starts at
        what customers owed before the range, so the last row is what they owe at the end of it.
      </p>
      <PremiumFilterBar defaultCollapsed title="Filter" hasActiveFilters={false}>
        <FilterDateRange range={range} onChange={setRange} />
        <ReportSearchField label="Search customer" value={query} onChange={setQuery} placeholder="Customer name, kind or date" />
        <ExportButtons base="/api/retail/exports/customer-receipts" query={`from=${range.from}&to=${range.to}${query.trim() ? `&q=${encodeURIComponent(query.trim())}` : ""}`} />
      </PremiumFilterBar>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading customer receipts…</p>}
      {report && (
        <>
          <p className="mb-3 text-sm font-semibold text-ink">
            {report.business_name ?? "Date Wise Customer Receipt/Payment Report"} — {range.from} to {range.to}
          </p>
          <p className="mb-3 text-sm text-muted">
            Opening outstanding before the range: <span className="font-semibold text-ink">{formatPaisa(report.totals.opening_balance_paisa)}</span>
            {" "}· Billed {formatPaisa(billedTotal)} · Received {formatPaisa(receivedTotal)}
            {" "}· Closing outstanding: <span className="font-semibold text-ink">{formatPaisa(report.totals.closing_balance_paisa)}</span>
          </p>
          {visibleRows.length === 0 ? (
            <EmptyNote>No credit-ledger entries in this range.</EmptyNote>
          ) : (
            <>
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={reportTheadCls}>
                    <tr>
                      <th className={reportThCls}>Day</th>
                      <th className={reportThCls}>Billed</th>
                      <th className={reportThCls}>Received</th>
                      <th className={reportThCls}>Adjustments</th>
                      <th className={reportThCls}>Openings</th>
                      <th className={reportThCls}>Closing Balance</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(query.trim() ? [] : report.by_day).map((d) => (
                      <tr key={d.date} className={`border-t border-line ${trCls}`}>
                        <td className={tdCls}>{d.date}</td>
                        <td className={tdNumCls}><ReportMoney paisa={d.billed_paisa} mode="auto" /></td>
                        <td className={tdNumCls}><ReportMoney paisa={d.received_paisa} mode="auto" /></td>
                        <td className={tdNumCls}><ReportMoney paisa={d.adjustments_paisa} mode="auto" /></td>
                        <td className={tdNumCls}><ReportMoney paisa={d.openings_paisa} mode="auto" /></td>
                        <td className={`${tdNumCls} font-semibold text-ink`}><ReportMoney paisa={d.closing_balance_paisa} mode="auto" /></td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className={reportTotalsRowCls}>
                      <td className={tdCls}>Total</td>
                      <td className={tdNumCls}><ReportMoney paisa={report.totals.billed_paisa} mode="auto" /></td>
                      <td className={tdNumCls}><ReportMoney paisa={report.totals.received_paisa} mode="auto" /></td>
                      <td className={tdNumCls}><ReportMoney paisa={report.totals.adjustments_paisa} mode="auto" /></td>
                      <td className={tdNumCls}><ReportMoney paisa={report.totals.openings_paisa} mode="auto" /></td>
                      <td className={tdNumCls}><ReportMoney paisa={report.totals.closing_balance_paisa} mode="auto" /></td>
                    </tr>
                  </tfoot>
                </table>
              </div>
              <p className="mb-2 mt-5 text-sm font-semibold text-ink">Entries in this range</p>
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={reportTheadCls}>
                    <tr>
                      <th className={reportThCls}>Day</th>
                      <th className={reportThCls}>Customer</th>
                      <th className={reportThCls}>Type</th>
                      <th className={reportThNumCls}>Amount</th>
                      <th className={reportThNumCls}>Balance</th>
                      <th className={reportThCls}>Note</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rowsPaging.paged.map((r, i) => (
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
              {rowsPaging.pager}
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
  const [query, setQuery] = useState("");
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

  const visibleSuppliers = (report?.by_supplier ?? []).filter((x) => matchesQuery([x.supplier_name], query));
  const grandPaid = query.trim() ? visibleSuppliers.reduce((sum, x) => sum + x.paid_paisa, 0) : report?.grand_paid_paisa ?? 0;
  const grandPayments = query.trim() ? visibleSuppliers.reduce((sum, x) => sum + x.payments, 0) : report?.grand_payments ?? 0;
  const rowsPaging = usePagedRows(visibleSuppliers);
  return (
    <Card title="Date Wise Supplier Payments Report (A-10)">
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Money paid to suppliers in the range, by day and by supplier. Purchases are not here —
        a received GRN is the purchase truth and lives on the purchases report, so this can
        never double-count a purchase as a payment.
      </p>
      <PremiumFilterBar defaultCollapsed title="Filter" hasActiveFilters={false}>
        <FilterDateRange range={range} onChange={setRange} />
        <ReportSearchField label="Search supplier" value={query} onChange={setQuery} placeholder="Supplier name" />
        <ExportButtons base="/api/retail/exports/supplier-payments" query={`from=${range.from}&to=${range.to}${query.trim() ? `&q=${encodeURIComponent(query.trim())}` : ""}`} />
      </PremiumFilterBar>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading supplier payments…</p>}
      {report && (
        <>
          <p className="mb-3 text-sm font-semibold text-ink">
            {report.business_name ?? "Supplier Payments"} — {range.from} to {range.to}
          </p>
          {visibleSuppliers.length === 0 ? (
            <EmptyNote>No supplier payments in this range.</EmptyNote>
          ) : (
            <>
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={reportTheadCls}>
                    <tr>
                      <th className={reportThCls}>Day</th>
                      <th className={reportThNumCls}>Paid</th>
                      <th className={reportThNumCls}>Payments</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(query.trim() ? [] : report.by_day).map((d) => (
                      <tr key={d.date} className={`border-t border-line ${trCls}`}>
                        <td className={tdCls}>{d.date}</td>
                        <td className={tdNumCls}><ReportMoney paisa={d.paid_paisa} mode="out" /></td>
                        <td className={tdNumCls}>{d.payments}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className={reportTotalsRowCls}>
                      <td className={tdCls}>Total</td>
                      <td className={tdNumCls}><ReportMoney paisa={grandPaid} mode="out" /></td>
                      <td className={tdNumCls}>{grandPayments}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
              <p className="mb-2 mt-5 text-sm font-semibold text-ink">Per supplier</p>
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={reportTheadCls}>
                    <tr>
                      <th className={reportThCls}>Supplier</th>
                      <th className={reportThNumCls}>Paid</th>
                      <th className={reportThNumCls}>Payments</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rowsPaging.paged.map((s) => (
                      <tr key={s.supplier_id} className={`border-t border-line ${trCls}`}>
                        <td className={`${tdCls} font-medium text-ink`}>{s.supplier_name}</td>
                        <td className={tdNumCls}><ReportMoney paisa={s.paid_paisa} mode="out" /></td>
                        <td className={tdNumCls}>{s.payments}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              {rowsPaging.pager}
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
  receiving_cash_paisa?: number;
  cash_refunds_paisa: number;
  supplier_payments_paisa: number;
  expenses_paisa: number;
  owner_cash_out_paisa?: number;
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
  const [query, setQuery] = useState("");
  const [report, setReport] = useState<{
    business_name: string | null;
    days: CashPositionRow[];
    totals: {
      float_paisa: number; cash_sales_paisa: number; split_cash_paisa: number;
      customer_receipts_paisa: number; receiving_cash_paisa?: number; cash_refunds_paisa: number; supplier_payments_paisa: number;
      expenses_paisa: number; owner_cash_out_paisa?: number; safe_drops_paisa: number; bank_deposits_paisa: number;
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
            customer_receipts_paisa: number; receiving_cash_paisa?: number; cash_refunds_paisa: number; supplier_payments_paisa: number;
            expenses_paisa: number; owner_cash_out_paisa?: number; safe_drops_paisa: number; bank_deposits_paisa: number;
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

  const visibleDays = (report?.days ?? []).filter((d) => matchesQuery([d.date], query));
  const sumDay = (pick: (d: CashPositionRow) => number | null) =>
    visibleDays.reduce((sum, d) => sum + (pick(d) ?? 0), 0);
  const totals = report && query.trim()
    ? {
        float_paisa: sumDay((d) => d.float_paisa),
        cash_sales_paisa: sumDay((d) => d.cash_sales_paisa),
        split_cash_paisa: sumDay((d) => d.split_cash_paisa),
        customer_receipts_paisa: sumDay((d) => d.customer_receipts_paisa),
        receiving_cash_paisa: sumDay((d) => d.receiving_cash_paisa ?? 0),
        cash_refunds_paisa: sumDay((d) => d.cash_refunds_paisa),
        supplier_payments_paisa: sumDay((d) => d.supplier_payments_paisa),
        expenses_paisa: sumDay((d) => d.expenses_paisa),
        owner_cash_out_paisa: sumDay((d) => d.owner_cash_out_paisa ?? 0),
        safe_drops_paisa: sumDay((d) => d.safe_drops_paisa),
        bank_deposits_paisa: sumDay((d) => d.bank_deposits_paisa),
        expected_closing_paisa: sumDay((d) => d.expected_closing_paisa),
        counted_cash_paisa: visibleDays.some((d) => d.counted_cash_paisa !== null) ? sumDay((d) => d.counted_cash_paisa) : null,
        variance_paisa: visibleDays.some((d) => d.variance_paisa !== null) ? sumDay((d) => d.variance_paisa) : null,
        card_paisa: sumDay((d) => d.card_paisa),
        bank_transfer_paisa: sumDay((d) => d.bank_transfer_paisa),
        credit_paisa: sumDay((d) => d.credit_paisa),
        cod_paisa: sumDay((d) => d.cod_paisa),
        voids_count: sumDay((d) => d.voids_count),
        voids_paisa: sumDay((d) => d.voids_paisa),
      }
    : report?.totals;

  return (
    <Card title="Daily Cash Position Report (A-23)">
      <ReportHeaderBand title="Daily Cash Position" code="A-23" shop="Alkareem Cash and Carry" meta={[`${range.from} to ${range.to}`]} />
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        The cash that should be in the drawer at the end of each day — float + cash sales +
        split cash legs + customer receipts + cash receiving, less cash refunds, supplier payments, expenses,
        cash paid to Head Office, safe drops and bank deposits — against the physically counted cash and the variance.
        Card, bank-transfer, credit and Cash on Delivery sales are money that is not in the
        drawer, so they are shown separately below. Receipts, supplier payments and expenses
        are counted as cash here because those ledgers record no payment method.
      </p>
      <PremiumFilterBar defaultCollapsed title="Filter" hasActiveFilters={false}>
        <FilterDateRange range={range} onChange={setRange} />
        <ReportSearchField label="Search day" value={query} onChange={setQuery} placeholder="Date e.g. 2026-12-13" />
        <ExportButtons base="/api/retail/exports/cash-position" query={`from=${range.from}&to=${range.to}${query.trim() ? `&q=${encodeURIComponent(query.trim())}` : ""}`} />
      </PremiumFilterBar>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading cash position…</p>}
      {report && (
        <>
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={reportTheadCls}>
                <tr>
                  <th className={reportThCls}>Day</th>
                  <th className={reportThNumCls}>Float</th>
                  <th className={reportThNumCls}>Cash Sales <span className="text-emerald-600">Cash+</span></th>
                  <th className={reportThNumCls}>Split Cash <span className="text-emerald-600">Cash+</span></th>
                  <th className={reportThNumCls}>Receipts <span className="text-emerald-600">Cash+</span></th>
                  <th className={reportThNumCls}>Receiving <span className="text-emerald-600">Cash+</span></th>
                  <th className={reportThNumCls}>Refunds <span className="text-red-500">Cash-</span></th>
                  <th className={reportThNumCls}>Suppl. Paid <span className="text-red-500">Cash-</span></th>
                  <th className={reportThNumCls}>Expenses <span className="text-red-500">Cash-</span></th>
                  <th className={reportThNumCls}>Head Office Paid <span className="text-red-500">Cash-</span></th>
                  <th className={reportThNumCls}>Safe Drops <span className="text-red-500">Cash-</span></th>
                  <th className={reportThNumCls}>Deposits <span className="text-red-500">Cash-</span></th>
                  <th className={reportThNumCls}>Expected</th>
                  <th className={reportThNumCls}>Counted</th>
                  <th className={reportThNumCls}>Variance</th>
                </tr>
              </thead>
              <tbody>
                {visibleDays.map((d) => (
                  <tr key={d.date} className={`border-t border-line ${trCls}`}>
                    <td className={tdCls}>{d.date}</td>
                    <td className={tdNumCls}><ReportMoney paisa={d.float_paisa} mode="plain" /></td>
                    <td className={tdNumCls}><ReportMoney paisa={d.cash_sales_paisa} mode="in" /></td>
                    <td className={tdNumCls}><ReportMoney paisa={d.split_cash_paisa} mode="in" /></td>
                    <td className={tdNumCls}><ReportMoney paisa={d.customer_receipts_paisa} mode="in" /></td>
                    <td className={tdNumCls}><ReportMoney paisa={d.receiving_cash_paisa ?? 0} mode="in" /></td>
                    <td className={tdNumCls}><ReportMoney paisa={d.cash_refunds_paisa} mode="out" /></td>
                    <td className={tdNumCls}><ReportMoney paisa={d.supplier_payments_paisa} mode="out" /></td>
                    <td className={tdNumCls}><ReportMoney paisa={d.expenses_paisa} mode="out" /></td>
                    <td className={tdNumCls}><ReportMoney paisa={d.owner_cash_out_paisa ?? 0} mode="out" /></td>
                    <td className={tdNumCls}><ReportMoney paisa={d.safe_drops_paisa} mode="out" /></td>
                    <td className={tdNumCls}><ReportMoney paisa={d.bank_deposits_paisa} mode="out" /></td>
                    <td className={`${tdNumCls} font-semibold text-ink`}><ReportMoney paisa={d.expected_closing_paisa} mode="plain" /></td>
                    <td className={tdNumCls}>{d.counted_cash_paisa === null ? "Not counted" : formatPaisa(d.counted_cash_paisa)}</td>
                    <td className={tdNumCls}>{d.variance_paisa === null ? "—" : formatPaisa(d.variance_paisa)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className={reportTotalsRowCls}>
                  <td className={tdCls}>Total</td>
                  <td className={tdNumCls}><ReportMoney paisa={totals!.float_paisa} mode="plain" /></td>
                  <td className={tdNumCls}><ReportMoney paisa={totals!.cash_sales_paisa} mode="in" /></td>
                  <td className={tdNumCls}><ReportMoney paisa={totals!.split_cash_paisa} mode="in" /></td>
                  <td className={tdNumCls}><ReportMoney paisa={totals!.customer_receipts_paisa} mode="in" /></td>
                  <td className={tdNumCls}><ReportMoney paisa={totals!.receiving_cash_paisa ?? 0} mode="in" /></td>
                  <td className={tdNumCls}><ReportMoney paisa={totals!.cash_refunds_paisa} mode="out" /></td>
                  <td className={tdNumCls}><ReportMoney paisa={totals!.supplier_payments_paisa} mode="out" /></td>
                  <td className={tdNumCls}><ReportMoney paisa={totals!.expenses_paisa} mode="out" /></td>
                  <td className={tdNumCls}><ReportMoney paisa={totals!.owner_cash_out_paisa ?? 0} mode="out" /></td>
                  <td className={tdNumCls}><ReportMoney paisa={totals!.safe_drops_paisa} mode="out" /></td>
                  <td className={tdNumCls}><ReportMoney paisa={totals!.bank_deposits_paisa} mode="out" /></td>
                  <td className={tdNumCls}><ReportMoney paisa={totals!.expected_closing_paisa} mode="plain" /></td>
                  <td className={tdNumCls}>{totals!.counted_cash_paisa === null ? "—" : formatPaisa(totals!.counted_cash_paisa)}</td>
                  <td className={tdNumCls}>{totals!.variance_paisa === null ? "—" : formatPaisa(totals!.variance_paisa)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          <p className="mb-2 mt-5 text-sm font-semibold text-ink">Money not in the drawer (info only)</p>
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={reportTheadCls}>
                <tr>
                  <th className={reportThCls}>Day</th>
                  <th className={reportThNumCls}>Card</th>
                  <th className={reportThNumCls}>Bank Transfer</th>
                  <th className={reportThNumCls}>Credit</th>
                  <th className={reportThNumCls}>Cash on Delivery</th>
                  <th className={reportThNumCls}>Voids</th>
                </tr>
              </thead>
              <tbody>
                {visibleDays.map((d) => (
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
                <tr className={reportTotalsRowCls}>
                  <td className={tdCls}>Total</td>
                  <td className={tdNumCls}>{formatPaisa(totals!.card_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(totals!.bank_transfer_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(totals!.credit_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(totals!.cod_paisa)}</td>
                  <td className={tdNumCls}>{totals!.voids_count > 0 ? `${totals!.voids_count} · ${formatPaisa(totals!.voids_paisa)}` : "—"}</td>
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
  const searchParams = useSearchParams();
  const [range, setRange] = useState(karachiMonthRangeDefaults);
  // Premium filters (owner Dec 7): specific item (code/name/F1) and
  // department — the server filters after the per-sale discount
  // allocation, so the numbers still tie to the income statement.
  const [item, setItem] = useState<PickerOption | null>(null);
  const [department, setDepartment] = useState<string>(() => searchParams.get("department") ?? "all");
  // Nimbus filter (owner Dec 7, 2026): one supplier, Apply
  // checkboxes, GENERATE REPORT.
  const [supplier, setSupplier] = useState<string>("all");
  const [applyDepartment, setApplyDepartment] = useState(true);
  const [applyItem, setApplyItem] = useState(true);
  const [generation, setGeneration] = useState(0);
  const departments = useRetailDepartments();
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
        const query = new URLSearchParams({ from: range.from, to: range.to });
        if (applyItem && item) query.set("product_id", item.id);
        if (applyDepartment && department !== "all") query.set("department", department);
        if (supplier !== "all") query.set("supplier_id", supplier);
        const res = await apiGet<{
          business_name: string | null;
          lines: ProductProfitRow[];
          totals: {
            qty_sold: number; gross_paisa: number; discount_paisa: number; returns_paisa: number;
            net_revenue_paisa: number; net_cogs_paisa: number; gross_profit_paisa: number;
            margin_percent: number | null;
          };
        }>(`/api/retail/reports/product-profit?${query.toString()}`);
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
  }, [range, item, department, supplier, applyDepartment, applyItem, generation]);

  const rowsPaging = usePagedRows(report?.lines ?? []);
  return (
    <Card title="Product Profit / Margin (G)">
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Per-product profit: revenue net of the bill discount allocated to the product and of
        returns, against COGS at actual batch cost net of returned batches. Best earners first.
        The totals tie to the income statement (A-01) when sales tax and receipt adjustments are
        0 — both are bill-level, never product-level.
      </p>
      <NimbusReportFilter
        title="Filter product profit"
        range={range}
        onRangeChange={setRange}
        item={{ value: item, onPick: setItem, onClear: () => setItem(null) }}
        supplier={{ value: supplier, onChange: setSupplier }}
        department={{ value: department, onChange: setDepartment }}
        applyDepartment={{ checked: applyDepartment, onChange: setApplyDepartment }}
        applyItem={{ checked: applyItem, onChange: setApplyItem }}
        onGenerate={() => setGeneration((g) => g + 1)}
        hasActiveFilters={item !== null || department !== "all" || supplier !== "all"}
        onClear={() => {
          setItem(null);
          setDepartment("all");
          setSupplier("all");
          setApplyDepartment(true);
          setApplyItem(true);
        }}
        resultText={report ? `${report.lines.length} ${report.lines.length === 1 ? "product" : "products"}` : undefined}
        activeChips={[
          ...(applyItem && item ? [{ key: "item", label: `Item: ${item.label}`, onRemove: () => setItem(null) }] : []),
          ...(applyDepartment && department !== "all"
            ? [{ key: "department", label: `Department: ${department === "general" ? "General (no department)" : departments?.find((d) => d.id === department)?.label ?? department}`, onRemove: () => setDepartment("all") }]
            : []),
          ...(supplier !== "all" ? [{ key: "supplier", label: "Supplier", onRemove: () => setSupplier("all") }] : []),
        ]}
        exportBase="/api/retail/exports/product-profit"
        exportQuery={`from=${range.from}&to=${range.to}${applyItem && item ? `&product_id=${item.id}` : ""}${applyDepartment && department !== "all" ? `&department=${department}` : ""}${supplier !== "all" ? `&supplier_id=${supplier}` : ""}`}
      />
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
                <thead className={reportTheadCls}>
                  <tr>
                    <th className={reportThCls}>Product</th>
                    <th className={reportThCls}>SKU</th>
                    <th className={reportThNumCls}>Qty Sold</th>
                    <th className={reportThNumCls}>Gross</th>
                    <th className={reportThNumCls}>Discount</th>
                    <th className={reportThNumCls}>Returns</th>
                    <th className={reportThNumCls}>Net Revenue</th>
                    <th className={reportThNumCls}>COGS</th>
                    <th className={reportThNumCls}>Gross Profit</th>
                    <th className={reportThNumCls}>Margin %</th>
                  </tr>
                </thead>
                <tbody>
                  {rowsPaging.paged.map((l) => (
                    <tr key={l.product_id} className={`border-t border-line ${trCls}`}>
                      <td className={`${tdCls} font-medium text-ink`}>{l.name}</td>
                      <td className={tdCls}>{l.sku}</td>
                      <td className={tdNumCls}>{l.qty_sold} {l.unit}</td>
                      <td className={tdNumCls}><ReportMoney paisa={l.gross_paisa} mode="in" /></td>
                      <td className={tdNumCls}><ReportMoney paisa={l.discount_paisa} mode="out" /></td>
                      <td className={tdNumCls}><ReportMoney paisa={l.returns_paisa} mode="out" /></td>
                      <td className={tdNumCls}><ReportMoney paisa={l.net_revenue_paisa} mode="in" /></td>
                      <td className={tdNumCls}><ReportMoney paisa={l.net_cogs_paisa} mode="out" /></td>
                      <td className={`${tdNumCls} font-semibold text-ink`}><ReportMoney paisa={l.gross_profit_paisa} mode="auto" /></td>
                      <td className={tdNumCls}>{l.margin_percent === null ? "—" : `${l.margin_percent}%`}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className={reportTotalsRowCls}>
                    <td className={tdCls}>Total</td>
                    <td className={tdCls} />
                    <td className={tdNumCls}>{report.totals.qty_sold}</td>
                    <td className={tdNumCls}><ReportMoney paisa={report.totals.gross_paisa} mode="in" /></td>
                    <td className={tdNumCls}><ReportMoney paisa={report.totals.discount_paisa} mode="out" /></td>
                    <td className={tdNumCls}><ReportMoney paisa={report.totals.returns_paisa} mode="out" /></td>
                    <td className={tdNumCls}><ReportMoney paisa={report.totals.net_revenue_paisa} mode="in" /></td>
                    <td className={tdNumCls}><ReportMoney paisa={report.totals.net_cogs_paisa} mode="out" /></td>
                    <td className={tdNumCls}><ReportMoney paisa={report.totals.gross_profit_paisa} mode="auto" /></td>
                    <td className={tdNumCls}>{report.totals.margin_percent === null ? "—" : `${report.totals.margin_percent}%`}</td>
                  </tr>
                </tfoot>
              </table>
            {rowsPaging.pager}
            </div>
          )}
        </>
      )}
    </Card>
  );
}

interface BillProfitRow {
  sale_id: string;
  bill_ref: string;
  created_at: string;
  status: string;
  customer_name: string | null;
  cashier_name: string | null;
  branch_name: string | null;
  items_count: number;
  gross_paisa: number;
  item_discount_paisa: number;
  receipt_discount_paisa: number;
  returns_paisa: number;
  net_sale_paisa: number;
  net_cogs_paisa: number;
  gross_profit_paisa: number;
  margin_percent: number | null;
  payment_label: string;
  status_label: string;
}

interface BillProfitDetailItem {
  id: string;
  product_name: string;
  unit_name: string | null;
  qty: number;
  unit_price_paisa: number;
  discount_paisa: number;
  scheme_discount_paisa?: number | string | null;
  line_total_paisa: number;
}

interface BillProfitDetail {
  id: string;
  created_at: string;
  status: string;
  subtotal_paisa: number;
  discount_paisa: number;
  total_paisa: number;
  customer_name: string | null;
  cashier_name: string | null;
  branch_name: string | null;
  items: BillProfitDetailItem[];
}

function billProfitDateTime(iso: string): string {
  return new Date(iso).toLocaleString("en-PK", {
    timeZone: "Asia/Karachi",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

// Bill Wise Gross Profit (owner Dec 9, 2026: "Bill wise profit
// report / Invoice wise b iski b" + "Invoice wise gross profit").
// Gross Profit + Margin % are the headline columns. Profit rule
// matches Product Profit (G) / A-01 so the reports tie.
function BillProfitSection() {
  const [range, setRange] = useState(karachiMonthRangeDefaults);
  const [customer, setCustomer] = useState<PickerOption | null>(null);
  const [cashier, setCashier] = useState<string>("all");
  const [payment, setPayment] = useState<string>("all");
  const [status, setStatus] = useState<string>("completed");
  const [sort, setSort] = useState<string>("date_desc");
  const [search, setSearch] = useState("");
  const [profitMin, setProfitMin] = useState("");
  const [profitMax, setProfitMax] = useState("");
  const [page, setPage] = useState(1);
  const [generation, setGeneration] = useState(0);
  // Branch follows the header switcher; staff are bound to their
  // own branch and never see the picker (branch lock, Dec 8).
  const [branch, setBranchState] = useState<string>(() => {
    if (typeof window === "undefined") return "all";
    const url = new URLSearchParams(window.location.search).get("branch");
    return url ?? readStoredRetailBranch() ?? "all";
  });
  const setBranch = useCallback((next: string) => {
    setBranchState(next);
    writeRetailBranchSelection(next);
  }, []);
  const branchLock = useBranchLock();
  useEffect(() => {
    if (branchLock.ready && !branchLock.canSwitch && branchLock.boundBranchId) {
      setBranchState(branchLock.boundBranchId);
    }
  }, [branchLock.ready, branchLock.canSwitch, branchLock.boundBranchId]);
  useEffect(() => {
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (typeof detail === "string" && detail !== "") setBranchState(detail);
    };
    window.addEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
  }, []);

  const [report, setReport] = useState<{
    business_name: string | null;
    branches: { id: string; name: string }[];
    branch_filter: string;
    rows: BillProfitRow[];
    totals: {
      bills: number; items_count: number; gross_paisa: number; discount_paisa: number;
      returns_paisa: number; net_sale_paisa: number; net_cogs_paisa: number;
      gross_profit_paisa: number; margin_percent: number | null;
    };
    total_rows: number;
    page: number;
    page_size: number;
    cashiers: { id: string; name: string }[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<{ row: BillProfitRow; sale: BillProfitDetail } | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);

  const queryString = useCallback(
    (withPage: boolean) => {
      const query = new URLSearchParams({ from: range.from, to: range.to });
      if (branch !== "all") query.set("branch", branch);
      if (customer) query.set("customer_id", customer.id);
      if (cashier !== "all") query.set("cashier_id", cashier);
      if (payment !== "all") query.set("payment", payment);
      if (status !== "completed") query.set("status", status);
      if (search.trim()) query.set("q", search.trim());
      if (profitMin.trim()) query.set("profit_min", profitMin.trim());
      if (profitMax.trim()) query.set("profit_max", profitMax.trim());
      if (sort !== "date_desc") query.set("sort", sort);
      if (withPage) {
        query.set("page", String(page));
        query.set("page_size", "50");
      }
      return query.toString();
    },
    [range, branch, customer, cashier, payment, status, search, profitMin, profitMax, sort, page],
  );

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<NonNullable<typeof report>>(
          `/api/retail/reports/bill-profit?${queryString(true)}`,
        );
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
  }, [queryString, generation]);

  // Any filter change returns to the first page.
  useEffect(() => {
    setPage(1);
  }, [range, branch, customer, cashier, payment, status, search, profitMin, profitMax, sort]);

  const openBill = async (row: BillProfitRow) => {
    try {
      const res = await apiGet<{ sale: BillProfitDetail }>(
        `/api/retail/sales/${row.sale_id}`,
      );
      setDetail({ row, sale: res.sale });
      setDetailError(null);
    } catch (e) {
      setDetailError((e as Error).message);
    }
  };

  const hasActiveFilters =
    customer !== null || cashier !== "all" || payment !== "all" ||
    status !== "completed" || search.trim() !== "" ||
    profitMin.trim() !== "" || profitMax.trim() !== "" || branch !== "all";
  const totalPages = report ? Math.max(1, Math.ceil(report.total_rows / report.page_size)) : 1;
  const profitCls = (paisa: number) =>
    paisa < 0 ? "font-bold text-red-600" : "font-bold text-emerald-700";

  return (
    <Card title="Bill Wise Gross Profit">
      <ReportHeaderBand title="Bill Wise Gross Profit" shop="Alkareem Cash and Carry" meta={[`${range.from} to ${range.to}`]} />
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Gross profit on every bill (invoice): net sale after every discount and returns,
        minus COGS at actual batch cost. A credit bill&apos;s profit counts at sale time;
        void bills never count in totals. Click a bill to see its items.
      </p>
      <NimbusReportFilter
        title="Filter bills"
        range={range}
        onRangeChange={setRange}
        customer={{ value: customer, onPick: setCustomer, onClear: () => setCustomer(null) }}
        branch={
          report && report.branches.length > 1 && branchLock.canSwitch
            ? {
                value: branch,
                onChange: setBranch,
                options: [
                  { value: "all", label: "All branches" },
                  ...report.branches.map((b) => ({ value: b.id, label: b.name })),
                ],
              }
            : undefined
        }
        onGenerate={() => setGeneration((g) => g + 1)}
        hasActiveFilters={hasActiveFilters}
        onClear={() => {
          setCustomer(null);
          setCashier("all");
          setPayment("all");
          setStatus("completed");
          setSearch("");
          setProfitMin("");
          setProfitMax("");
        }}
        resultText={
          report
            ? `${report.total_rows} ${report.total_rows === 1 ? "bill" : "bills"}`
            : undefined
        }
        activeChips={[
          ...(customer ? [{ key: "customer", label: `Customer: ${customer.label}`, onRemove: () => setCustomer(null) }] : []),
          ...(search.trim() ? [{ key: "q", label: `Search: ${search.trim()}`, onRemove: () => setSearch("") }] : []),
        ]}
        exportBase="/api/retail/exports/bill-profit"
        exportQuery={queryString(false)}
        extra={
          <>
            <label className="text-sm text-muted">
              Search Bill / Customer
              <input
                className={inputCls}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Bill no. or customer name"
              />
            </label>
            <label className="text-sm text-muted">
              Cashier
              <select className={inputCls} value={cashier} onChange={(e) => setCashier(e.target.value)}>
                <option value="all">All cashiers</option>
                {(report?.cashiers ?? []).map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </label>
            <label className="text-sm text-muted">
              Payment
              <select className={inputCls} value={payment} onChange={(e) => setPayment(e.target.value)}>
                <option value="all">All payments</option>
                <option value="cash">Cash</option>
                <option value="bank_transfer">Bank</option>
                <option value="card">Card</option>
                <option value="split">Split</option>
                <option value="credit">Credit</option>
                <option value="cash_on_delivery">Cash on Delivery</option>
                <option value="jazzcash">JazzCash</option>
                <option value="easypaisa">Easypaisa</option>
              </select>
            </label>
            <label className="text-sm text-muted">
              Status
              <select className={inputCls} value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="completed">Completed</option>
                <option value="all">Completed + Void</option>
                <option value="void">Void only</option>
              </select>
            </label>
            <label className="text-sm text-muted">
              Profit From (Rs)
              <input className={inputCls} inputMode="decimal" value={profitMin} onChange={(e) => setProfitMin(e.target.value)} placeholder="Any" />
            </label>
            <label className="text-sm text-muted">
              Profit To (Rs)
              <input className={inputCls} inputMode="decimal" value={profitMax} onChange={(e) => setProfitMax(e.target.value)} placeholder="Any" />
            </label>
            <label className="text-sm text-muted">
              Sort
              <select className={inputCls} value={sort} onChange={(e) => setSort(e.target.value)}>
                <option value="date_desc">Newest first</option>
                <option value="date_asc">Oldest first</option>
                <option value="profit_desc">Gross Profit — high to low</option>
                <option value="profit_asc">Gross Profit — low to high</option>
                <option value="margin_desc">Margin % — high to low</option>
                <option value="margin_asc">Margin % — low to high</option>
                <option value="net_desc">Net Sale — high to low</option>
              </select>
            </label>
          </>
        }
      />
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      <ErrorBox error={detailError} onDismiss={() => setDetailError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading bill profit…</p>}
      {report && (
        <>
          <p className="mb-3 text-sm font-semibold text-ink">
            {report.business_name ?? "Bill Wise Gross Profit"} — {range.from} to {range.to}
            {report.branches.length > 1
              ? ` — ${report.branch_filter === "all" ? "all branches" : (report.branches.find((b) => b.id === report.branch_filter)?.name ?? "")}`
              : ""}
          </p>
          <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-5">
            <StatCard label="Bills" value={String(report.totals.bills)} sub="Completed bills in range" icon={<span aria-hidden>#</span>} />
            <StatCard label="Net Sale" value={formatPaisa(report.totals.net_sale_paisa)} sub="After discounts and returns" icon={<span aria-hidden>Rs</span>} />
            <StatCard label="COGS" value={formatPaisa(report.totals.net_cogs_paisa)} sub="Actual batch cost" icon={<span aria-hidden>▦</span>} />
            <StatCard label="Gross Profit" value={formatPaisa(report.totals.gross_profit_paisa)} sub="Net sale minus COGS" icon={<span aria-hidden>◈</span>} />
            <StatCard
              label="Margin"
              value={report.totals.margin_percent === null ? "—" : `${report.totals.margin_percent}%`}
              sub="Gross profit on net sale"
              icon={<span aria-hidden>%</span>}
            />
          </div>
          {report.rows.length === 0 ? (
            <EmptyNote>No bills in this range with these filters.</EmptyNote>
          ) : (
            <>
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={reportTheadCls}>
                    <tr>
                      <th className={reportThCls}>Bill / Invoice No.</th>
                      <th className={reportThCls}>Date &amp; Time</th>
                      <th className={reportThCls}>Customer</th>
                      <th className={reportThCls}>Cashier</th>
                      <th className={reportThCls}>Branch</th>
                      <th className={reportThNumCls}>Items</th>
                      <th className={reportThNumCls}>Gross</th>
                      <th className={reportThNumCls}>Discount</th>
                      <th className={reportThNumCls}>Returns</th>
                      <th className={reportThNumCls}>Net Sale</th>
                      <th className={reportThNumCls}>COGS</th>
                      <th className={reportThNumCls}>Gross Profit</th>
                      <th className={reportThNumCls}>Margin %</th>
                      <th className={reportThCls}>Payment</th>
                      <th className={reportThCls}>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.rows.map((r) => (
                      <tr
                        key={r.sale_id}
                        className={`cursor-pointer border-t border-line ${trCls} ${r.status === "void" ? "opacity-60" : ""}`}
                        onClick={() => void openBill(r)}
                        title="Click to see this bill's items"
                      >
                        <td className={`${tdCls} font-semibold text-ink`}>{r.bill_ref}</td>
                        <td className={tdCls}>{billProfitDateTime(r.created_at)}</td>
                        <td className={tdCls}>{r.customer_name ?? "Walking Customer"}</td>
                        <td className={tdCls}>{r.cashier_name ?? "—"}</td>
                        <td className={tdCls}>{r.branch_name ?? "—"}</td>
                        <td className={tdNumCls}>{r.items_count}</td>
                        <td className={tdNumCls}><ReportMoney paisa={r.gross_paisa} mode="in" /></td>
                        <td className={tdNumCls}>
                          <ReportMoney paisa={r.item_discount_paisa + r.receipt_discount_paisa} mode="out" />
                        </td>
                        <td className={tdNumCls}><ReportMoney paisa={r.returns_paisa} mode="out" /></td>
                        <td className={`${tdNumCls} font-medium text-ink`}><ReportMoney paisa={r.net_sale_paisa} mode="in" /></td>
                        <td className={tdNumCls}><ReportMoney paisa={r.net_cogs_paisa} mode="out" /></td>
                        <td className={`${tdNumCls} ${profitCls(r.gross_profit_paisa)}`}>
                          {formatPaisa(r.gross_profit_paisa)}
                        </td>
                        <td className={`${tdNumCls} ${profitCls(r.gross_profit_paisa)}`}>
                          {r.margin_percent === null ? "—" : `${r.margin_percent}%`}
                        </td>
                        <td className={tdCls}>{r.payment_label}</td>
                        <td className={tdCls}>{r.status_label}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className={reportTotalsRowCls}>
                      <td className={tdCls} colSpan={5}>
                        Total — {report.totals.bills} {report.totals.bills === 1 ? "bill" : "bills"}
                      </td>
                      <td className={tdNumCls}>{report.totals.items_count}</td>
                      <td className={tdNumCls}><ReportMoney paisa={report.totals.gross_paisa} mode="in" /></td>
                      <td className={tdNumCls}><ReportMoney paisa={report.totals.discount_paisa} mode="out" /></td>
                      <td className={tdNumCls}><ReportMoney paisa={report.totals.returns_paisa} mode="out" /></td>
                      <td className={tdNumCls}><ReportMoney paisa={report.totals.net_sale_paisa} mode="in" /></td>
                      <td className={tdNumCls}><ReportMoney paisa={report.totals.net_cogs_paisa} mode="out" /></td>
                      <td className={`${tdNumCls} ${profitCls(report.totals.gross_profit_paisa)}`}>
                        {formatPaisa(report.totals.gross_profit_paisa)}
                      </td>
                      <td className={`${tdNumCls} ${profitCls(report.totals.gross_profit_paisa)}`}>
                        {report.totals.margin_percent === null ? "—" : `${report.totals.margin_percent}%`}
                      </td>
                      <td className={tdCls} />
                      <td className={tdCls} />
                    </tr>
                  </tfoot>
                </table>
              </div>
              {totalPages > 1 && (
                <div className="mt-3 flex items-center gap-3 text-sm">
                  <button
                    type="button"
                    className={btnGhostCls}
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                  >
                    ← Previous
                  </button>
                  <span className="text-muted">
                    Page {report.page} of {totalPages} — totals cover all {report.total_rows} bills
                  </span>
                  <button
                    type="button"
                    className={btnGhostCls}
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  >
                    Next →
                  </button>
                </div>
              )}
            </>
          )}
        </>
      )}
      {detail && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Bill ${detail.row.bill_ref} details`}
          onClick={() => setDetail(null)}
        >
          <div
            className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-surface p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-start justify-between gap-3">
              <div>
                <p className="text-base font-bold text-ink">
                  Bill {detail.row.bill_ref} — {detail.row.status_label}
                </p>
                <p className="text-sm text-muted">
                  {billProfitDateTime(detail.sale.created_at)} ·{" "}
                  {detail.sale.customer_name ?? "Walking Customer"} ·{" "}
                  {detail.sale.cashier_name ?? "—"}
                  {detail.sale.branch_name ? ` · ${detail.sale.branch_name}` : ""} ·{" "}
                  {detail.row.payment_label}
                </p>
              </div>
              <button
                type="button"
                className={btnGhostCls}
                onClick={() => setDetail(null)}
                aria-label="Close bill details"
              >
                ✕
              </button>
            </div>
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={reportTheadCls}>
                  <tr>
                    <th className={reportThCls}>Item</th>
                    <th className={reportThNumCls}>Qty</th>
                    <th className={reportThNumCls}>Price</th>
                    <th className={reportThNumCls}>Discount</th>
                    <th className={reportThNumCls}>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.sale.items.map((i) => (
                    <tr key={i.id} className={`border-t border-line ${trCls}`}>
                      <td className={`${tdCls} font-medium text-ink`}>{i.product_name}</td>
                      <td className={tdNumCls}>
                        {i.qty}{i.unit_name ? ` ${i.unit_name}` : ""}
                      </td>
                      <td className={tdNumCls}>{formatPaisa(Number(i.unit_price_paisa))}</td>
                      <td className={tdNumCls}>
                        {formatPaisa(Number(i.discount_paisa) + Number(i.scheme_discount_paisa ?? 0))}
                      </td>
                      <td className={tdNumCls}>{formatPaisa(Number(i.line_total_paisa))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-2 text-sm md:grid-cols-4">
              <p className="text-muted">Net Sale<br /><span className="font-semibold text-ink">{formatPaisa(detail.row.net_sale_paisa)}</span></p>
              <p className="text-muted">COGS<br /><span className="font-semibold text-ink">{formatPaisa(detail.row.net_cogs_paisa)}</span></p>
              <p className="text-muted">Gross Profit<br /><span className={profitCls(detail.row.gross_profit_paisa)}>{formatPaisa(detail.row.gross_profit_paisa)}</span></p>
              <p className="text-muted">Margin<br /><span className={profitCls(detail.row.gross_profit_paisa)}>{detail.row.margin_percent === null ? "—" : `${detail.row.margin_percent}%`}</span></p>
            </div>
          </div>
        </div>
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
  // Premium filter (owner Dec 7): a specific customer — the server
  // returns just that customer's visits and spend.
  const [customer, setCustomer] = useState<PickerOption | null>(null);
  // Nimbus filter (owner Dec 7, 2026): one department.
  const [department, setDepartment] = useState<string>("all");
  const departments = useRetailDepartments();
  const [generation, setGeneration] = useState(0);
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
        const query = new URLSearchParams({ from: range.from, to: range.to });
        if (customer) query.set("customer_id", customer.id);
        if (department !== "all") query.set("department", department);
        const res = await apiGet<{
          business_name: string | null;
          customers: CustomerSalesRow[];
          totals: {
            customers: number; visits: number; total_spent_paisa: number; avg_bill_paisa: number;
          };
        }>(`/api/retail/reports/customer-sales?${query.toString()}`);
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
  }, [range, customer, department, generation]);

  const rowsPaging = usePagedRows(report?.customers ?? []);
  return (
    <Card title="Customer Sales / Visit Analysis (H)">
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Top customers by spend: how many bills each customer made (one bill is one visit), how
        much they spent net of returns, the average bill, and the first and last visit in the
        range. Bills with no customer attached are one &ldquo;Walking Customer&rdquo; row, so the
        totals tie to the completed sales in the range.
      </p>
      <NimbusReportFilter
        title="Filter customer sales"
        range={range}
        onRangeChange={setRange}
        customer={{ value: customer, onPick: setCustomer, onClear: () => setCustomer(null) }}
        department={{ value: department, onChange: setDepartment }}
        onGenerate={() => setGeneration((g) => g + 1)}
        hasActiveFilters={customer !== null || department !== "all"}
        onClear={() => {
          setCustomer(null);
          setDepartment("all");
        }}
        resultText={report ? `${report.customers.length} ${report.customers.length === 1 ? "customer" : "customers"}` : undefined}
        activeChips={[
          ...(customer
            ? [{ key: "customer", label: `Customer: ${customer.label}`, onRemove: () => setCustomer(null) }]
            : []),
          ...(department === "all"
            ? []
            : [{ key: "department", label: `Department: ${department === "general" ? "General (no department)" : departments?.find((d) => d.id === department)?.label ?? department}`, onRemove: () => setDepartment("all") }]),
        ]}
        exportBase="/api/retail/exports/customer-sales"
        exportQuery={`from=${range.from}&to=${range.to}${customer ? `&customer_id=${customer.id}` : ""}${department !== "all" ? `&department=${department}` : ""}`}
      />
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
                <thead className={reportTheadCls}>
                  <tr>
                    <th className={reportThCls}>Customer</th>
                    <th className={reportThNumCls}>Visits (Bills)</th>
                    <th className={reportThNumCls}>Total Spent</th>
                    <th className={reportThNumCls}>Avg Bill</th>
                    <th className={reportThCls}>First Visit</th>
                    <th className={reportThCls}>Last Visit</th>
                  </tr>
                </thead>
                <tbody>
                  {rowsPaging.paged.map((c) => (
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
                  <tr className={reportTotalsRowCls}>
                    <td className={tdCls}>Total ({report.totals.customers} customer{report.totals.customers === 1 ? "" : "s"})</td>
                    <td className={tdNumCls}>{report.totals.visits}</td>
                    <td className={tdNumCls}>{formatPaisa(report.totals.total_spent_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(report.totals.avg_bill_paisa)}</td>
                    <td className={tdCls} />
                    <td className={tdCls} />
                  </tr>
                </tfoot>
              </table>
            {rowsPaging.pager}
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
  // Nimbus filter (owner Dec 7, 2026): one department.
  const [department, setDepartment] = useState<string>("all");
  const [query, setQuery] = useState("");
  const departments = useRetailDepartments();
  const [generation, setGeneration] = useState(0);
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
        const query = new URLSearchParams({ from: range.from, to: range.to });
        if (department !== "all") query.set("department", department);
        const res = await apiGet<{
          business_name: string | null;
          salespersons: SalespersonSalesRow[];
          totals: {
            salespersons: number; bills: number; lines: number; qty: number;
            gross_paisa: number; discount_paisa: number; net_paisa: number;
          };
        }>(`/api/retail/reports/salesperson-sales?${query.toString()}`);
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
  }, [range, department, generation]);

  const visibleSalespersons = (report?.salespersons ?? []).filter((x) => matchesQuery([x.salesperson_name, x.salesperson_code], query));
  const totals = query.trim()
    ? {
        bills: visibleSalespersons.reduce((sum, x) => sum + x.bills, 0),
        lines: visibleSalespersons.reduce((sum, x) => sum + x.lines, 0),
        qty: visibleSalespersons.reduce((sum, x) => sum + x.qty, 0),
        gross_paisa: visibleSalespersons.reduce((sum, x) => sum + x.gross_paisa, 0),
        discount_paisa: visibleSalespersons.reduce((sum, x) => sum + x.discount_paisa, 0),
        net_paisa: visibleSalespersons.reduce((sum, x) => sum + x.net_paisa, 0),
      }
    : report?.totals;
  const rowsPaging = usePagedRows(visibleSalespersons);
  return (
    <Card title="Sales by Salesperson (C-11)">
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Who sold what: per salesperson, the bills they sold on, the lines and quantity, and
        gross, line discount and net. A line belongs to its own salesperson (the SP Code
        column) when it has one, otherwise to the bill&apos;s salesperson; lines with
        neither are one &ldquo;No salesperson&rdquo; row. Gross is the line total plus its
        line discount — bill-level discount and tax are not spread across salespersons. A
        bill split between two salespersons counts once in each row.
      </p>
      <NimbusReportFilter
        title="Filter"
        range={range}
        onRangeChange={setRange}
        department={{ value: department, onChange: setDepartment }}
        onGenerate={() => setGeneration((g) => g + 1)}
        hasActiveFilters={department !== "all" || query.trim() !== ""}
        onClear={() => setDepartment("all")}
        resultText={report ? `${report.salespersons.length} ${report.salespersons.length === 1 ? "salesperson" : "salespersons"}` : undefined}
        activeChips={
          department === "all"
            ? []
            : [{ key: "department", label: `Department: ${department === "general" ? "General (no department)" : departments?.find((d) => d.id === department)?.label ?? department}`, onRemove: () => setDepartment("all") }]
        }
        exportBase="/api/retail/exports/salesperson-sales"
        exportQuery={`from=${range.from}&to=${range.to}${department !== "all" ? `&department=${department}` : ""}${query.trim() ? `&q=${encodeURIComponent(query.trim())}` : ""}`}
        extra={<ReportSearchField label="Search salesperson" value={query} onChange={setQuery} placeholder="Name or SP code" />}
      />
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading sales by salesperson…</p>}
      {report && (
        <>
          <p className="mb-3 text-sm font-semibold text-ink">
            {report.business_name ?? "Sales by Salesperson"} — {range.from} to {range.to}
          </p>
          {visibleSalespersons.length === 0 ? (
            <EmptyNote>No completed sales in this range.</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={reportTheadCls}>
                  <tr>
                    <th className={reportThCls}>SP Code</th>
                    <th className={reportThCls}>Salesperson</th>
                    <th className={reportThNumCls}>Bills</th>
                    <th className={reportThNumCls}>Lines</th>
                    <th className={reportThNumCls}>Qty Sold</th>
                    <th className={reportThNumCls}>Gross</th>
                    <th className={reportThNumCls}>Discount</th>
                    <th className={reportThNumCls}>Net</th>
                  </tr>
                </thead>
                <tbody>
                  {rowsPaging.paged.map((s) => (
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
                  <tr className={reportTotalsRowCls}>
                    <td className={tdCls} />
                    <td className={tdCls}>Total ({totals!.bills} bill{totals!.bills === 1 ? "" : "s"})</td>
                    <td className={tdNumCls}>{totals!.bills}</td>
                    <td className={tdNumCls}>{totals!.lines}</td>
                    <td className={tdNumCls}>{totals!.qty}</td>
                    <td className={tdNumCls}>{formatPaisa(totals!.gross_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(totals!.discount_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(totals!.net_paisa)}</td>
                  </tr>
                </tfoot>
              </table>
            {rowsPaging.pager}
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
  const [query, setQuery] = useState("");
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
    if (query.trim()) params.set("q", query.trim());
    return params.toString();
  })();
  const visibleRows = (report?.rows ?? []).filter((r) =>
    matchesQuery([r.action, r.actor_name, r.entity_type, formatAuditDetails(r.details)], query),
  );

  return (
    <Card title="Audit Trail (B)">
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        The append-only record of sensitive actions for this shop — logins, discounts, voids,
        price changes, settings changes — newest first. Filter by action or by the person who
        did it. The list shows the latest 500 matching rows.
      </p>
      <PremiumFilterBar defaultCollapsed title="Filter" hasActiveFilters={query.trim() !== "" || actionFilter !== "" || actorFilter !== ""}>
        <FilterDateRange range={range} onChange={setRange} />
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
        <ReportSearchField label="Search audit" value={query} onChange={setQuery} placeholder="Action, person or detail" />
        <ExportButtons base="/api/retail/exports/audit-trail" query={exportQuery} />
      </PremiumFilterBar>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading audit trail…</p>}
      {report && (
        <>
          <p className="mb-3 text-sm font-semibold text-ink">
            {report.business_name ?? "Audit Trail"} — {range.from} to {range.to}
          </p>
          <p className="mb-3 text-sm text-muted">
            Showing {visibleRows.length} of {report.total} matching rows (latest first).
          </p>
          {visibleRows.length === 0 ? (
            <EmptyNote>No audit entries in this range.</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={reportTheadCls}>
                  <tr>
                    <th className={reportThCls}>Date / Time</th>
                    <th className={reportThCls}>Actor</th>
                    <th className={reportThCls}>Action</th>
                    <th className={reportThCls}>Entity</th>
                    <th className={reportThCls}>Details</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map((r) => (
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

// ---------------------------------------------------------------------------
// B — Deleted / Edited Bill Audit (owner Dec 9, 2026 "han bna do",
// Nimbus copy 4/5): every voided, deleted, edited or
// return-adjusted bill — who changed it, when, before → after
// amount, difference and reason. Bills are never edited or
// deleted after completion here; void (PIN + reason) and line
// return are the only changes, and both land in this report.
// ---------------------------------------------------------------------------

interface BillAuditUiRow {
  id: string;
  type: "voided" | "return_adjusted" | "deleted" | "edited";
  sale_id: string | null;
  bill_ref: string;
  bill_at: string | null;
  changed_at: string;
  cashier_name: string | null;
  actor_name: string | null;
  approver_name: string | null;
  branch_name: string | null;
  customer_name: string | null;
  items_count: number | null;
  before_paisa: number | null;
  after_paisa: number | null;
  difference_paisa: number | null;
  reason: string | null;
  change_summary: string;
  payment_label: string | null;
  return_no: string | null;
}

const BILL_AUDIT_TYPE_UI: Record<BillAuditUiRow["type"], { label: string; cls: string }> = {
  voided: { label: "Voided", cls: "bg-red-100 text-red-800" },
  return_adjusted: { label: "Return-adjusted", cls: "bg-amber-100 text-amber-800" },
  deleted: { label: "Deleted", cls: "bg-red-200 text-red-900" },
  edited: { label: "Edited", cls: "bg-sky-100 text-sky-800" },
};

function BillAuditSection() {
  const [range, setRange] = useState(karachiMonthRangeDefaults);
  const [cashier, setCashier] = useState<string>("all");
  const [actor, setActor] = useState<string>("all");
  const [type, setType] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [generation, setGeneration] = useState(0);
  const [branch, setBranchState] = useState<string>(() => {
    if (typeof window === "undefined") return "all";
    const url = new URLSearchParams(window.location.search).get("branch");
    return url ?? readStoredRetailBranch() ?? "all";
  });
  const setBranch = useCallback((next: string) => {
    setBranchState(next);
    writeRetailBranchSelection(next);
  }, []);
  const branchLock = useBranchLock();
  useEffect(() => {
    if (branchLock.ready && !branchLock.canSwitch && branchLock.boundBranchId) {
      setBranchState(branchLock.boundBranchId);
    }
  }, [branchLock.ready, branchLock.canSwitch, branchLock.boundBranchId]);
  useEffect(() => {
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (typeof detail === "string" && detail !== "") setBranchState(detail);
    };
    window.addEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
  }, []);

  const [report, setReport] = useState<{
    business_name: string | null;
    branches: { id: string; name: string }[];
    branch_filter: string;
    rows: BillAuditUiRow[];
    totals: {
      rows: number; voided_count: number; voided_paisa: number;
      return_count: number; return_paisa: number;
      deleted_count: number; deleted_paisa: number;
      edited_count: number; edited_difference_paisa: number;
      removed_paisa: number;
    };
    total_rows: number;
    page: number;
    page_size: number;
    cashiers: { id: string; name: string }[];
    actors: { id: string; name: string }[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<{ row: BillAuditUiRow; sale: BillProfitDetail | null } | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);

  const queryString = useCallback(
    (withPage: boolean) => {
      const query = new URLSearchParams({ from: range.from, to: range.to });
      if (branch !== "all") query.set("branch", branch);
      if (cashier !== "all") query.set("cashier_id", cashier);
      if (actor !== "all") query.set("actor_id", actor);
      if (type !== "all") query.set("type", type);
      if (search.trim()) query.set("q", search.trim());
      if (withPage) {
        query.set("page", String(page));
        query.set("page_size", "50");
      }
      return query.toString();
    },
    [range, branch, cashier, actor, type, search, page],
  );

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<NonNullable<typeof report>>(
          `/api/retail/reports/bill-audit?${queryString(true)}`,
        );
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
  }, [queryString, generation]);

  useEffect(() => {
    setPage(1);
  }, [range, branch, cashier, actor, type, search]);

  const openBill = async (row: BillAuditUiRow) => {
    if (!row.sale_id) {
      setDetail({ row, sale: null });
      return;
    }
    try {
      const res = await apiGet<{ sale: BillProfitDetail }>(
        `/api/retail/sales/${row.sale_id}`,
      );
      setDetail({ row, sale: res.sale });
      setDetailError(null);
    } catch (e) {
      setDetailError((e as Error).message);
    }
  };

  const money = (paisa: number | null) => (paisa === null ? "—" : formatPaisa(paisa));
  const diff = (r: BillAuditUiRow) => {
    if (r.difference_paisa === null) return "—";
    if (r.difference_paisa === 0) return formatPaisa(0);
    return `${r.difference_paisa > 0 ? "+" : "−"}${formatPaisa(Math.abs(r.difference_paisa))}`;
  };
  const hasActiveFilters =
    cashier !== "all" || actor !== "all" || type !== "all" ||
    search.trim() !== "" || branch !== "all";
  const totalPages = report ? Math.max(1, Math.ceil(report.total_rows / report.page_size)) : 1;

  return (
    <Card title="Deleted / Edited Bill Audit (B)">
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Every bill that was voided, deleted, edited or adjusted by a return — who made
        the bill, who changed it and when, the amount before and after, and the reason.
        A completed bill is never edited or deleted here: a wrong bill is voided with a
        supervisor password and reason, or items are returned with a reason — so every change
        stays on record. Click a row to see the bill.
      </p>
      <NimbusReportFilter
        title="Filter bill changes"
        range={range}
        onRangeChange={setRange}
        branch={
          report && report.branches.length > 1 && branchLock.canSwitch
            ? {
                value: branch,
                onChange: setBranch,
                options: [
                  { value: "all", label: "All branches" },
                  ...report.branches.map((b) => ({ value: b.id, label: b.name })),
                ],
              }
            : undefined
        }
        onGenerate={() => setGeneration((g) => g + 1)}
        hasActiveFilters={hasActiveFilters}
        onClear={() => {
          setCashier("all");
          setActor("all");
          setType("all");
          setSearch("");
        }}
        resultText={
          report
            ? `${report.total_rows} ${report.total_rows === 1 ? "change" : "changes"}`
            : undefined
        }
        activeChips={[
          ...(search.trim() ? [{ key: "q", label: `Search: ${search.trim()}`, onRemove: () => setSearch("") }] : []),
          ...(type !== "all" ? [{ key: "type", label: `Type: ${BILL_AUDIT_TYPE_UI[type as BillAuditUiRow["type"]]?.label ?? type}`, onRemove: () => setType("all") }] : []),
        ]}
        exportBase="/api/retail/exports/bill-audit"
        exportQuery={queryString(false)}
        extra={
          <>
            <label className="text-sm text-muted">
              Search Bill / Customer
              <input
                className={inputCls}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Bill no., customer or return no."
              />
            </label>
            <label className="text-sm text-muted">
              Type
              <select className={inputCls} value={type} onChange={(e) => setType(e.target.value)}>
                <option value="all">All types</option>
                <option value="voided">Voided</option>
                <option value="return_adjusted">Return-adjusted</option>
                <option value="deleted">Deleted</option>
                <option value="edited">Edited</option>
              </select>
            </label>
            <label className="text-sm text-muted">
              Cashier (made the bill)
              <select className={inputCls} value={cashier} onChange={(e) => setCashier(e.target.value)}>
                <option value="all">All cashiers</option>
                {(report?.cashiers ?? []).map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </label>
            <label className="text-sm text-muted">
              Changed By
              <select className={inputCls} value={actor} onChange={(e) => setActor(e.target.value)}>
                <option value="all">Everyone</option>
                {(report?.actors ?? []).map((a) => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </select>
            </label>
          </>
        }
      />
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      <ErrorBox error={detailError} onDismiss={() => setDetailError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading bill audit…</p>}
      {report && (
        <>
          <p className="mb-3 text-sm font-semibold text-ink">
            {report.business_name ?? "Deleted / Edited Bill Audit"} — {range.from} to {range.to}
            {report.branches.length > 1
              ? ` — ${report.branch_filter === "all" ? "all branches" : (report.branches.find((b) => b.id === report.branch_filter)?.name ?? "")}`
              : ""}
          </p>
          <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-5">
            <StatCard label="Bill Changes" value={String(report.totals.rows)} sub="In this range and filters" icon={<span aria-hidden>#</span>} />
            <StatCard label="Voided" value={formatPaisa(report.totals.voided_paisa)} sub={`${report.totals.voided_count} ${report.totals.voided_count === 1 ? "bill" : "bills"} voided`} icon={<span aria-hidden>✕</span>} />
            <StatCard label="Return-adjusted" value={formatPaisa(report.totals.return_paisa)} sub={`${report.totals.return_count} ${report.totals.return_count === 1 ? "return" : "returns"}`} icon={<span aria-hidden>↩</span>} />
            <StatCard label="Deleted / Edited" value={`${report.totals.deleted_count} / ${report.totals.edited_count}`} sub="Bills cannot be edited or deleted" icon={<span aria-hidden>✎</span>} />
            <StatCard label="Stopped Counting" value={formatPaisa(report.totals.removed_paisa)} sub="Voided + returned + deleted" icon={<span aria-hidden>Rs</span>} />
          </div>
          {report.rows.length === 0 ? (
            <EmptyNote>
              No bill was voided, deleted, edited or return-adjusted in this range with these filters.
            </EmptyNote>
          ) : (
            <>
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={reportTheadCls}>
                    <tr>
                      <th className={reportThCls}>Bill / Invoice No.</th>
                      <th className={reportThCls}>Type</th>
                      <th className={reportThCls}>Changed</th>
                      <th className={reportThCls}>Bill Made By</th>
                      <th className={reportThCls}>Customer / Branch</th>
                      <th className={reportThNumCls}>Before</th>
                      <th className={reportThNumCls}>After</th>
                      <th className={reportThNumCls}>Difference</th>
                      <th className={reportThCls}>Reason / What Changed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.rows.map((r) => (
                      <tr
                        key={r.id}
                        className={`cursor-pointer border-t border-line ${trCls}`}
                        onClick={() => void openBill(r)}
                        title="Click to see this bill"
                      >
                        <td className={`${tdCls} font-semibold text-ink`}>
                          {r.bill_ref}
                          {r.return_no ? (
                            <span className="block text-xs font-normal text-muted">{r.return_no}</span>
                          ) : null}
                        </td>
                        <td className={tdCls}>
                          <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-bold ${BILL_AUDIT_TYPE_UI[r.type].cls}`}>
                            {BILL_AUDIT_TYPE_UI[r.type].label}
                          </span>
                          {r.payment_label ? (
                            <span className="block text-xs text-muted">{r.payment_label}</span>
                          ) : null}
                        </td>
                        <td className={tdCls}>
                          {billProfitDateTime(r.changed_at)}
                          <span className="block text-xs text-muted">
                            by {r.actor_name ?? "Not recorded"}
                            {r.approver_name ? ` · approved by ${r.approver_name}` : ""}
                          </span>
                        </td>
                        <td className={tdCls}>
                          {r.cashier_name ?? "—"}
                          <span className="block text-xs text-muted">
                            {r.bill_at ? billProfitDateTime(r.bill_at) : "—"}
                            {r.items_count !== null ? ` · ${r.items_count} items` : ""}
                          </span>
                        </td>
                        <td className={tdCls}>
                          {r.customer_name ?? "Walking Customer"}
                          <span className="block text-xs text-muted">{r.branch_name ?? "—"}</span>
                        </td>
                        <td className={tdNumCls}>{money(r.before_paisa)}</td>
                        <td className={`${tdNumCls} font-semibold text-ink`}>{money(r.after_paisa)}</td>
                        <td className={`${tdNumCls} font-bold ${r.difference_paisa !== null && r.difference_paisa < 0 ? "text-red-600" : "text-emerald-700"}`}>
                          {diff(r)}
                        </td>
                        <td className={tdCls}>
                          {r.reason ? <span className="font-medium text-ink">{r.reason}</span> : "—"}
                          <span className="block text-xs text-muted">{r.change_summary}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className={reportTotalsRowCls}>
                      <td className={tdCls} colSpan={5}>
                        Total — {report.totals.rows} {report.totals.rows === 1 ? "change" : "changes"}
                        {" "}({report.totals.voided_count} voided, {report.totals.return_count} return-adjusted
                        {report.totals.deleted_count > 0 ? `, ${report.totals.deleted_count} deleted` : ""}
                        {report.totals.edited_count > 0 ? `, ${report.totals.edited_count} edited` : ""})
                      </td>
                      <td className={tdNumCls} />
                      <td className={tdNumCls} />
                      <td className={`${tdNumCls} text-red-600`}>
                        {report.totals.removed_paisa > 0 ? `−${formatPaisa(report.totals.removed_paisa)}` : formatPaisa(0)}
                      </td>
                      <td className={tdCls} />
                    </tr>
                  </tfoot>
                </table>
              </div>
              {totalPages > 1 && (
                <div className="mt-3 flex items-center gap-3 text-sm">
                  <button
                    type="button"
                    className={btnGhostCls}
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                  >
                    ← Previous
                  </button>
                  <span className="text-muted">
                    Page {report.page} of {totalPages} — totals cover all {report.total_rows} changes
                  </span>
                  <button
                    type="button"
                    className={btnGhostCls}
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  >
                    Next →
                  </button>
                </div>
              )}
            </>
          )}
        </>
      )}
      {detail && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Bill ${detail.row.bill_ref} audit details`}
          onClick={() => setDetail(null)}
        >
          <div
            className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-surface p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-start justify-between gap-3">
              <div>
                <p className="text-base font-bold text-ink">
                  Bill {detail.row.bill_ref} — {BILL_AUDIT_TYPE_UI[detail.row.type].label}
                </p>
                <p className="text-sm text-muted">
                  Changed {billProfitDateTime(detail.row.changed_at)} by{" "}
                  {detail.row.actor_name ?? "Not recorded"}
                  {detail.row.approver_name ? ` · approved by ${detail.row.approver_name}` : ""}
                  {" · "}made by {detail.row.cashier_name ?? "—"}
                  {detail.row.bill_at ? ` on ${billProfitDateTime(detail.row.bill_at)}` : ""}
                </p>
              </div>
              <button
                type="button"
                className={btnGhostCls}
                onClick={() => setDetail(null)}
                aria-label="Close bill audit details"
              >
                ✕
              </button>
            </div>
            <div className="mb-4 grid grid-cols-2 gap-2 text-sm md:grid-cols-4">
              <p className="text-muted">Before<br /><span className="font-semibold text-ink">{money(detail.row.before_paisa)}</span></p>
              <p className="text-muted">After<br /><span className="font-semibold text-ink">{money(detail.row.after_paisa)}</span></p>
              <p className="text-muted">Difference<br /><span className="font-semibold text-ink">{diff(detail.row)}</span></p>
              <p className="text-muted">Customer<br /><span className="font-semibold text-ink">{detail.row.customer_name ?? "Walking Customer"}</span></p>
            </div>
            <p className="mb-1 text-sm text-muted">
              Reason: <span className="font-medium text-ink">{detail.row.reason ?? "—"}</span>
            </p>
            <p className="mb-4 text-sm text-muted">{detail.row.change_summary}</p>
            {detail.sale ? (
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={reportTheadCls}>
                    <tr>
                      <th className={reportThCls}>Item</th>
                      <th className={reportThNumCls}>Qty</th>
                      <th className={reportThNumCls}>Price</th>
                      <th className={reportThNumCls}>Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.sale.items.map((i) => (
                      <tr key={i.id} className={`border-t border-line ${trCls}`}>
                        <td className={`${tdCls} font-medium text-ink`}>{i.product_name}</td>
                        <td className={tdNumCls}>{i.qty}{i.unit_name ? ` ${i.unit_name}` : ""}</td>
                        <td className={tdNumCls}>{formatPaisa(Number(i.unit_price_paisa))}</td>
                        <td className={tdNumCls}>{formatPaisa(Number(i.line_total_paisa))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyNote>
                This bill no longer exists in sales — the audit snapshot above is its record.
              </EmptyNote>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// B — Price Change History (owner Dec 8, 2026): when an item's price
// changed, who changed it, old vs new side by side. Built on the
// audit_log — product form edits, bulk price updates, batch cost
// edits and markdowns all land here, newest first. Deep-linkable
// with ?product_id=<id> (the product detail panel links here).
// ---------------------------------------------------------------------------

const PRICE_HISTORY_SOURCES: { slug: PriceHistorySourceSlug; label: string }[] = [
  { slug: "product-form", label: "Product form" },
  { slug: "bulk", label: "Bulk prices" },
  { slug: "batch-cost", label: "Batch cost" },
  { slug: "markdown", label: "Markdown" },
];

function PriceChangeHistorySection() {
  const searchParams = useSearchParams();
  const [range, setRange] = useState(karachiMonthRangeDefaults);
  const [item, setItem] = useState<PickerOption | null>(null);
  const [sourceFilter, setSourceFilter] = useState("");
  const [actorFilter, setActorFilter] = useState("");
  const productSearch = useRetailProductSearch();
  const [report, setReport] = useState<{
    business_name: string | null;
    rows: PriceHistoryRow[];
    total: number;
    capped: boolean;
    actors: { id: string; name: string }[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  // ?product_id= deep link (product detail panel): resolve the label
  // with one product read (speed round 2 — no catalog download).
  const productIdParam = searchParams.get("product_id");
  useEffect(() => {
    if (!productIdParam || item) return;
    let live = true;
    apiGet<{ product: { id: string; name: string; sku: string } }>(
      `/api/retail/products/${productIdParam}`,
    )
      .then((d) => {
        if (live && d.product) {
          setItem({ id: d.product.id, label: d.product.name, sub: d.product.sku });
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [productIdParam, item]);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const params = new URLSearchParams({ from: range.from, to: range.to });
        if (item) params.set("product_id", item.id);
        if (sourceFilter) params.set("source", sourceFilter);
        if (actorFilter) params.set("actor", actorFilter);
        const res = await apiGet<{
          business_name: string | null;
          rows: PriceHistoryRow[];
          total: number;
          capped: boolean;
          actors: { id: string; name: string }[];
        }>(`/api/retail/reports/price-change-history?${params.toString()}`);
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
  }, [range, item, sourceFilter, actorFilter]);

  const exportQuery = (() => {
    const params = new URLSearchParams({ from: range.from, to: range.to });
    if (item) params.set("product_id", item.id);
    if (sourceFilter) params.set("source", sourceFilter);
    if (actorFilter) params.set("actor", actorFilter);
    return params.toString();
  })();

  const money = (paisa: number | null) => (paisa === null ? "—" : formatPaisa(paisa));
  const delta = (r: PriceHistoryRow) => {
    if (r.old_paisa === null || r.new_paisa === null) return "—";
    const d = r.new_paisa - r.old_paisa;
    if (d === 0) return "Rs 0.00";
    return `${d > 0 ? "+" : "−"}${formatPaisa(Math.abs(d))}`;
  };

  return (
    <Card title="Price Change History (B)">
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Every price change for this shop — when it changed, who changed it, old price vs new
        price side by side. Product form edits, bulk price updates, batch cost edits and
        markdowns all land here, newest first.
      </p>
      <PremiumFilterBar defaultCollapsed
        title="Filter price changes"
        hasActiveFilters={item !== null || sourceFilter !== "" || actorFilter !== ""}
        onClear={() => {
          setItem(null);
          setSourceFilter("");
          setActorFilter("");
        }}
        resultText={report ? `${report.rows.length} ${report.rows.length === 1 ? "change" : "changes"}` : undefined}
        activeChips={[
          ...(item ? [{ key: "item", label: `Item: ${item.label}`, onRemove: () => setItem(null) }] : []),
          ...(sourceFilter
            ? [{
                key: "source",
                label: `Source: ${PRICE_HISTORY_SOURCES.find((s) => s.slug === sourceFilter)?.label ?? sourceFilter}`,
                onRemove: () => setSourceFilter(""),
              }]
            : []),
          ...(actorFilter
            ? [{
                key: "actor",
                label: `Changed by: ${report?.actors.find((a) => a.id === actorFilter)?.name ?? actorFilter}`,
                onRemove: () => setActorFilter(""),
              }]
            : []),
        ]}
      >
        <FilterDateRange range={range} onChange={setRange} />
        <FilterPicker
          label="Item"
          placeholder="Type code, name or SKU — or press F1"
          options={null} searchOptions={productSearch}
          value={item}
          onPick={setItem}
          onClear={() => setItem(null)}
          f1Opens
        />
        <label className="text-sm text-muted">
          Source
          <select className={inputCls} value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value)}>
            <option value="">All sources</option>
            {PRICE_HISTORY_SOURCES.map((s) => (
              <option key={s.slug} value={s.slug}>{s.label}</option>
            ))}
          </select>
        </label>
        <label className="text-sm text-muted">
          Changed by
          <select className={inputCls} value={actorFilter} onChange={(e) => setActorFilter(e.target.value)}>
            <option value="">Everyone</option>
            {(report?.actors ?? []).map((a) => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
          </select>
        </label>
        <ExportButtons base="/api/retail/exports/price-change-history" query={exportQuery} />
      </PremiumFilterBar>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading price changes…</p>}
      {report && (
        <>
          <p className="mb-3 text-sm font-semibold text-ink">
            {report.business_name ?? "Price Change History"} — {range.from} to {range.to}
          </p>
          <p className="mb-3 text-sm text-muted">
            Showing {report.rows.length} of {report.total} changes (latest first
            {report.capped ? ", capped at 500 — narrow the dates or pick an item to see more" : ""}).
          </p>
          {report.rows.length === 0 ? (
            <EmptyNote>No price changes in this range.</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={reportTheadCls}>
                  <tr>
                    <th className={reportThCls}>Date / Time</th>
                    <th className={reportThCls}>Item</th>
                    <th className={reportThCls}>Change</th>
                    <th className={reportThNumCls}>Old Price</th>
                    <th className={reportThNumCls}>New Price</th>
                    <th className={reportThNumCls}>Change</th>
                    <th className={reportThCls}>Changed By</th>
                  </tr>
                </thead>
                <tbody>
                  {report.rows.map((r) => (
                    <tr key={r.id} className={`border-t border-line ${trCls}`}>
                      <td className={tdCls}>{new Date(r.at).toLocaleString("en-GB", { timeZone: "Asia/Karachi" })}</td>
                      <td className={`${tdCls} font-medium text-ink`}>
                        {r.name}
                        <span className="block text-xs font-normal text-muted">{r.sku}{r.batch_no ? ` · Batch ${r.batch_no}` : ""}</span>
                      </td>
                      <td className={tdCls}>
                        {r.field === "markdown" && r.old_percent !== null && r.new_percent !== null
                          ? `Markdown ${r.old_percent}% → ${r.new_percent}%`
                          : PRICE_HISTORY_FIELD_LABELS[r.field]}
                        <span className="block text-xs font-normal text-muted">{r.source}</span>
                      </td>
                      <td className={tdNumCls}>{money(r.old_paisa)}</td>
                      <td className={`${tdNumCls} font-semibold text-ink`}>{money(r.new_paisa)}</td>
                      <td className={tdNumCls}>{delta(r)}</td>
                      <td className={tdCls}>{r.actor_name ?? "System"}</td>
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
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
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
              className={`px-3 py-2 text-sm font-bold ${kind === k ? "bg-[#414b58] text-white" : "text-muted hover:text-ink"}`}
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
  // Dead-stock working list (owner Dec 8): idle threshold, category
  // chips, name/SKU search and paging. deadDays starts null so the
  // first load uses the tenant setting; the select then drives it.
  const [deadDays, setDeadDays] = useState<number | null>(null);
  const [category, setCategory] = useState("");
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [page, setPage] = useState(1);
  const [refreshTick, setRefreshTick] = useState(0);
  // Last-sold date range (optional, inclusive).
  const [lastSoldFrom, setLastSoldFrom] = useState("");
  const [lastSoldTo, setLastSoldTo] = useState("");
  // Branch scope follows the header switcher (owner) / own branch
  // (staff — the server enforces the same lock).
  const [branch, setBranch] = useState<string>(() => readStoredRetailBranch() ?? "all");
  // Per-day average window (owner Dec 14, 2026): 7 / 30 / 90 days.
  const [windowDays, setWindowDays] = useState(30);
  const branchLock = useBranchLock();
  useEffect(() => {
    if (branchLock.ready && !branchLock.canSwitch && branchLock.boundBranchId) {
      setBranch(branchLock.boundBranchId);
    }
  }, [branchLock.ready, branchLock.canSwitch, branchLock.boundBranchId]);
  useEffect(() => {
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (typeof detail === "string" && detail !== "") {
        setBranch(detail);
        setPage(1);
      }
    };
    window.addEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQuery(query);
      setPage(1);
    }, 400);
    return () => clearTimeout(t);
  }, [query]);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const params = new URLSearchParams({ page: String(page) });
        if (deadDays !== null) params.set("dead_days", String(deadDays));
        if (category !== "") params.set("category", category);
        if (debouncedQuery.trim() !== "") params.set("q", debouncedQuery.trim());
        if (lastSoldFrom !== "") params.set("from", lastSoldFrom);
        if (lastSoldTo !== "") params.set("to", lastSoldTo);
        if (branch !== "all") params.set("branch", branch);
        params.set("window_days", String(windowDays));
        const res = await apiGet<{ report: Report }>(
          `/api/retail/reports/stock-health?${params.toString()}`,
        );
        if (live) {
          setReport(res.report);
          if (deadDays === null) setDeadDays(res.report.settings.retail_dead_stock_days);
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => { live = false; };
  }, [deadDays, category, debouncedQuery, page, refreshTick, lastSoldFrom, lastSoldTo, branch, windowDays]);

  const settingDays = report?.settings.retail_dead_stock_days ?? 90;
  const effectiveDeadDays = deadDays ?? settingDays;
  const leadDays = report?.settings.retail_forecast_lead_days ?? 7;
  const ageingValue = report?.ageing.reduce((s, b) => s + b.value_paisa, 0) ?? 0;
  const deadTotal = report?.dead_stock_total ?? report?.dead_stock.length ?? 0;
  const deadValue = report?.dead_stock_value_paisa
    ?? report?.dead_stock.reduce((s, d) => s + d.stock_value_paisa, 0) ?? 0;
  // Stat-card figures ignore the category filter (they describe
  // the whole dead set for the chosen threshold + search).
  const deadStatTotal = report?.dead_stock_total_all ?? deadTotal;
  const deadStatValue = report?.dead_stock_value_all_paisa ?? deadValue;
  // "All" chip total = the dead set before the category filter
  // (threshold + search still apply — it is the sum of the chips).
  const deadAllTotal = (report?.category_counts ?? []).reduce((s, c) => s + c.count, 0);
  const totalPages = Math.max(1, Math.ceil(deadTotal / 100));
  const dayOptions = [...new Set([settingDays, 30, 90, 180])].sort((a, b) => a - b);
  const dayLabel = (d: number) =>
    d === 30 ? "1 month" : d === 90 ? "3 months" : d === 180 ? "6 months" : `${d} days`;
  const exportQuery = (() => {
    const params = new URLSearchParams();
    params.set("dead_days", String(effectiveDeadDays));
    if (category !== "") params.set("category", category);
    if (debouncedQuery.trim() !== "") params.set("q", debouncedQuery.trim());
    if (lastSoldFrom !== "") params.set("from", lastSoldFrom);
    if (lastSoldTo !== "") params.set("to", lastSoldTo);
    if (branch !== "all") params.set("branch", branch);
    params.set("window_days", String(windowDays));
    return params.toString();
  })();

  const reorderPaging = usePagedRows(report?.suggested_reorder ?? []);
  return (
    <div className="space-y-6">
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading stock health…</p>}

      {report && (
        <>
          <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
            <StatCard label="Dead Stock Products" value={String(deadStatTotal)} sub={`Stock on hand, no sale in ${effectiveDeadDays} days`} icon={<span aria-hidden>▦</span>} alert={deadStatTotal > 0} />
            <StatCard label="Dead Stock Value" value={formatPaisa(deadStatValue)} sub="Valued at batch cost" icon={<span aria-hidden>Rs</span>} />
            <StatCard label="Ageing Stock Value" value={formatPaisa(ageingValue)} sub="All batches on hand, at cost" icon={<span aria-hidden>◷</span>} />
            <StatCard label="Reorder Suggestions" value={String(report.suggested_reorder.length)} sub={`Lead time ${leadDays} days (setting)`} icon={<span aria-hidden>↻</span>} />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="no-print text-sm text-muted">Full Stock Health report export:</span>
            <ExportButtons base="/api/retail/exports/stock-health" query={exportQuery} />
          </div>

          <Card
            title="Suggested reorder (based on recent sales)"
            collapsible
            summary={`${report.suggested_reorder.length} products`}
            action={<ExportButtons base="/api/retail/exports/stock-health" query={`${exportQuery}&section=reorder`} />}
          >
            <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
              For each product: average daily sales over the selected period, how many days the
              current stock lasts at that rate, and the quantity needed to cover the lead
              time of {leadDays} days. Search one product to print only that product.
            </p>
            <div className="no-print mb-3 grid grid-cols-1 items-end gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <label className="block min-w-0 text-[11px] font-semibold uppercase leading-tight tracking-wide text-faint">
                Average period
                <select className={inputCls} value={windowDays} onChange={(e) => setWindowDays(Number(e.target.value))} aria-label="Average period">
                  <option value={7}>Last 7 days</option>
                  <option value={30}>Last 30 days</option>
                  <option value={90}>Last 90 days</option>
                </select>
              </label>
              <label className="block min-w-0 text-[11px] font-semibold uppercase leading-tight tracking-wide text-faint">
                Search product
                <input className={inputCls} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by product name or SKU" aria-label="Search reorder products" />
              </label>
            </div>
            {report.suggested_reorder.length === 0 ? (
              <EmptyNote>No reorder suggestions. Current stock covers the lead time for every product at its recent sales rate.</EmptyNote>
            ) : (
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={reportTheadCls}>
                    <tr>
                      <th className={reportThCls}>Product</th>
                      <th className={reportThNumCls}>Stock on Hand</th>
                      <th className={reportThNumCls}>Avg Daily Sales ({windowDays}d)</th>
                      <th className={reportThNumCls}>Days of Stock Left</th>
                      <th className={reportThNumCls}>Suggested Reorder Qty</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reorderPaging.paged.map((s) => (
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
              {reorderPaging.pager}
              </div>
            )}
          </Card>

          <Card
            title={`Dead stock — no sale in ${effectiveDeadDays} days`}
            collapsible
            summary={`${deadTotal} products · ${formatPaisa(deadValue)} locked`}
            action={
              <span className="flex flex-wrap items-center gap-2">
                <span className="no-print text-sm text-muted">Print dead stock only:</span>
                <ExportButtons base="/api/retail/exports/stock-health" query={`${exportQuery}&section=dead`} />
              </span>
            }
          >
            <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
              Stock that has not sold for the chosen window. Pick a
              threshold, filter by category, and set a Default Discount
              on a row to clear it — the counter, the product list and
              return refunds all use the same discount at once.
            </p>
            <div className="mb-3 grid grid-cols-1 items-end gap-3 sm:grid-cols-2 xl:grid-cols-5">
              <label className="block min-w-0 text-[11px] font-semibold uppercase leading-tight tracking-wide text-faint">
                No sale in
                <select
                  className={inputCls}
                  value={effectiveDeadDays}
                  onChange={(e) => {
                    setDeadDays(Number(e.target.value));
                    setPage(1);
                  }}
                  aria-label="Dead stock threshold"
                >
                  {dayOptions.map((d) => (
                    <option key={d} value={d}>
                      {dayLabel(d)}{d === settingDays ? " (setting)" : ""}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block min-w-0 text-[11px] font-semibold uppercase leading-tight tracking-wide text-faint xl:col-span-2">
                Search
                <input
                  type="text"
                  className={inputCls}
                  value={query}
                  placeholder="Search by product name or SKU"
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label="Search dead stock products"
                />
              </label>
              <label className="block min-w-0 text-[11px] font-semibold uppercase leading-tight tracking-wide text-faint">
                Last sold from
                <input
                  type="date"
                  className={inputCls}
                  value={lastSoldFrom}
                  onChange={(e) => { setLastSoldFrom(e.target.value); setPage(1); }}
                  aria-label="Dead stock last sold from"
                />
              </label>
              <label className="block min-w-0 text-[11px] font-semibold uppercase leading-tight tracking-wide text-faint">
                Last sold to
                <input
                  type="date"
                  className={inputCls}
                  value={lastSoldTo}
                  onChange={(e) => { setLastSoldTo(e.target.value); setPage(1); }}
                  aria-label="Dead stock last sold to"
                />
              </label>
            </div>
            {(report.category_counts?.length ?? 0) > 0 && (
              <div className="mb-3 flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Filter dead stock by category">
                <button
                  type="button"
                  onClick={() => { setCategory(""); setPage(1); }}
                  className={`shrink-0 rounded-full border px-3 py-1 text-xs font-semibold ${category === "" ? "border-emerald-500 bg-emerald-500/15 text-emerald-300" : "border-line bg-panel text-muted hover:text-ink"}`}
                >
                  All ({deadAllTotal})
                </button>
                {report.category_counts.map((c) => (
                  <button
                    key={c.category ?? "__none__"}
                    type="button"
                    onClick={() => { setCategory(c.category ?? "__none__"); setPage(1); }}
                    className={`shrink-0 rounded-full border px-3 py-1 text-xs font-semibold ${(c.category ?? "__none__") === category ? "border-emerald-500 bg-emerald-500/15 text-emerald-300" : "border-line bg-panel text-muted hover:text-ink"}`}
                  >
                    {c.category ?? "No category"} ({c.count})
                  </button>
                ))}
              </div>
            )}
            {deadTotal === 0 ? (
              <EmptyNote>No dead stock. Every stocked product has sold within the dead-stock window.</EmptyNote>
            ) : report.dead_stock.length === 0 ? (
              <EmptyNote>No products match these filters.</EmptyNote>
            ) : (
              <>
                <p className="no-print mb-3 text-sm text-muted">
                  {deadTotal} dead product{deadTotal === 1 ? "" : "s"} ·{" "}
                  {formatPaisa(deadValue)} locked at batch cost
                  {totalPages > 1 && ` · Page ${page} of ${totalPages}`}
                </p>
                <div className={tableWrapCls}>
                  <table className="w-full text-sm">
                    <thead className={reportTheadCls}>
                      <tr>
                        <th className={reportThCls}>Product</th>
                        <th className={reportThCls}>Category</th>
                        <th className={reportThCls}>Last Sale</th>
                        <th className={reportThNumCls}>Days Since Sale</th>
                        <th className={reportThNumCls}>On Hand</th>
                        <th className={reportThNumCls}>Stock Value</th>
                        <th className={reportThNumCls}>Retail</th>
                        <th className={reportThCls}>Discount</th>
                        <th className={`${reportThCls} no-print`}>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.dead_stock.map((d) => (
                        <tr key={d.product_id} className={`border-t border-line ${trCls}`}>
                          <td className={tdCls}><span className="font-medium text-ink">{d.name}</span> <span className="text-xs text-faint">{d.sku}</span></td>
                          <td className={tdCls}>{d.category ?? "—"}</td>
                          <td className={tdCls}>{d.last_sale_date ?? "Never sold"}</td>
                          <td className={tdNumCls}>{d.days_since_last_sale === null ? "—" : d.days_since_last_sale}</td>
                          <td className={tdNumCls}>{fmtQty(d.stock_qty, d.base_unit)}</td>
                          <td className={tdNumCls}>{formatPaisa(d.stock_value_paisa)}</td>
                          <td className={tdNumCls}>{formatPaisa(d.retail_price_paisa)}</td>
                          <td className={tdCls}>
                            {d.default_discount ? (
                              <>
                                <span className="mr-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-xs font-semibold text-emerald-300">Discounted</span><span className="font-semibold text-emerald-400">{discountLabel(d.default_discount)}</span>
                                <span className="block text-xs text-muted">Net {formatPaisa(netUnitPriceAfterDefaultDiscount(d.retail_price_paisa, d.default_discount))}</span>
                              </>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td className={`${tdCls} no-print`}>
                            <DeadStockDiscountButton
                              productId={d.product_id}
                              productName={d.name}
                              retailPricePaisa={d.retail_price_paisa}
                              current={d.default_discount ?? null}
                              onSaved={() => setRefreshTick((t) => t + 1)}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {totalPages > 1 && (
                  <div className="no-print mt-3 flex items-center gap-2">
                    <button
                      type="button"
                      className={btnGhostCls}
                      disabled={page <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                    >
                      ← Previous
                    </button>
                    <span className="text-sm text-muted">Page {page} of {totalPages}</span>
                    <button
                      type="button"
                      className={btnGhostCls}
                      disabled={page >= totalPages}
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    >
                      Next →
                    </button>
                  </div>
                )}
              </>
            )}
          </Card>

          <div className="grid gap-6 xl:grid-cols-2">
            <Card
              title={`Fast movers — last ${windowDays} days`}
              collapsible
              defaultOpen={false}
              summary={`Top ${Math.min(10, report.movers.fast.length)}`}
              action={<ExportButtons base="/api/retail/exports/stock-health" query={`${exportQuery}&section=fast`} />}
            >
              {report.movers.fast.length === 0 ? (
                <EmptyNote>No sales in the last {windowDays} days.</EmptyNote>
              ) : (
                <div className={tableWrapCls}>
                  <table className="w-full text-sm">
                    <thead className={reportTheadCls}>
                      <tr><th className={reportThCls}>Product</th><th className={reportThNumCls}>Units Sold</th></tr>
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
            <Card
              title={`Slow movers — last ${windowDays} days`}
              collapsible
              defaultOpen={false}
              summary={`Top ${Math.min(10, report.movers.slow.length)}`}
              action={<ExportButtons base="/api/retail/exports/stock-health" query={`${exportQuery}&section=slow`} />}
            >
              {report.movers.slow.length === 0 ? (
                <EmptyNote>No sales in the last {windowDays} days.</EmptyNote>
              ) : (
                <div className={tableWrapCls}>
                  <table className="w-full text-sm">
                    <thead className={reportTheadCls}>
                      <tr><th className={reportThCls}>Product</th><th className={reportThNumCls}>Units Sold</th></tr>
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

          <Card
            title="Stock ageing — by batch age"
            collapsible
            defaultOpen={false}
            summary={formatPaisa(ageingValue)}
            action={<ExportButtons base="/api/retail/exports/stock-health" query={`${exportQuery}&section=ageing`} />}
          >
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={reportTheadCls}>
                  <tr>
                    <th className={reportThCls}>Batch Age</th>
                    <th className={reportThNumCls}>Batches</th>
                    <th className={reportThNumCls}>Quantity on Hand</th>
                    <th className={reportThNumCls}>Value at Cost</th>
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
// Account Ledger Report (Nimbus A-05 parity, owner Dec 7, 2026) —
// every accounting account with opening / debit / credit / closing,
// from the journal. Pick one account to see its entry lines with a
// running balance. Same figures as the income statement (A-01),
// which reads the same postings.
// ---------------------------------------------------------------------------

interface AccountLedgerAccount {
  account_id: string;
  code: string;
  name: string;
  type: string;
  opening_paisa: number;
  debit_paisa: number;
  credit_paisa: number;
  closing_paisa: number;
}

interface AccountLedgerLine {
  entry_id: string;
  entry_date: string;
  source: string;
  source_ref: string | null;
  memo: string | null;
  debit_paisa: number;
  credit_paisa: number;
  balance_paisa: number;
}

function AccountLedgerSection() {
  const [range, setRange] = useState(karachiMonthRange);
  const [accountId, setAccountId] = useState<string>("all");
  const [report, setReport] = useState<{
    business_name: string | null;
    accounts: AccountLedgerAccount[];
    lines: AccountLedgerLine[];
    totals: { debit_paisa: number; credit_paisa: number };
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const q = new URLSearchParams({ from: range.from, to: range.to });
        if (accountId !== "all") q.set("account_id", accountId);
        const res = await apiGet<{
          business_name: string | null;
          accounts: AccountLedgerAccount[];
          lines: AccountLedgerLine[];
          totals: { debit_paisa: number; credit_paisa: number };
        }>(`/api/retail/reports/account-ledger?${q.toString()}`);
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
  }, [range, accountId]);

  const picked = accountId === "all" ? null : (report?.accounts.find((a) => a.account_id === accountId) ?? null);
  const exportQuery = `from=${range.from}&to=${range.to}${accountId !== "all" ? `&account_id=${accountId}` : ""}`;
  const rowsPaging = usePagedRows(report?.lines ?? []);
  return (
    <Card title="Account Ledger Report">
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Every accounting account — opening balance, debits, credits and closing balance, read
        from the accounting journal. Balances are signed by account type: debit-normal accounts
        (asset, expense) show Dr − Cr; credit-normal accounts (liability, income, equity) show
        Cr − Dr. Pick one account to see its entries with a running balance.
      </p>
      <PremiumFilterBar defaultCollapsed
        title="Filter"
        hasActiveFilters={accountId !== "all"}
        onClear={() => setAccountId("all")}
        resultText={report ? `${report.accounts.length} accounts` : undefined}
        activeChips={picked ? [{ key: "account", label: `${picked.code} ${picked.name}`, onRemove: () => setAccountId("all") }] : []}
        actions={<ExportButtons base="/api/retail/exports/account-ledger" query={exportQuery} />}
      >
        <FilterDateRange range={range} onChange={setRange} />
        <FilterSelect
          label="Account"
          value={accountId}
          onChange={setAccountId}
          options={[
            { value: "all", label: "All accounts" },
            ...(report?.accounts ?? []).map((a) => ({ value: a.account_id, label: `${a.code} — ${a.name}` })),
          ]}
        />
      </PremiumFilterBar>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="mt-4 text-sm text-muted">Loading account ledger…</p>}
      {report && (
        <div className="mt-4 space-y-4">
          <p className="text-sm font-semibold text-ink">
            {report.business_name ?? "Account Ledger"} — {range.from} to {range.to}
          </p>
          {report.accounts.length === 0 ? (
            <EmptyNote>No journal entries in this range.</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={reportTheadCls}>
                  <tr>
                    <th className={reportThCls}>Code</th>
                    <th className={reportThCls}>Account</th>
                    <th className={reportThCls}>Type</th>
                    <th className={reportThNumCls}>Opening</th>
                    <th className={reportThNumCls}>Debit</th>
                    <th className={reportThNumCls}>Credit</th>
                    <th className={reportThNumCls}>Closing</th>
                  </tr>
                </thead>
                <tbody>
                  {report.accounts.map((a) => (
                    <tr key={a.account_id} className={`border-t border-line ${trCls}`}>
                      <td className={tdCls}>{a.code}</td>
                      <td className={`${tdCls} font-medium text-ink`}>
                        <button type="button" className="hover:underline" onClick={() => setAccountId(a.account_id)}>
                          {a.name}
                        </button>
                      </td>
                      <td className={tdCls}>{a.type}</td>
                      <td className={tdNumCls}>{formatPaisa(a.opening_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(a.debit_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(a.credit_paisa)}</td>
                      <td className={`${tdNumCls} font-semibold text-ink`}>{formatPaisa(a.closing_paisa)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className={reportTotalsRowCls}>
                    <td className={tdCls}>Total</td>
                    <td className={tdCls} />
                    <td className={tdCls} />
                    <td className={tdNumCls}>{formatPaisa(report.accounts.reduce((s, a) => s + a.opening_paisa, 0))}</td>
                    <td className={tdNumCls}>{formatPaisa(report.totals.debit_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(report.totals.credit_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(report.accounts.reduce((s, a) => s + a.closing_paisa, 0))}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
          {picked && (
            <Card title={`${picked.code} — ${picked.name}: entries`} collapsible>
              {report.lines.length === 0 ? (
                <EmptyNote>No entries for this account in this range.</EmptyNote>
              ) : (
                <div className={tableWrapCls}>
                  <table className="w-full text-sm">
                    <thead className={reportTheadCls}>
                      <tr>
                        <th className={reportThCls}>Date</th>
                        <th className={reportThCls}>Source</th>
                        <th className={reportThCls}>Reference</th>
                        <th className={reportThCls}>Memo</th>
                        <th className={reportThNumCls}>Debit</th>
                        <th className={reportThNumCls}>Credit</th>
                        <th className={reportThNumCls}>Balance</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rowsPaging.paged.map((l) => (
                        <tr key={l.entry_id} className={`border-t border-line ${trCls}`}>
                          <td className={tdCls}>{l.entry_date}</td>
                          <td className={tdCls}>{l.source}</td>
                          <td className={tdCls}>{l.source_ref ?? "—"}</td>
                          <td className={tdCls}>{l.memo ?? "—"}</td>
                          <td className={tdNumCls}>{formatPaisa(l.debit_paisa)}</td>
                          <td className={tdNumCls}>{formatPaisa(l.credit_paisa)}</td>
                          <td className={`${tdNumCls} font-semibold text-ink`}>{formatPaisa(l.balance_paisa)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                {rowsPaging.pager}
                </div>
              )}
            </Card>
          )}
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Supplier Ledger Report (Nimbus A-03 parity, owner Dec 7, 2026) —
// what the shop owes each supplier: purchases, payments, balance.
// The full per-supplier ledger (openings, adjustments, pay runs)
// stays on /retail/ledgers/suppliers, linked from each row.
// ---------------------------------------------------------------------------

interface SupplierLedgerRow {
  id: string;
  name: string;
  phone: string;
  is_linked: boolean;
  total_paisa: number;
  purchase_pending_paisa: number;
  manual_pending_paisa: number;
  manual_paid_paisa: number;
  remaining_balance_paisa: number;
  status: string;
}

function SupplierLedgersSection() {
  const [range, setRange] = useState<LedgerRange>("all-time");
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<SupplierLedgerRow[] | null>(null);
  const [totals, setTotals] = useState<SupplierLedgerRow | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{ rows: SupplierLedgerRow[]; totals: SupplierLedgerRow }>(
          `/api/retail/ledgers/suppliers?range=${range}`,
        );
        if (live) {
          setRows(res.rows);
          setTotals(res.totals);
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

  const visible = useMemo(() => {
    const list = rows ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter((r) => r.name.toLowerCase().includes(q) || r.phone.toLowerCase().includes(q));
  }, [rows, query]);

  const rowsPaging = usePagedRows(visible);
  return (
    <Card title="Supplier Ledger (A-04)">
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        What the shop owes each supplier — purchases, payments and balance. Open a supplier&apos;s
        full record for openings, adjustments and pay runs.
      </p>
      <PremiumFilterBar defaultCollapsed
        title="Filter"
        hasActiveFilters={query.trim() !== "" || range !== "all-time"}
        onClear={() => {
          setQuery("");
          setRange("all-time");
        }}
        resultText={rows ? `${visible.length} of ${rows.length} suppliers` : undefined}
      >
        <div className="min-w-[220px] flex-1">
          <span className="block text-[11px] font-semibold uppercase leading-tight tracking-wide text-faint">Period</span>
          <div className="mt-1">
            <LedgerRangeFilter range={range} onChange={setRange} />
          </div>
        </div>
        <label className="block min-w-0 flex-1 text-[11px] font-semibold uppercase leading-tight tracking-wide text-faint">
          Search supplier
          <input
            type="text"
            className={inputCls}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by name or phone"
            aria-label="Search suppliers"
          />
        </label>
        <ExportButtons base="/api/retail/exports/supplier-ledger-list" query={`range=${range}${query.trim() ? `&q=${encodeURIComponent(query.trim())}` : ""}`} />
      </PremiumFilterBar>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {rows === null && !error && <p className="mt-4 text-sm text-muted">Loading suppliers…</p>}
      {rows !== null && visible.length === 0 && (
        <div className="mt-4">
          <EmptyNote>No suppliers found.</EmptyNote>
        </div>
      )}
      {visible.length > 0 && (
        <div className={`mt-4 ${tableWrapCls}`}>
          <table className="w-full text-sm">
            <thead className={reportTheadCls}>
              <tr>
                <th className={reportThCls}>Supplier</th>
                <th className={reportThNumCls}>Total</th>
                <th className={reportThNumCls}>Purchase Pending</th>
                <th className={reportThNumCls}>Manual Pending</th>
                <th className={reportThNumCls}>Manual Paid</th>
                <th className={reportThNumCls}>To Pay Supplier</th>
                <th className={reportThCls}>Ledger</th>
              </tr>
            </thead>
            <tbody>
              {rowsPaging.paged.map((r) => (
                <tr key={r.id} className={`border-t border-line ${trCls}`}>
                  <td className={tdCls}>
                    <span className="block font-semibold text-ink">{r.name}</span>
                    <span className="block text-xs text-muted">{r.phone}</span>
                  </td>
                  <td className={tdNumCls}>{formatPaisa(r.total_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(r.purchase_pending_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(r.manual_pending_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(r.manual_paid_paisa)}</td>
                  <td className={tdNumCls}><LedgerBalancePlain kind="supplier" balancePaisa={r.remaining_balance_paisa} short /></td>
                  <td className={tdCls}>
                    <a href={`/retail/ledgers/suppliers?supplier=${encodeURIComponent(r.id)}`} className="font-extrabold text-emerald-600 hover:underline">
                      Open ledger →
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
            {totals && (
              <tfoot>
                <tr className={reportTotalsRowCls}>
                  <td className={tdCls}>Total</td>
                  <td className={tdNumCls}>{formatPaisa(totals.total_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(totals.purchase_pending_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(totals.manual_pending_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(totals.manual_paid_paisa)}</td>
                  <td className={tdNumCls}><LedgerBalancePlain kind="supplier" balancePaisa={totals.remaining_balance_paisa} short /></td>
                  <td className={tdCls} />
                </tr>
              </tfoot>
            )}
          </table>
        {rowsPaging.pager}
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Store Wise Sale Summary (Nimbus C-04 parity, owner Dec 7, 2026) —
// sales totals for each store (branch) in the range, over the same
// grouped sales API the by-day report uses (groupBy=branch).
// ---------------------------------------------------------------------------

function StoreSalesSummarySection() {
  const searchParams = useSearchParams();
  const [range, setRange] = useState(karachiMonthRange);
  const [department, setDepartment] = useState<string>(
    () => searchParams.get("department") ?? "all",
  );
  const departments = useRetailDepartments();
  // Nimbus filter (owner Dec 7, 2026): one customer, one item
  // (F1), one supplier, Apply checkboxes, GENERATE REPORT.
  const [customer, setCustomer] = useState<PickerOption | null>(null);
  const [item, setItem] = useState<PickerOption | null>(null);
  const [supplier, setSupplier] = useState<string>("all");
  const [applyDepartment, setApplyDepartment] = useState(true);
  const [applyItem, setApplyItem] = useState(true);
  const [generation, setGeneration] = useState(0);
  const [report, setReport] = useState<{
    rows: SalesDayRow[];
    totals: SalesDayRow;
    branches: { id: string; name: string }[];
    branch_filter: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const q = new URLSearchParams({ from: range.from, to: range.to, groupBy: "branch" });
        if (applyDepartment && department !== "all") q.set("department", department);
        if (customer) q.set("customer_id", customer.id);
        if (applyItem && item) q.set("product_id", item.id);
        if (supplier !== "all") q.set("supplier_id", supplier);
        const res = await apiGet<{
          rows: SalesDayRow[];
          totals: SalesDayRow;
          branches: { id: string; name: string }[];
          branch_filter: string;
        }>(`/api/retail/reports/sales?${q.toString()}`);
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
  }, [range, department, customer, item, supplier, applyDepartment, applyItem, generation]);

  const branchName = (id: string) =>
    report?.branches.find((b) => b.id === id)?.name ?? id;
  const deptOptions = [
    { value: "all", label: "All departments" },
    { value: "general", label: "General (no department)" },
    ...(departments ?? []).map((d) => ({ value: d.id, label: d.label })),
  ];
  const rowsPaging = usePagedRows(report?.rows ?? []);
  return (
    <Card title="Store Wise Sale Summary">
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Sales totals for each store (branch) — bills, gross, discount, total and payment split.
        Reconciles with day close, store for store.
      </p>
      <NimbusReportFilter
        title="Filter"
        range={range}
        onRangeChange={setRange}
        customer={{ value: customer, onPick: setCustomer, onClear: () => setCustomer(null) }}
        item={{ value: item, onPick: setItem, onClear: () => setItem(null) }}
        supplier={{ value: supplier, onChange: setSupplier }}
        department={{ value: department, onChange: setDepartment }}
        applyDepartment={{ checked: applyDepartment, onChange: setApplyDepartment }}
        applyItem={{ checked: applyItem, onChange: setApplyItem }}
        onGenerate={() => setGeneration((g) => g + 1)}
        hasActiveFilters={department !== "all" || customer !== null || item !== null || supplier !== "all"}
        onClear={() => {
          setDepartment("all");
          setCustomer(null);
          setItem(null);
          setSupplier("all");
          setApplyDepartment(true);
          setApplyItem(true);
        }}
        resultText={report ? `${report.rows.length} stores` : undefined}
        activeChips={[
          ...(applyDepartment && department !== "all"
            ? [{ key: "department", label: deptOptions.find((o) => o.value === department)?.label ?? department, onRemove: () => setDepartment("all") }]
            : []),
          ...(customer ? [{ key: "customer", label: `Customer: ${customer.label}`, onRemove: () => setCustomer(null) }] : []),
          ...(applyItem && item ? [{ key: "item", label: `Item: ${item.label}`, onRemove: () => setItem(null) }] : []),
          ...(supplier !== "all" ? [{ key: "supplier", label: "Supplier", onRemove: () => setSupplier("all") }] : []),
        ]}
        exportBase="/api/retail/exports/sales-report"
        exportQuery={`from=${range.from}&to=${range.to}&groupBy=branch${applyDepartment && department !== "all" ? `&department=${department}` : ""}${customer ? `&customer_id=${customer.id}` : ""}${applyItem && item ? `&product_id=${item.id}` : ""}${supplier !== "all" ? `&supplier_id=${supplier}` : ""}`}
      />
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="mt-4 text-sm text-muted">Loading store summary…</p>}
      {report && (
        <div className="mt-4">
          {report.rows.length === 0 ? (
            <EmptyNote>No sales in this range.</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={reportTheadCls}>
                  <tr>
                    <th className={reportThCls}>Store</th>
                    <th className={reportThNumCls}>Bills</th>
                    <th className={reportThNumCls}>Gross</th>
                    <th className={reportThNumCls}>Discount</th>
                    <th className={reportThNumCls}>Total</th>
                    <th className={reportThNumCls}>Cash</th>
                    <th className={reportThNumCls}>Card</th>
                    <th className={reportThNumCls}>Credit</th>
                  </tr>
                </thead>
                <tbody>
                  {rowsPaging.paged.map((r) => (
                    <tr key={r.key} className={`border-t border-line ${trCls}`}>
                      <td className={`${tdCls} font-medium text-ink`}>{branchName(r.key)}</td>
                      <td className={tdNumCls}>{r.bills}</td>
                      <td className={tdNumCls}>{formatPaisa(r.gross_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(r.discount_paisa)}</td>
                      <td className={`${tdNumCls} font-semibold text-ink`}>{formatPaisa(r.total_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(r.cash_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(r.card_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(r.credit_paisa)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className={reportTotalsRowCls}>
                    <td className={tdCls}>Total</td>
                    <td className={tdNumCls}>{report.totals.bills}</td>
                    <td className={tdNumCls}>{formatPaisa(report.totals.gross_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(report.totals.discount_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(report.totals.total_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(report.totals.cash_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(report.totals.card_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(report.totals.credit_paisa)}</td>
                  </tr>
                </tfoot>
              </table>
            {rowsPaging.pager}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// D — Stock Reports (Nimbus D-25/26/27/30/31, owner Dec 7, 2026).
// Average cost is the batch-cost value over the qty on hand (the
// stock API already carries both); the snapshot is the stock
// matrix (product × location, right now); cut size is stock by
// pack/unit size; the two ageing reports read the stock-health
// API — purchase-based from batch received dates, sale-based from
// days since the last sale. Nothing here invents a figure: every
// number comes from an API the app already serves.
// ---------------------------------------------------------------------------

function InventoryAverageCostSection({ initialDepartment }: { initialDepartment?: string } = {}) {
  const [stock, setStock] = useState<StockRow[] | null>(null);
  const [department, setDepartment] = useState<string>(initialDepartment ?? "all");
  const [query, setQuery] = useState("");
  // Nimbus filter (owner Dec 7, 2026): one item (F1) + GENERATE
  // REPORT (re-reads the stock list).
  const [item, setItem] = useState<PickerOption | null>(null);
  const [generation, setGeneration] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    apiGet<{ stock: StockRow[] }>("/api/retail/stock?light=1")
      .then((r) => {
        if (live) {
          setStock(r.stock ?? []);
          setError(null);
        }
      })
      .catch((e) => {
        if (live) setError((e as Error).message);
      });
    return () => {
      live = false;
    };
  }, [generation]);

  const departments = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of stock ?? []) {
      if (r.department_id && r.department_name) map.set(r.department_id, r.department_name);
    }
    return [...map.entries()].map(([id, label]) => ({ value: id, label }));
  }, [stock]);

  const visible = useMemo(() => {
    const list = (stock ?? []).filter((r) => r.total_qty > 0);
    const q = query.trim().toLowerCase();
    return list.filter(
      (r) =>
        (department === "all" ||
          (department === "general" ? r.department_id === null : r.department_id === department)) &&
        (item === null || r.product_id === item.id) &&
        (!q || r.name.toLowerCase().includes(q) || r.sku.toLowerCase().includes(q)),
    );
  }, [stock, department, query, item]);

  const avgCost = (r: StockRow) =>
    r.total_qty > 0 ? Math.round(r.stock_value_paisa / r.total_qty) : null;
  const totals = useMemo(
    () => ({
      qty: visible.reduce((s, r) => s + Number(r.total_qty), 0),
      value: visible.reduce((s, r) => s + r.stock_value_paisa, 0),
    }),
    [visible],
  );

  const download = () => {
    const csv = buildCsv(
      ["Product", "SKU", "Qty", "Unit", "Avg Cost (Rs)", "Stock Value (Rs)", "Retail Price (Rs)"],
      visible.map((r) => [
        r.name,
        r.sku,
        r.total_qty,
        r.base_unit,
        avgCost(r) === null ? "" : (avgCost(r)! / 100).toFixed(2),
        (r.stock_value_paisa / 100).toFixed(2),
        (r.retail_price_paisa / 100).toFixed(2),
      ]),
    );
    downloadCsv("inventory-average-cost.csv", csv);
  };

  const rowsPaging = usePagedRows(visible);
  return (
    <Card title="Inventory Average Cost Report">
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Weighted average cost of every stocked product — batch cost value over the quantity on
        hand. A product with no stock has no average cost.
      </p>
      <NimbusReportFilter
        title="Filter"
        item={{ value: item, onPick: setItem, onClear: () => setItem(null) }}
        department={{ value: department, onChange: setDepartment }}
        onGenerate={() => setGeneration((g) => g + 1)}
        hasActiveFilters={department !== "all" || query.trim() !== "" || item !== null}
        onClear={() => {
          setDepartment("all");
          setQuery("");
          setItem(null);
        }}
        resultText={stock ? `${visible.length} of ${stock.filter((r) => r.total_qty > 0).length} stocked products` : undefined}
        activeChips={[
          ...(item ? [{ key: "item", label: `Item: ${item.label}`, onRemove: () => setItem(null) }] : []),
          ...(department === "all"
            ? []
            : [{ key: "department", label: `Department: ${department === "general" ? "General (no department)" : departments.find((d) => d.value === department)?.label ?? department}`, onRemove: () => setDepartment("all") }]),
        ]}
        onDownloadCsv={download}
        downloadDisabled={visible.length === 0}
        extra={
          <label className="block min-w-0 flex-1 text-[11px] font-semibold uppercase leading-tight tracking-wide text-faint @md:col-span-2">
            Search product
            <input
              type="text"
              className={inputCls}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by name or SKU"
              aria-label="Search products"
            />
          </label>
        }
      />
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {stock === null && !error && <p className="mt-4 text-sm text-muted">Loading stock…</p>}
      {stock !== null && visible.length === 0 && (
        <div className="mt-4">
          <EmptyNote>No stocked products match this filter.</EmptyNote>
        </div>
      )}
      {visible.length > 0 && (
        <div className={`mt-4 ${tableWrapCls}`}>
          <table className="w-full text-sm">
            <thead className={reportTheadCls}>
              <tr>
                <th className={reportThCls}>Product</th>
                <th className={reportThCls}>SKU</th>
                <th className={reportThNumCls}>Qty on Hand</th>
                <th className={reportThNumCls}>Avg Cost</th>
                <th className={reportThNumCls}>Stock Value</th>
                <th className={reportThNumCls}>Retail Price</th>
              </tr>
            </thead>
            <tbody>
              {rowsPaging.paged.map((r) => (
                <tr key={r.product_id} className={`border-t border-line ${trCls}`}>
                  <td className={`${tdCls} font-medium text-ink`}>{r.name}</td>
                  <td className={tdCls}>{r.sku}</td>
                  <td className={tdNumCls}>
                    {r.total_qty} {r.base_unit}
                  </td>
                  <td className={tdNumCls}>{avgCost(r) === null ? "—" : formatPaisa(avgCost(r)!)}</td>
                  <td className={tdNumCls}>{formatPaisa(r.stock_value_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(r.retail_price_paisa)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className={reportTotalsRowCls}>
                <td className={tdCls}>Total</td>
                <td className={tdCls} />
                <td className={tdNumCls}>{Math.round(totals.qty * 1000) / 1000}</td>
                <td className={tdCls} />
                <td className={tdNumCls}>{formatPaisa(totals.value)}</td>
                <td className={tdCls} />
              </tr>
            </tfoot>
          </table>
        {rowsPaging.pager}
        </div>
      )}
    </Card>
  );
}

interface MatrixResponse {
  locations: { id: string | null; name: string }[];
  rows: {
    product_id: string;
    name: string;
    sku: string;
    base_unit: string;
    by_location: Record<string, number>;
    total_qty: number;
    batch_count: number;
    nearest_expiry: string | null;
  }[];
}

function InventorySnapshotSection() {
  const [matrix, setMatrix] = useState<MatrixResponse | null>(null);
  const [query, setQuery] = useState("");
  // Nimbus filter (owner Dec 7, 2026): one item (F1) + GENERATE
  // REPORT (re-reads the snapshot).
  const [item, setItem] = useState<PickerOption | null>(null);
  const [generation, setGeneration] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    apiGet<MatrixResponse>("/api/retail/stock/matrix")
      .then((r) => {
        if (live) {
          setMatrix(r);
          setError(null);
        }
      })
      .catch((e) => {
        if (live) setError((e as Error).message);
      });
    return () => {
      live = false;
    };
  }, [generation]);

  const visible = useMemo(() => {
    const list = matrix?.rows ?? [];
    const q = query.trim().toLowerCase();
    return list.filter(
      (r) =>
        (item === null || r.product_id === item.id) &&
        (!q || r.name.toLowerCase().includes(q) || r.sku.toLowerCase().includes(q)),
    );
  }, [matrix, query, item]);

  const download = () => {
    if (!matrix) return;
    const headers = ["Product", "SKU", "Total Qty", ...matrix.locations.map((l) => l.name)];
    const csv = buildCsv(
      headers,
      visible.map((r) => [
        r.name,
        r.sku,
        r.total_qty,
        ...matrix.locations.map((l) => r.by_location[l.id ?? "main"] ?? 0),
      ]),
    );
    downloadCsv("inventory-snapshot.csv", csv);
  };

  const rowsPaging = usePagedRows(visible);
  return (
    <Card title="Inventory Snapshot Report">
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Stock on hand right now, product by product and location by location. A snapshot is the
        stock as it stands — past snapshots are not recorded, so this report is always as of now.
      </p>
      <NimbusReportFilter
        title="Filter"
        item={{ value: item, onPick: setItem, onClear: () => setItem(null) }}
        onGenerate={() => setGeneration((g) => g + 1)}
        hasActiveFilters={query.trim() !== "" || item !== null}
        onClear={() => {
          setQuery("");
          setItem(null);
        }}
        resultText={matrix ? `${visible.length} of ${matrix.rows.length} products` : undefined}
        activeChips={
          item ? [{ key: "item", label: `Item: ${item.label}`, onRemove: () => setItem(null) }] : []
        }
        onDownloadCsv={download}
        downloadDisabled={visible.length === 0}
        extra={
          <label className="block min-w-0 flex-1 text-[11px] font-semibold uppercase leading-tight tracking-wide text-faint @md:col-span-2">
            Search product
            <input
              type="text"
              className={inputCls}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by name or SKU"
              aria-label="Search products"
            />
          </label>
        }
      />
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {matrix === null && !error && <p className="mt-4 text-sm text-muted">Loading snapshot…</p>}
      {matrix !== null && visible.length === 0 && (
        <div className="mt-4">
          <EmptyNote>No stocked products match this search.</EmptyNote>
        </div>
      )}
      {visible.length > 0 && matrix && (
        <div className={`mt-4 ${tableWrapCls}`}>
          <table className="w-full text-sm">
            <thead className={reportTheadCls}>
              <tr>
                <th className={reportThCls}>Product</th>
                <th className={reportThNumCls}>Total</th>
                {matrix.locations.map((l) => (
                  <th key={l.id ?? "main"} className={reportThNumCls}>
                    {l.name}
                  </th>
                ))}
                <th className={reportThCls}>Nearest Expiry</th>
              </tr>
            </thead>
            <tbody>
              {rowsPaging.paged.map((r) => (
                <tr key={r.product_id} className={`border-t border-line ${trCls}`}>
                  <td className={`${tdCls} font-medium text-ink`}>
                    {r.name} <span className="text-xs text-faint">{r.sku}</span>
                  </td>
                  <td className={`${tdNumCls} font-semibold text-ink`}>
                    {r.total_qty} {r.base_unit}
                  </td>
                  {matrix.locations.map((l) => (
                    <td key={l.id ?? "main"} className={tdNumCls}>
                      {r.by_location[l.id ?? "main"] ?? 0}
                    </td>
                  ))}
                  <td className={tdCls}>{r.nearest_expiry ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        {rowsPaging.pager}
        </div>
      )}
    </Card>
  );
}

interface CutSizeProduct {
  id: string;
  name: string;
  sku: string;
  base_unit: string;
  department_id?: string | null;
  units: {
    id: string;
    unit_name: string;
    factor_to_base: number;
    barcode: string | null;
    retail_price_paisa: number;
    wholesale_price_paisa: number;
  }[];
}

function CutSizeSection() {
  const [products, setProducts] = useState<CutSizeProduct[] | null>(null);
  const [stock, setStock] = useState<StockRow[] | null>(null);
  const [query, setQuery] = useState("");
  // Nimbus filter (owner Dec 7, 2026): one item (F1), one
  // department, GENERATE REPORT (re-reads products + stock).
  const [item, setItem] = useState<PickerOption | null>(null);
  const [department, setDepartment] = useState<string>("all");
  const [generation, setGeneration] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const [p, s] = await Promise.all([
          apiGet<{ products: CutSizeProduct[] }>("/api/retail/products?light=1"),
          apiGet<{ stock: StockRow[] }>("/api/retail/stock?light=1"),
        ]);
        if (live) {
          setProducts(p.products ?? []);
          setStock(s.stock ?? []);
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, [generation]);

  const qtyByProduct = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of stock ?? []) map.set(r.product_id, Number(r.total_qty));
    return map;
  }, [stock]);

  const visible = useMemo(() => {
    const list = products ?? [];
    const q = query.trim().toLowerCase();
    return list.filter(
      (p) =>
        (item === null || p.id === item.id) &&
        (department === "all" ||
          (department === "general"
            ? (p.department_id ?? null) === null
            : p.department_id === department)) &&
        (!q || p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q)),
    );
  }, [products, query, item, department]);

  const download = () => {
    const csv = buildCsv(
      ["Product", "SKU", "Pack / Unit", "1 Pack =", "Stock in Packs", "Retail / Pack (Rs)", "Wholesale / Pack (Rs)"],
      visible.flatMap((p) =>
        (p.units ?? []).map((u) => {
          const qty = qtyByProduct.get(p.id) ?? 0;
          const factor = Number(u.factor_to_base) || 1;
          return [
            p.name,
            p.sku,
            u.unit_name,
            `${factor} ${p.base_unit}`,
            Math.round((qty / factor) * 1000) / 1000,
            (u.retail_price_paisa / 100).toFixed(2),
            (u.wholesale_price_paisa / 100).toFixed(2),
          ];
        }),
      ),
    );
    downloadCsv("cut-size.csv", csv);
  };

  return (
    <Card title="Cut Size Report">
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Stock by pack and unit size — each product&apos;s selling units, how many base units one
        pack holds, and how much stock that is in packs. (Nimbus calls this Cut Size; here a
        &ldquo;size&rdquo; is a selling pack — carton, dozen, bag — as set up on the product.)
      </p>
      <NimbusReportFilter
        title="Filter"
        item={{ value: item, onPick: setItem, onClear: () => setItem(null) }}
        department={{ value: department, onChange: setDepartment }}
        onGenerate={() => setGeneration((g) => g + 1)}
        hasActiveFilters={query.trim() !== "" || item !== null || department !== "all"}
        onClear={() => {
          setQuery("");
          setItem(null);
          setDepartment("all");
        }}
        resultText={products ? `${visible.length} of ${products.length} products` : undefined}
        activeChips={[
          ...(item ? [{ key: "item", label: `Item: ${item.label}`, onRemove: () => setItem(null) }] : []),
          ...(department === "all"
            ? []
            : [{ key: "department", label: `Department: ${department === "general" ? "General (no department)" : department}`, onRemove: () => setDepartment("all") }]),
        ]}
        onDownloadCsv={download}
        downloadDisabled={visible.length === 0}
        extra={
          <label className="block min-w-0 flex-1 text-[11px] font-semibold uppercase leading-tight tracking-wide text-faint @md:col-span-2">
            Search product
            <input
              type="text"
              className={inputCls}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by name or SKU"
              aria-label="Search products"
            />
          </label>
        }
      />
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {products === null && !error && <p className="mt-4 text-sm text-muted">Loading pack sizes…</p>}
      {products !== null && visible.length === 0 && (
        <div className="mt-4">
          <EmptyNote>No products match this search.</EmptyNote>
        </div>
      )}
      {visible.length > 0 && (
        <div className={`mt-4 ${tableWrapCls}`}>
          <table className="w-full text-sm">
            <thead className={reportTheadCls}>
              <tr>
                <th className={reportThCls}>Product</th>
                <th className={reportThCls}>Pack / Unit</th>
                <th className={reportThNumCls}>1 Pack =</th>
                <th className={reportThNumCls}>Stock in Packs</th>
                <th className={reportThNumCls}>Retail / Pack</th>
                <th className={reportThNumCls}>Wholesale / Pack</th>
              </tr>
            </thead>
            <tbody>
              {visible.flatMap((p) =>
                (p.units ?? []).map((u) => {
                  const qty = qtyByProduct.get(p.id) ?? 0;
                  const factor = Number(u.factor_to_base) || 1;
                  return (
                    <tr key={u.id} className={`border-t border-line ${trCls}`}>
                      <td className={`${tdCls} font-medium text-ink`}>
                        {p.name} <span className="text-xs text-faint">{p.sku}</span>
                      </td>
                      <td className={tdCls}>{u.unit_name}</td>
                      <td className={tdNumCls}>
                        {factor} {p.base_unit}
                      </td>
                      <td className={tdNumCls}>{Math.round((qty / factor) * 1000) / 1000}</td>
                      <td className={tdNumCls}>{formatPaisa(u.retail_price_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(u.wholesale_price_paisa)}</td>
                    </tr>
                  );
                }),
              )}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function InventoryAgeingPurchaseSection() {
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(query), 400);
    return () => clearTimeout(t);
  }, [query]);

  useEffect(() => {
    let live = true;
    apiGet<{ report: Report }>(`/api/retail/reports/stock-health${debouncedQuery.trim() ? `?q=${encodeURIComponent(debouncedQuery.trim())}` : ""}`)
      .then((r) => {
        if (live) {
          setReport(r.report);
          setError(null);
        }
      })
      .catch((e) => {
        if (live) setError((e as Error).message);
      });
    return () => {
      live = false;
    };
  }, [debouncedQuery]);

  const download = () => {
    if (!report) return;
    downloadCsv(
      "inventory-ageing-purchase-based.csv",
      buildCsv(
        ["Batch Age", "Batches", "Quantity on Hand", "Value at Cost (Rs)"],
        report.ageing.map((b) => [b.label, b.batch_count, b.qty, (b.value_paisa / 100).toFixed(2)]),
      ),
    );
  };

  return (
    <Card title="Inventory Ageing Report (Purchase Based)">
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        How old the stock on hand is, measured from the day each batch was received (purchased).
        Older stock is valued at its batch cost.
      </p>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <ReportSearchField label="Search product" value={query} onChange={setQuery} placeholder="Product name or SKU" />
        <ExportButtons base="/api/retail/exports/stock-health" query={`section=ageing${debouncedQuery.trim() ? `&q=${encodeURIComponent(debouncedQuery.trim())}` : ""}`} />
        {report && (
          <span className="text-xs text-muted">As of {report.generated_for_date}</span>
        )}
      </div>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading ageing…</p>}
      {report && (
        <div className={tableWrapCls}>
          <table className="w-full text-sm">
            <thead className={reportTheadCls}>
              <tr>
                <th className={reportThCls}>Batch Age</th>
                <th className={reportThNumCls}>Batches</th>
                <th className={reportThNumCls}>Quantity on Hand</th>
                <th className={reportThNumCls}>Value at Cost</th>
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
      )}
    </Card>
  );
}

function InventoryAgeingSaleSection() {
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Nimbus filter (owner Dec 7, 2026): one item (F1) narrows the
  // dead-stock and slow-mover lists; GENERATE REPORT re-reads.
  const [item, setItem] = useState<PickerOption | null>(null);
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    let live = true;
    apiGet<{ report: Report }>("/api/retail/reports/stock-health")
      .then((r) => {
        if (live) {
          setReport(r.report);
          setError(null);
        }
      })
      .catch((e) => {
        if (live) setError((e as Error).message);
      });
    return () => {
      live = false;
    };
  }, [generation]);

  const deadStock = useMemo(
    () => (report?.dead_stock ?? []).filter((d) => item === null || d.product_id === item.id),
    [report, item],
  );
  const slowMovers = useMemo(
    () => (report?.movers.slow ?? []).filter((f) => item === null || f.product_id === item.id),
    [report, item],
  );

  const download = () => {
    if (!report) return;
    downloadCsv(
      "inventory-ageing-sale-based.csv",
      buildCsv(
        ["Product", "SKU", "Stock on Hand", "Stock Value (Rs)", "Last Sale", "Days Since Last Sale"],
        deadStock.map((d) => [
          d.name,
          d.sku,
          d.stock_qty,
          (d.stock_value_paisa / 100).toFixed(2),
          d.last_sale_date ?? "Never sold",
          d.days_since_last_sale ?? "",
        ]),
      ),
    );
  };

  const rowsPaging = usePagedRows(deadStock ?? []);
  return (
    <Card title="Inventory Ageing Report (Sale Based)">
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        How long since each product last sold — dead stock first (no sale in{" "}
        {report?.settings.retail_dead_stock_days ?? "—"} days), then the slowest sellers.
      </p>
      <NimbusReportFilter
        title="Filter"
        item={{ value: item, onPick: setItem, onClear: () => setItem(null) }}
        onGenerate={() => setGeneration((g) => g + 1)}
        hasActiveFilters={item !== null}
        onClear={() => setItem(null)}
        resultText={report ? `${deadStock.length} dead-stock products` : undefined}
        activeChips={
          item ? [{ key: "item", label: `Item: ${item.label}`, onRemove: () => setItem(null) }] : []
        }
        onDownloadCsv={download}
        downloadDisabled={!report}
      />
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <ExportButtons
          base="/api/retail/exports/stock-health"
          query={`section=dead${item ? `&q=${encodeURIComponent(item.sub ?? item.label)}` : ""}`}
        />
      </div>
      {report && (
        <p className="mt-2 text-xs text-muted">As of {report.generated_for_date}</p>
      )}
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading ageing…</p>}
      {report && (
        <>
          {deadStock.length === 0 ? (
            <EmptyNote>No dead stock. Every stocked product has sold within the dead-stock window.</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={reportTheadCls}>
                  <tr>
                    <th className={reportThCls}>Product</th>
                    <th className={reportThNumCls}>Stock on Hand</th>
                    <th className={reportThNumCls}>Stock Value</th>
                    <th className={reportThCls}>Last Sale</th>
                    <th className={reportThNumCls}>Days Since Last Sale</th>
                  </tr>
                </thead>
                <tbody>
                  {rowsPaging.paged.map((d) => (
                    <tr key={d.product_id} className={`border-t border-line ${trCls}`}>
                      <td className={tdCls}>
                        <span className="font-medium text-ink">{d.name}</span>{" "}
                        <span className="text-xs text-faint">{d.sku}</span>
                      </td>
                      <td className={tdNumCls}>{fmtQty(d.stock_qty, d.base_unit)}</td>
                      <td className={tdNumCls}>{formatPaisa(d.stock_value_paisa)}</td>
                      <td className={tdCls}>{d.last_sale_date ?? "Never sold"}</td>
                      <td className={tdNumCls}>{d.days_since_last_sale === null ? "—" : d.days_since_last_sale}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            {rowsPaging.pager}
            </div>
          )}
          <Card title="Slow movers — last 30 days" collapsible defaultOpen={false}>
            {slowMovers.length === 0 ? (
              <EmptyNote>No slow movers.</EmptyNote>
            ) : (
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={reportTheadCls}>
                    <tr>
                      <th className={reportThCls}>Product</th>
                      <th className={reportThNumCls}>Units Sold</th>
                    </tr>
                  </thead>
                  <tbody>
                    {slowMovers.slice(0, 20).map((f) => (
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
        </>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Purchase Return Report (owner Dec 13, 2026: "iski report kaha h ?
// or iski report ka shorcut link ku ni h idr" — the Purchase Return
// screen had no report of its own; sent returns only netted inside
// the Purchases report). Every RTV in the period, draft / sent /
// cancelled kept apart in the summary — only sent claim has moved
// stock and the supplier payable. Rows come from
// GET /api/retail/reports/purchase-returns (100/page); the export
// downloads the full filtered set from the same query.
// ---------------------------------------------------------------------------

const PURCHASE_RETURN_STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  sent: "Sent",
  cancelled: "Cancelled",
};

interface PurchaseReturnReportApi {
  rows: {
    id: string;
    return_no: string;
    created_date: string;
    sent_date: string | null;
    supplier_name: string;
    status: string;
    reason: string | null;
    grn_no: string | null;
    line_count: number;
    total_qty: number;
    total_claim_paisa: number;
  }[];
  totals: {
    count: number;
    sent_count: number;
    sent_claim_paisa: number;
    draft_count: number;
    draft_claim_paisa: number;
    cancelled_count: number;
    cancelled_claim_paisa: number;
  };
  total_rows: number;
  page: number;
  total_pages: number;
  all_branches: { id: string; name: string }[];
  branch_filter: string;
}

function PurchaseReturnsSection() {
  const [range, setRange] = useState<{ from: string; to: string } | null>(monthRangeDefaults);
  const [branch, setBranch] = useState("all");
  const branchLock = useBranchLock();
  useEffect(() => {
    if (branchLock.ready && !branchLock.canSwitch && branchLock.boundBranchId) {
      setBranch(branchLock.boundBranchId);
    }
  }, [branchLock.ready, branchLock.canSwitch, branchLock.boundBranchId]);
  const [status, setStatus] = useState("all");
  const [supplier, setSupplier] = useState("all");
  const suppliers = useRetailSuppliers();
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [page, setPage] = useState(1);
  const [report, setReport] = useState<PurchaseReturnReportApi | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  // Any filter change goes back to page 1 — page 3 of the old
  // filter is not page 3 of the new one.
  useEffect(() => {
    setPage(1);
  }, [range, branch, status, supplier, debouncedQ]);

  const query = useMemo(() => {
    const params = new URLSearchParams();
    if (range !== null) {
      params.set("from", range.from);
      params.set("to", range.to);
    } else {
      params.set("all_time", "1");
    }
    if (branch !== "all") params.set("branch", branch);
    if (status !== "all") params.set("status", status);
    if (supplier !== "all") params.set("supplier_id", supplier);
    if (debouncedQ !== "") params.set("q", debouncedQ);
    return params;
  }, [range, branch, status, supplier, debouncedQ]);

  useEffect(() => {
    let live = true;
    const params = new URLSearchParams(query);
    params.set("page", String(page));
    (async () => {
      try {
        const res = await apiGet<PurchaseReturnReportApi>(
          `/api/retail/reports/purchase-returns?${params.toString()}`,
        );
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
  }, [query, page]);

  const exportQuery = useMemo(() => {
    const params = new URLSearchParams(query);
    params.delete("all_time");
    return params.toString();
  }, [query]);
  const totals = report?.totals;
  const firstShown = report && report.total_rows > 0 ? (report.page - 1) * 100 + 1 : 0;
  const lastShown = report ? Math.min(report.page * 100, report.total_rows) : 0;

  return (
    <Card title="Purchase Return Report">
      <span
        hidden
        data-print-filter-line={[
          supplier !== "all"
            ? `Supplier: ${suppliers?.find((x) => x.id === supplier)?.label ?? supplier}`
            : "",
          status !== "all" ? `Status: ${PURCHASE_RETURN_STATUS_LABELS[status] ?? status}` : "",
          range === null ? "All time" : "",
        ]
          .filter(Boolean)
          .join(" · ")}
      />
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Stock returned to suppliers — draft, sent and cancelled. Only a sent return has
        taken stock out and reduced what the shop owes the supplier; a draft is still
        pending and a cancelled return counts for nothing.
      </p>
      {totals && (
        <div className="mb-4 grid grid-cols-2 gap-3 xl:grid-cols-4">
          <StatCard label="Sent claim" value={formatPaisa(totals.sent_claim_paisa)} sub={`${totals.sent_count} sent ${totals.sent_count === 1 ? "return" : "returns"}`} icon={<span aria-hidden>Rs</span>} />
          <StatCard label="Draft claim" value={formatPaisa(totals.draft_claim_paisa)} sub={`${totals.draft_count} draft ${totals.draft_count === 1 ? "return" : "returns"} — not sent yet`} icon={<span aria-hidden>Rs</span>} />
          <StatCard label="Cancelled" value={formatPaisa(totals.cancelled_claim_paisa)} sub={`${totals.cancelled_count} cancelled — not counted`} icon={<span aria-hidden>Rs</span>} />
          <StatCard label="Total returns" value={String(totals.count)} sub="In this filter" icon={<span aria-hidden>▦</span>} />
        </div>
      )}
      <PremiumFilterBar defaultCollapsed
        title="Filter purchase returns"
        hasActiveFilters={
          range === null || (branchLock.canSwitch && branch !== "all") || status !== "all" || supplier !== "all" || q !== ""
        }
        onClear={() => {
          setRange(monthRangeDefaults);
          setBranch(branchLock.canSwitch ? "all" : (branchLock.boundBranchId ?? "all"));
          setStatus("all");
          setSupplier("all");
          setQ("");
        }}
        resultText={
          report
            ? `Showing ${firstShown}–${lastShown} of ${report.total_rows} returns`
            : undefined
        }
        activeChips={[
          ...(range === null
            ? [{ key: "range", label: "All time", onRemove: () => setRange(monthRangeDefaults) }]
            : []),
          ...(branch !== "all" && branchLock.canSwitch
            ? [{ key: "branch", label: `Branch: ${report?.all_branches.find((b) => b.id === branch)?.name ?? branch}`, onRemove: () => setBranch("all") }]
            : []),
          ...(status !== "all"
            ? [{ key: "status", label: `Status: ${PURCHASE_RETURN_STATUS_LABELS[status] ?? status}`, onRemove: () => setStatus("all") }]
            : []),
          ...(supplier !== "all"
            ? [{ key: "supplier", label: `Supplier: ${suppliers?.find((s) => s.id === supplier)?.label ?? supplier}`, onRemove: () => setSupplier("all") }]
            : []),
        ]}
      >
        <FilterDateRange
          range={range ?? monthRangeDefaults()}
          onChange={setRange}
          onAllTime={() => setRange(null)}
          allTimeActive={range === null}
        />
        {report && report.all_branches.length > 1 && branchLock.canSwitch && (
          <FilterSelect
            label="Branch"
            value={branch}
            onChange={setBranch}
            options={[{ value: "all", label: "All branches" }, ...report.all_branches.map((b) => ({ value: b.id, label: b.name }))]}
          />
        )}
        <FilterSelect
          label="Supplier"
          value={supplier}
          onChange={setSupplier}
          options={[
            { value: "all", label: "All suppliers" },
            ...(suppliers ?? []).map((s) => ({ value: s.id, label: s.label })),
          ]}
        />
        <FilterSelect
          label="Status"
          value={status}
          onChange={setStatus}
          options={[
            { value: "all", label: "All statuses" },
            { value: "draft", label: "Draft" },
            { value: "sent", label: "Sent" },
            { value: "cancelled", label: "Cancelled" },
          ]}
        />
        <label className="block min-w-0 flex-1 text-[11px] font-semibold uppercase leading-tight tracking-wide text-faint">
          Search
          <input
            className={inputCls}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Return no, supplier, GRN or reason"
            aria-label="Search purchase returns"
          />
        </label>
        <span className="col-span-full flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
          <ExportButtons base="/api/retail/exports/purchase-returns" query={exportQuery} />
          <a href="/retail/purchase-returns" className="text-sm font-semibold whitespace-nowrap text-accent underline underline-offset-2">
            Open Purchase Return
          </a>
        </span>
      </PremiumFilterBar>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading purchase returns…</p>}
      {report && (
        report.rows.length === 0 ? (
          <EmptyNote>No purchase returns in this range. Create one from the Purchase Return screen.</EmptyNote>
        ) : (
          <>
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={reportTheadCls}>
                  <tr>
                    <th className={reportThCls}>Return</th>
                    <th className={reportThCls}>Date</th>
                    <th className={reportThCls}>Sent Date</th>
                    <th className={reportThCls}>Supplier</th>
                    <th className={reportThCls}>Status</th>
                    <th className={reportThCls}>Reason</th>
                    <th className={reportThCls}>GRN</th>
                    <th className={reportThNumCls}>Lines</th>
                    <th className={reportThNumCls}>Qty</th>
                    <th className={reportThNumCls}>Claim</th>
                  </tr>
                </thead>
                <tbody>
                  {report.rows.map((r) => (
                    <tr key={r.id} className={`border-t border-line ${trCls}`}>
                      <td className={tdCls}>
                        <span className="font-medium text-ink">{r.return_no}</span>
                      </td>
                      <td className={tdCls}>{r.created_date}</td>
                      <td className={tdCls}>{r.sent_date ?? "—"}</td>
                      <td className={tdCls}>{r.supplier_name}</td>
                      <td className={tdCls}>{PURCHASE_RETURN_STATUS_LABELS[r.status] ?? r.status}</td>
                      <td className={tdCls}>{r.reason ?? "—"}</td>
                      <td className={tdCls}>{r.grn_no ?? "—"}</td>
                      <td className={tdNumCls}>{r.line_count}</td>
                      <td className={tdNumCls}>{r.total_qty}</td>
                      <td className={tdNumCls}>{formatPaisa(r.total_claim_paisa)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className={reportTotalsRowCls}>
                    <td className={tdCls} colSpan={9}>
                      Sent claim total — {totals?.sent_count ?? 0} sent (draft {formatPaisa(totals?.draft_claim_paisa ?? 0)} pending, cancelled not counted)
                    </td>
                    <td className={tdNumCls}>{formatPaisa(totals?.sent_claim_paisa ?? 0)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
            {report.total_pages > 1 && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className={btnGhostCls}
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  ← Previous
                </button>
                <span className="text-sm text-muted">
                  Page {report.page} of {report.total_pages} · Showing {firstShown}–{lastShown} of {report.total_rows}
                </span>
                <button
                  type="button"
                  className={btnGhostCls}
                  disabled={page >= report.total_pages}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Next →
                </button>
              </div>
            )}
          </>
        )
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Branch Transfers Report (Dec 8, 2026, owner order: Branch 1 →
// Branch 2 transfer record with a report in Reports AND in Stock,
// category-wise). Item-level rows from
// GET /api/retail/reports/transfers — the same rows the Stock tab
// and the export use, so the three can never disagree. The date is
// OPTIONAL: "All time" fetches with no from/to (the API + export
// treat that as all time, not the current month).
// ---------------------------------------------------------------------------

const TRANSFER_STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  in_transit: "In transit",
  received: "Received",
  cancelled: "Cancelled",
};

interface TransferReportApi {
  rows: TransferReportRow[];
  categories: { value: string; label: string; rows: number }[];
  totals: { transfers: number; qty: number; value_paisa: number };
  all_branches: { id: string; name: string }[];
  branch_filter: string;
}

function BranchTransfersSection() {
  const [range, setRange] = useState<{ from: string; to: string } | null>(monthRangeDefaults);
  const [branch, setBranch] = useState("all");
  // Branch lock (owner Dec 8 ~14:46): staff are bound to their own
  // branch — no branch picker, no "All branches" for non-owners.
  const branchLock = useBranchLock();
  useEffect(() => {
    if (branchLock.ready && !branchLock.canSwitch && branchLock.boundBranchId) {
      setBranch(branchLock.boundBranchId);
    }
  }, [branchLock.ready, branchLock.canSwitch, branchLock.boundBranchId]);
  const [status, setStatus] = useState("all");
  const [category, setCategory] = useState("all");
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [report, setReport] = useState<TransferReportApi | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    let live = true;
    const query = new URLSearchParams();
    if (range !== null) {
      query.set("from", range.from);
      query.set("to", range.to);
    }
    if (branch !== "all") query.set("branch", branch);
    if (status !== "all") query.set("status", status);
    if (category !== "all") query.set("category", category);
    if (debouncedQ !== "") query.set("q", debouncedQ);
    (async () => {
      try {
        const res = await apiGet<TransferReportApi>(
          `/api/retail/reports/transfers?${query.toString()}`,
        );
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
  }, [range, branch, status, category, debouncedQ]);

  const totalRows = report ? report.categories.reduce((s, c) => s + c.rows, 0) : 0;
  const exportQuery = [
    range !== null ? `from=${range.from}&to=${range.to}` : "",
    branch !== "all" ? `branch=${branch}` : "",
    status !== "all" ? `status=${status}` : "",
    category !== "all" ? `category=${encodeURIComponent(category)}` : "",
    debouncedQ !== "" ? `q=${encodeURIComponent(debouncedQ)}` : "",
  ]
    .filter(Boolean)
    .join("&");

  const rowsPaging = usePagedRows(report?.rows ?? []);
  return (
    <Card title="Branch Transfers Report">
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Stock moved between branches — sent, in transit and received, item by item. Pick a
        category below to see only that category; the download matches the filters above.
      </p>
      <PremiumFilterBar defaultCollapsed
        title="Filter transfers"
        hasActiveFilters={
          range === null || (branchLock.canSwitch && branch !== "all") || status !== "all" || category !== "all" || q !== ""
        }
        onClear={() => {
          setRange(monthRangeDefaults);
          setBranch(branchLock.canSwitch ? "all" : (branchLock.boundBranchId ?? "all"));
          setStatus("all");
          setCategory("all");
          setQ("");
        }}
        resultText={
          report
            ? `${report.totals.transfers} ${report.totals.transfers === 1 ? "transfer" : "transfers"} · ${report.rows.length} ${report.rows.length === 1 ? "line" : "lines"}`
            : undefined
        }
        activeChips={[
          ...(range === null
            ? [{ key: "range", label: "All time", onRemove: () => setRange(monthRangeDefaults) }]
            : []),
          ...(branch !== "all" && branchLock.canSwitch
            ? [{ key: "branch", label: `Branch: ${report?.all_branches.find((b) => b.id === branch)?.name ?? branch}`, onRemove: () => setBranch("all") }]
            : []),
          ...(status !== "all"
            ? [{ key: "status", label: `Status: ${TRANSFER_STATUS_LABELS[status] ?? status}`, onRemove: () => setStatus("all") }]
            : []),
          ...(category !== "all"
            ? [{ key: "category", label: `Category: ${report?.categories.find((c) => c.value === category)?.label ?? category}`, onRemove: () => setCategory("all") }]
            : []),
        ]}
      >
        <FilterDateRange
          range={range ?? monthRangeDefaults()}
          onChange={setRange}
          onAllTime={() => setRange(null)}
          allTimeActive={range === null}
        />
        {report && report.all_branches.length > 1 && branchLock.canSwitch && (
          <FilterSelect
            label="Branch"
            value={branch}
            onChange={setBranch}
            options={[{ value: "all", label: "All branches" }, ...report.all_branches.map((b) => ({ value: b.id, label: b.name }))]}
          />
        )}
        <FilterSelect
          label="Status"
          value={status}
          onChange={setStatus}
          options={[
            { value: "all", label: "All statuses" },
            { value: "draft", label: "Draft" },
            { value: "in_transit", label: "In transit" },
            { value: "received", label: "Received" },
            { value: "cancelled", label: "Cancelled" },
          ]}
        />
        <label className="block min-w-0 flex-1 text-[11px] font-semibold uppercase leading-tight tracking-wide text-faint">
          Search
          <input
            className={inputCls}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Transfer no, product or SKU"
            aria-label="Search transfers"
          />
        </label>
        <span className="col-span-full flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
          <ExportButtons base="/api/retail/exports/transfers" query={exportQuery} />
          <a href="/retail/transfers" className="text-sm font-semibold whitespace-nowrap text-accent underline underline-offset-2">
            Open Transfers
          </a>
        </span>
      </PremiumFilterBar>
      {report && report.categories.length > 0 && (
        <div className="mb-4 flex flex-wrap gap-1.5" role="group" aria-label="Filter by category">
          <button
            type="button"
            aria-pressed={category === "all"}
            onClick={() => setCategory("all")}
            className={`rounded-full px-2.5 py-1 text-xs font-semibold transition ${
              category === "all"
                ? "bg-grad-primary text-white"
                : "border border-line bg-inset/40 text-ink2 hover:border-[var(--brand-hover-border-strong)]"
            }`}
          >
            All ({totalRows})
          </button>
          {report.categories.map((c) => (
            <button
              key={c.value}
              type="button"
              aria-pressed={category === c.value}
              onClick={() => setCategory(c.value)}
              className={`rounded-full px-2.5 py-1 text-xs font-semibold transition ${
                category === c.value
                  ? "bg-grad-primary text-white"
                  : "border border-line bg-inset/40 text-ink2 hover:border-emerald-500/50"
              }`}
            >
              {c.label} ({c.rows})
            </button>
          ))}
        </div>
      )}
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading transfers…</p>}
      {report && (
        report.rows.length === 0 ? (
          <EmptyNote>No transfers in this range. Create one from the Transfers screen.</EmptyNote>
        ) : (
          <>
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={reportTheadCls}>
                  <tr>
                    <th className={reportThCls}>Transfer</th>
                    <th className={reportThCls}>Date</th>
                    <th className={reportThCls}>From</th>
                    <th className={reportThCls}>To</th>
                    <th className={reportThCls}>Status</th>
                    <th className={reportThCls}>Product</th>
                    <th className={reportThCls}>SKU</th>
                    <th className={reportThCls}>Category</th>
                    <th className={reportThNumCls}>Qty</th>
                    <th className={reportThNumCls}>Unit Cost</th>
                    <th className={reportThNumCls}>Value</th>
                  </tr>
                </thead>
                <tbody>
                  {rowsPaging.paged.map((r) => (
                    <tr key={`${r.transfer_id}:${r.product_id}`} className={`border-t border-line ${trCls}`}>
                      <td className={tdCls}>
                        <span className="font-medium text-ink">{r.transfer_no}</span>
                      </td>
                      <td className={tdCls}>{r.created_date}</td>
                      <td className={tdCls}>{transferLocationLabel(r.from_location_id, r.from_location_name, r.from_branch_name)}</td>
                      <td className={tdCls}>{transferLocationLabel(r.to_location_id, r.to_location_name, r.to_branch_name)}</td>
                      <td className={tdCls}>{TRANSFER_STATUS_LABELS[r.status] ?? r.status}</td>
                      <td className={tdCls}>
                        <span className="font-medium text-ink">{r.product_name}</span>
                      </td>
                      <td className={tdCls}>{r.sku}</td>
                      <td className={tdCls}>{transferCategoryLabel(r.category)}</td>
                      <td className={tdNumCls}>{r.qty}</td>
                      <td className={tdNumCls}>{r.unit_cost_paisa === null ? "—" : formatPaisa(r.unit_cost_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(r.value_paisa)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t border-line font-semibold">
                    <td className={tdCls} colSpan={8}>
                      Total — {report.totals.transfers} {report.totals.transfers === 1 ? "transfer" : "transfers"}
                    </td>
                    <td className={tdNumCls}>{report.totals.qty}</td>
                    <td className={tdNumCls} />
                    <td className={tdNumCls}>{formatPaisa(report.totals.value_paisa)}</td>
                  </tr>
                </tfoot>
              </table>
            {rowsPaging.pager}
            </div>
          </>
        )
      )}
    </Card>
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

const REPORT_SECTIONS: Record<string, (dept?: string) => ReactNode> = {
  "sales-by-day": () => <SalesReportSection />,
  "return-items": (dept) => <ReturnItemsSection initialDepartment={dept} />,
  audit: () => <AuditReportSection />,
  "sales-insights": () => <InsightsSection />,
  "top-selling": (dept) => <TopSellingSection initialDepartment={dept} />,
  "salesperson-sales": () => <SalespersonSalesSection />,
  "discounted-items": (dept) => <DiscountedItemsSection initialDepartment={dept} />,
  "missed-sales": () => <MissedSalesSection />,
  "cashier-exceptions": () => <ExceptionsSection />,
  purchases: () => <PurchasesSection />,
  "purchase-returns": () => <PurchaseReturnsSection />,
  "stock-health": () => <StockHealthSection />,
  "inventory-worth": () => <InventoryWorthSection />,
  "product-profit": () => <ProductProfitSection />,
  "bill-profit": () => <BillProfitSection />,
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
  "owner-capital": () => <OwnerCapitalSection />,
  "h-office": () => <HOfficeSection />,
  "manual-profits": () => <ManualProfitsSection />,
  "sales-tax": () => <TaxSection />,
  "fbr-sales-tax": () => <TaxInvoicesSection authority="FBR" />,
  "pra-sales-tax": () => <TaxInvoicesSection authority="PRA" />,
  consolidated: () => <ConsolidatedReportSection />,
  "counter-sessions": () => <CounterSessionReportSection />,
  "daily-closing": () => <DailyClosingReportSection />,
  "data-movement": () => <DataMovementReportSection />,
  "z-reports": () => <ZReportsSection />,
  "audit-trail": () => <AuditTrailSection />,
  "price-change-history": () => <PriceChangeHistorySection />,
  "bill-audit": () => <BillAuditSection />,
  exports: () => <ExportsCard />,
  // Premium filters train (owner Dec 7, 2026): Nimbus A/B/C/D groups
  // + Custom Report builder.
  "account-ledger": () => <AccountLedgerSection />,
  "supplier-ledgers": () => <SupplierLedgersSection />,
  "store-sales-summary": () => <StoreSalesSummarySection />,
  "inventory-average-cost": (dept) => <InventoryAverageCostSection initialDepartment={dept} />,
  "inventory-snapshot": () => <InventorySnapshotSection />,
  "cut-size": () => <CutSizeSection />,
  "inventory-ageing-purchase": () => <InventoryAgeingPurchaseSection />,
  "inventory-ageing-sale": () => <InventoryAgeingSaleSection />,
  "branch-transfers": () => <BranchTransfersSection />,
  "custom-reports": () => <CustomReportBuilder />,
};

// Session key for the hub return position (owner Dec 7, 2026 —
// Back from a report must land on the same report, not the top).
const HUB_RETURN_KEY = "retail.reports.hub-return.v1";

// Reports that take a department scope (?department=<id>|general)
// from the hub: the item/department reports. Every other report
// ignores the scope — a customer ledger or a bank summary has no
// department to filter by.
const DEPT_AWARE_REPORTS = new Set([
  "sales-by-day",
  "store-sales-summary",
  "product-profit",
  "top-selling",
  "discounted-items",
  "return-items",
  "inventory-average-cost",
  "custom-reports",
]);

export default function ReportsApp() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [query, setQuery] = useState("");
  const [role, setRole] = useState<string | null>(null);
  const [myPerms, setMyPerms] = useState<string[] | null>(null);
  // Collapsible groups (owner Dec 1 + Dec 7; Dec 16: "Reports ke
  // andar chote groups collapsed"): EVERY group starts closed and
  // opens with one click — the page stays clean. A running search
  // auto-expands every matching group.
  const [closedGroups, setClosedGroups] = useState<ReadonlySet<string>>(() => defaultClosedGroups());
  // Return position (owner Dec 7, 2026): opening a report swaps the
  // hub's scroll container for the (shorter) report view, and the
  // browser clamps the hub container's scrollTop to 0 — so Back
  // landed at the top and the user had to scroll again. Save the
  // position + report id before opening, restore on return.
  const hubScrollRef = useRef<HTMLDivElement | null>(null);
  const [returnToId, setReturnToId] = useState<string | null>(null);
  // Department scope (owner Dec 7: reports by department, every
  // department). Picking a department filters the hub to the
  // department-aware reports and carries ?department= into them —
  // the same department filter Nimbus puts on its reports menu.
  const [department, setDepartment] = useState<string>("all");
  const departments = useRetailDepartments();

  useEffect(() => {
    void fetch("/api/retail/roles/my-permissions")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setMyPerms((d?.permissions as string[] | undefined) ?? null))
      .catch(() => {});
    void fetch("/api/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setRole((d?.role as string | undefined) ?? null))
      .catch(() => {});
  }, []);

  const active = findReport(searchParams.get("report"));
  const activeVisible = active ? reportVisibleToRole(active, role) && (role === "owner" || (myPerms !== null && myPerms.includes(`report:${active.id}`))) : false;
  const groups = useMemo(() => {
    const g = searchReportGroups(query, role);
    if (role === "owner") return g;
    if (myPerms === null) return [];
    return g.map((grp) => ({ ...grp, reports: grp.reports.filter((r) => myPerms.includes(`report:${r.id}`)) })).filter((grp) => grp.reports.length > 0);
  }, [query, role, myPerms]);
  const searching = query.trim().length > 0;
  // The monthly chart API is owner/supervisor like every report API;
  // an unknown role (still loading) keeps it visible.
  const canSeeMonthly = role === null || role === "owner" || role === "supervisor";

  // push (not replace) so the browser back button returns to the hub.
  // Saves the hub scroll position first (sibling train's
  // back-scroll restore), and department-aware reports carry the
  // hub's department scope in the URL; the rest ignore it (a
  // customer ledger has no department).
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
    const q = new URLSearchParams({ report: id });
    if (department !== "all" && DEPT_AWARE_REPORTS.has(id)) q.set("department", department);
    router.push(`/retail/reports?${q.toString()}`, { scroll: false });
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
          <MenuBackButtons backOnClick={backToHub} backLabel="All reports" />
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
            {REPORT_SECTIONS[active.id]?.(searchParams.get("department") ?? undefined)}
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
        back="sidebar"
        tone="light"
      />

      <div ref={hubScrollRef} className="retail-scroll space-y-4">
      {/* Professional hub header: search + department scope in one
          premium card (font sizes unchanged — same text-sm / text-xs
          as the rest of the app, no new scroll regions). */}
      <div className="overflow-hidden rounded-2xl border border-line bg-panel shadow-lg">
        <div className="h-1 bg-grad-primary" aria-hidden />
        <div className="space-y-3 px-4 py-3.5 sm:px-5">
          <div className="flex flex-wrap items-end gap-3">
            <label className="block min-w-[240px] flex-1 text-[11px] font-semibold uppercase leading-tight tracking-wide text-faint">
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
            {departments !== null && departments.length > 0 && (
              <div className="min-w-[240px] flex-1">
                <span className="block text-[11px] font-semibold uppercase leading-tight tracking-wide text-faint">
                  Department
                </span>
                <div className="mt-1 flex flex-wrap gap-1.5" role="group" aria-label="Filter reports by department">
                  {[{ id: "all", label: "All Departments" }, ...departments].map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      aria-pressed={department === d.id}
                      onClick={() => setDepartment(d.id)}
                      className={`rounded-full px-2.5 py-1 text-xs font-semibold transition ${
                        department === d.id
                          ? "bg-grad-primary text-white"
                          : "border border-line bg-inset/40 text-ink2 hover:border-emerald-500/50"
                      }`}
                    >
                      {d.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
          {department !== "all" && (
            <p className="text-xs text-muted">
              Showing department reports for{" "}
              <span className="font-semibold text-ink">
                {departments?.find((d) => d.id === department)?.label ?? department}
              </span>
              {" — "}opening a sales or stock report carries this department into it.{" "}
              <button type="button" className="font-semibold text-[var(--color-accent)] hover:underline" onClick={() => setDepartment("all")}>
                Show all departments
              </button>
            </p>
          )}
        </div>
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
                className="flex w-full items-center gap-2 rounded-xl px-2 py-2 text-left text-[13px] font-extrabold uppercase tracking-[0.08em] text-ink transition hover:bg-[var(--brand-chip-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring-strong)]"
              >
                <span
                  aria-hidden
                  className={`ak-navgroup-arrow inline-block text-[10px] leading-none ${open ? "ak-navgroup-arrow-open" : ""}`}
                >
                  ▶
                </span>
                {group.title}
                <span className="text-xs font-bold normal-case tracking-normal text-ink">
                  {group.reports.length} {group.reports.length === 1 ? "report" : "reports"}
                </span>
              </button>
            </h2>
            <div
              className="shell-navgroup-items"
              data-open={open ? "true" : "false"}
              inert={!open}
            >
              <div className="min-h-0 overflow-hidden">
                <p className="px-1 pb-2.5 text-xs leading-relaxed text-muted">{group.description}</p>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {group.reports.map((report) => (
                <button
                  key={report.id}
                  id={`report-card-${report.id}`}
                  type="button"
                  onClick={() => openReport(report.id)}
                  className={`min-w-0 rounded-xl border border-line bg-panel p-3.5 text-left shadow-sm transition duration-200 hover:border-line2 hover:bg-raised/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring-strong)] active:scale-[0.99] ${report.id === returnToId ? "border-[var(--brand-solid)] ring-2 ring-[var(--brand-shadow-40)]" : ""}`}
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
              </div>
            </div>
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
