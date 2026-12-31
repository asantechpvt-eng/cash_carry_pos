"use client";

// Retail Owner Dashboard screen (Retail POS C3) — /retail/dashboard.
// One screen for the owner: today's money across all branches, the
// gross profit ESTIMATE (labelled as such — it values today's sold
// lines at the products' current cost), stock value, credit
// outstanding, attention alerts, branch and counter breakdowns,
// recent sales, and the date-range sales report (day / branch /
// counter) backed by /api/retail/reports/sales.
//
// Phase 1 (Xona parity): the same screen also carries Xona's month
// view on top — Total Sale / Total Profit / Pending Payment / Total
// Expense KPI cards for the current month, a Weekly Sales bar chart
// with a Weekly/Monthly selector, Monthly Total Sales vs last month,
// a Daily Sales Analysis line chart (Sales vs Profit, last 14 days)
// and a Top Selling Products panel (last 30 days). Charts are plain
// CSS bars + inline SVG, the same approach as the restaurant home
// dashboard's sales-by-hour chart — no new chart library. Every
// Xona figure comes from /api/retail/dashboard's `xona` block, which
// derives all of them from one completed-sale row set, so the cards,
// charts and monthly panel reconcile with each other. The "View
// Report" links scroll to the Sales Report card below — that card
// IS the retail Sales report (same figures as
// /api/retail/reports/sales).

import { useCallback, useEffect, useRef, useState } from "react";
import { tillLabel } from "@/lib/retail-device-counter";
import Link from "next/link";
import { apiGet } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import {
  RETAIL_BRANCH_CHANGED_EVENT,
  readStoredRetailBranch,
  writeRetailBranchSelection,
} from "@/lib/retail-branch-selection";
import { formatPaisa } from "@/lib/money";

/** Profit/cost figures are null without the See profit tick. */
const fmtProfit = (v: number | null | undefined) =>
  v === null || v === undefined ? "—" : formatPaisa(v);
import { saleMethodDisplay } from "@/lib/retail-sales-page";
import {
  IconAccounting,
  IconAlert,
  IconBanknote,
  IconCustomers,
  IconInventory,
  IconOrders,
  IconReports,
} from "../../components/icons";
import {
  Card,
  EmptyNote,
  ErrorBox,
  PageHeader,
  Pill,
  StatCard,
  btnGhostCls,
  inputCls,
  selectCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  thCls,
  thNumCls,
  theadCls,
  trCls,
} from "../../components/ui";
import { ExportButtons } from "../components/ReportSections";
import { OriginTag } from "../components/OriginTag";
import DailySummaryButton from "../components/DailySummaryButton";
import { currentShiftDate } from "@/lib/retail-shift-time";
import { counterHistoryDrawerTotalPaisa } from "@/lib/retail-counter-history";
import {
  SESSIONS_AUTO_REFRESH_MS,
  shouldAutoRefreshSessions,
} from "@/lib/retail-sessions-autorefresh";
import { SessionCard } from "../day-close/EasyDayClose";
import { FilterDateRange, PremiumFilterBar } from "../components/PremiumFilterBar";
import { dateRangeLabel, shiftIsoDays } from "@/lib/retail-date-filter";

interface GroupRow {
  branch_id: string | null;
  branch_name: string | null;
  counter_no: number | null;
  bills: number;
  gross_paisa: number;
  gross_sales_paisa?: number;
  returns_paisa?: number;
  net_sales_paisa?: number;
  discount_paisa: number;
  total_paisa: number;
  cash_paisa: number;
  card_paisa: number;
  credit_paisa: number;
  split_paisa: number;
}
interface XonaDailyPoint {
  date: string;
  sales_paisa: number;
  profit_paisa: number | null;
  bills: number;
}
interface XonaWeekBar {
  label: string;
  start: string;
  end: string;
  sales_paisa: number;
  bills: number;
}
interface XonaTopProduct {
  product_id: string;
  product_name: string;
  revenue_paisa: number;
  units: number;
}
interface XonaBlock {
  month: string;
  total_sale_paisa: number;
  total_profit_estimate_paisa: number | null;
  pending_payment_paisa: number;
  total_expense_paisa: number;
  monthly: {
    total_sale_paisa: number;
    bills: number;
    prev_month_sale_paisa: number;
    change_pct: number | null;
    avg_daily_paisa: number;
  };
  daily: XonaDailyPoint[];
  monthly_weeks: XonaWeekBar[];
  top_products: XonaTopProduct[];
}
interface BusinessPeriod {
  sales_paisa: number;
  profit_paisa: number | null;
  bills: number;
}
interface BusinessBlock {
  periods: {
    yesterday: BusinessPeriod;
    last7Days: BusinessPeriod;
    thisMonth: BusinessPeriod;
    thisYear: BusinessPeriod;
  };
  today: {
    sales_paisa: number;
    profit_paisa: number | null;
    items_sold: number;
    bills: number;
  };
  balances: {
    customers_to_get_paisa: number;
    suppliers_to_give_paisa: number;
    total_expense_paisa: number;
    stock_value_paisa: number | null;
  };
  stock: {
    value_with_profit_paisa: number | null;
    wholesale_profit_paisa: number | null;
    profit_after_sale_paisa: number | null;
    profit_after_sale_wholesale_paisa: number | null;
  };
}
interface DashboardResponse {
  date: string;
  selected?: {
    from: string; to: string; bills: number;
    gross_sales_paisa: number; returns_paisa: number; net_sales_paisa: number;
    discount_paisa: number; total_paisa: number; cash_paisa: number;
    card_paisa: number; credit_paisa: number; split_paisa: number;
    profit_estimate_paisa: number | null; items_sold: number;
    cash_expenses_paisa: number; total_expenses_paisa: number;
    receiving_paisa: number; head_office_out_paisa: number;
    supplier_payments_paisa: number; customer_receipts_paisa: number;
  };
  counter_history_range?: { from: string; to: string };
  branches: { id: string; name: string }[];
  branch_filter: string;
  till_counter_no?: number | null;
  scope: {
    role: string;
    branch_id: string | null;
    cashier_user_id: string | null;
    cashier_scoped: boolean;
    branch_locked?: boolean;
  };
  business: BusinessBlock;
  xona: XonaBlock;
  today: {
    sales_count: number;
    gross_paisa: number;
  gross_sales_paisa?: number;
  returns_paisa?: number;
  net_sales_paisa?: number;
    discount_paisa: number;
    total_paisa: number;
    cash_paisa: number;
    cash_expenses_paisa?: number;
    receiving_paisa?: number;
    owner_cash_out_paisa?: number;
    expected_cash_paisa?: number;
    card_paisa: number;
    credit_paisa: number;
    split_paisa: number;
  };
  gross_profit_estimate_paisa: number | null;
  stock: {
    total_products: number;
    stock_value_paisa: number | null;
    low_stock_count: number;
    expiring_soon_count: number;
    expired_count: number;
    // (T9 3.3/3.4) Worst few by name for the dashboard cards.
    low_stock_items?: { name: string; total_qty: number; base_unit: string }[];
    expiring_items?: {
      name: string;
      nearest_expiry: string | null;
      total_qty: number;
      base_unit: string;
    }[];
  };
  credit: {
    total_outstanding_paisa: number;
    customers_over_limit: number;
    customers_with_balance: number;
  };
  recent_sales: {
    id: string;
    created_at: string;
    branch_name: string | null;
    counter_no: number;
    cashier_name: string | null;
    status: string;
    payment_method: string;
    split_legs?: { method: string; amountPaisa: number }[] | null;
    total_paisa: number;
  }[];
  sales_by_branch: GroupRow[];
  sales_by_counter: GroupRow[];
  counter_history?: {
    sessions: {
      id: string;
      branch_id: string | null;
      branch_name: string | null;
      counter_no: number;
      business_date: string;
      origin?: "live" | "offline";
      status: "open" | "closed";
      /** (Owner Dec 31, 2026) Shift Auto Close tag. */
      auto_closed?: boolean;
      opened_by_name: string | null;
      opened_by_username?: string | null;
      counted_by_name: string | null;
      opened_at: string | null;
      closed_at: string | null;
      opening_float_paisa: number;
      bills: number;
      net_sales_paisa: number;
      cash_sales_paisa: number;
      card_sales_paisa: number;
      credit_sales_paisa: number;
      jazzcash_sales_paisa: number;
      easypaisa_sales_paisa: number;
      bank_transfer_sales_paisa: number;
      cash_on_delivery_sales_paisa: number;
      expected_cash_paisa: number | null;
      counted_cash_paisa: number | null;
      variance_paisa: number | null;
      deposit_paisa: number;
      next_float_paisa: number | null;
      expenses_paisa: number;
      supplier_payments_paisa: number;
      customer_receipts_paisa: number;
      receiving_paisa: number;
      head_office_out_paisa: number;
      manual_return_refunds_paisa: number;
      safe_drops_paisa: number;
      bank_deposits_paisa: number;
      drawer_expected_paisa: number;
    }[];
    counters: {
      branch_id: string | null;
      branch_name: string | null;
      counter_no: number;
      user_name?: string | null;
      username?: string | null;
      staff_code?: string | null;
      sessions: number;
      open_sessions: number;
      bills: number;
      net_sales_paisa: number;
      cash_sales_paisa: number;
      card_sales_paisa: number;
      credit_sales_paisa: number;
      jazzcash_sales_paisa: number;
      easypaisa_sales_paisa: number;
      bank_transfer_sales_paisa: number;
      cash_on_delivery_sales_paisa: number;
      variance_paisa: number;
      expenses_paisa: number;
      supplier_payments_paisa: number;
      customer_receipts_paisa: number;
      receiving_paisa: number;
      head_office_out_paisa: number;
      last_business_date: string | null;
    }[];
    truncated?: boolean;
    limit?: number;
  };
  // (Phase B/D5) Per-branch stock value + credit outstanding (the
  // D2 gap): stock valued at batch cost, credit attributed FIFO
  // (credit sales carry their sale's branch; payments settle the
  // oldest lots first). May be absent on an older API response.
  stock_by_branch?: {
    branch_id: string | null;
    branch_name: string | null;
    stock_value_paisa: number | null;
    batch_count: number;
  }[];
  credit_by_branch?: {
    branch_id: string | null;
    branch_name: string | null;
    outstanding_paisa: number;
  }[];
  credit_unallocated_paisa?: number;
}
interface ReportRow extends GroupRow {
  key: string;
  date: string | null;
  bills: number;
  voids_count: number;
  voids_paisa: number;
}
interface ReportResponse {
  from: string;
  to: string;
  groupBy: string;
  branches: { id: string; name: string }[];
  branch_filter: string;
  rows: ReportRow[];
  totals: ReportRow;
}

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const SHORT_MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function monthLabel(month: string): string {
  const m = Number(month.slice(5, 7));
  return `${MONTH_NAMES[m - 1] ?? ""} ${month.slice(0, 4)}`.trim();
}

function shortDayLabel(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return date;
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()}`;
}

function shortDateLabel(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return date;
  return `${d.getUTCDate()} ${SHORT_MONTHS[d.getUTCMonth()]}`;
}

function fmtUnits(units: number): string {
  const n = Math.round(units * 1000) / 1000;
  return Number.isInteger(n) ? String(n) : String(n);
}

const toggleActiveCls =
  "rounded-lg bg-emerald-500/20 px-3 py-1.5 text-sm font-medium text-emerald-200 ring-1 ring-emerald-400/30";
const toggleIdleCls =
  "rounded-lg px-3 py-1.5 text-sm text-muted hover:text-ink";

/** Weekly Sales bar chart (Xona) — plain CSS bars, the same approach
 *  as the restaurant home dashboard's sales-by-hour chart. Weekly =
 *  the last 7 days, one bar per day; Monthly = this month grouped
 *  into Monday–Sunday weeks. The brightest bar is the peak; the
 *  footer total always matches the Total Sale card for the same
 *  period (last 7 days / this month). */
function WeeklySalesChart({
  daily,
  weeks,
}: {
  daily: XonaDailyPoint[];
  weeks: XonaWeekBar[];
}) {
  const [mode, setMode] = useState<"weekly" | "monthly">("weekly");
  const bars =
    mode === "weekly"
      ? daily.slice(-7).map((p) => ({
          label: shortDayLabel(p.date),
          title: `${p.date} — ${formatPaisa(p.sales_paisa)} · ${p.bills} bill${p.bills === 1 ? "" : "s"}`,
          value: p.sales_paisa,
        }))
      : weeks.map((w) => ({
          label: w.label,
          title: `${w.start} to ${w.end} — ${formatPaisa(w.sales_paisa)} · ${w.bills} bill${w.bills === 1 ? "" : "s"}`,
          value: w.sales_paisa,
        }));
  const max = Math.max(0, ...bars.map((b) => b.value));
  const total = bars.reduce((s, b) => s + b.value, 0);
  const peak = max > 0 ? bars.findIndex((b) => b.value === max) : -1;
  return (
    <Card
      title="Weekly Sales"
      action={
        <div className="flex items-center gap-1" role="group" aria-label="Bar chart period">
          <button
            type="button"
            className={mode === "weekly" ? toggleActiveCls : toggleIdleCls}
            aria-pressed={mode === "weekly"}
            onClick={() => setMode("weekly")}
          >
            Weekly
          </button>
          <button
            type="button"
            className={mode === "monthly" ? toggleActiveCls : toggleIdleCls}
            aria-pressed={mode === "monthly"}
            onClick={() => setMode("monthly")}
          >
            Monthly
          </button>
          <Link href="#sales-report" className={`${btnGhostCls} ml-2`}>
            View Report →
          </Link>
        </div>
      }
    >
      {bars.length === 0 || max === 0 ? (
        <EmptyNote>
          {mode === "weekly"
            ? "No sales in the last 7 days — completed sales appear here day by day."
            : "No sales this month yet — completed sales appear here week by week."}
        </EmptyNote>
      ) : (
        <>
          <div className="relative">
            <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-[168px]">
              {[25, 50, 75].map((pc) => (
                <span
                  key={pc}
                  className="absolute inset-x-0 border-t border-line/50"
                  style={{ top: `${pc}%` }}
                />
              ))}
            </div>
            <div className="relative flex h-[168px] items-end gap-[3px] border-b-2 border-line2">
              {bars.map((b, i) => (
                <div
                  key={`${b.label}-${i}`}
                  title={b.title}
                  className={`relative flex-1 rounded-t-md transition-colors duration-150 ${
                    i === peak
                      ? "bg-gradient-to-t from-emerald-600/80 to-emerald-400"
                      : "bg-gradient-to-t from-teal-500/25 to-teal-400/40 hover:from-teal-500/35 hover:to-teal-400/55"
                  }`}
                  style={{ height: `${Math.max(2, (b.value / max) * 92)}%` }}
                >
                  {/* Premium (Dec 1): the peak bar carries its
                      value; bars scale to 92% so the label has
                      headroom inside the chart. */}
                  {i === peak && (
                    <span className="tnum absolute -top-4 left-1/2 -translate-x-1/2 whitespace-nowrap text-[10px] font-bold text-emerald-300">
                      {formatPaisa(b.value)}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
          <div className="mt-1.5 flex gap-[3px]">
            {bars.map((b, i) => (
              <span key={`${b.label}-${i}`} className="flex-1 text-center text-[10px] leading-none text-faint">
                {b.label}
              </span>
            ))}
          </div>
          <p className="mt-3 text-xs text-faint">
            {mode === "weekly"
              ? `Last 7 days · total ${formatPaisa(total)} — the brightest bar is the peak day.`
              : `This month by week · total ${formatPaisa(total)} — matches the Total Sale card above.`}
          </p>
        </>
      )}
    </Card>
  );
}

/** Catmull-Rom → cubic Bézier smooth path through the points
 *  (Dec 1 premium charts). Pure geometry — the plotted points
 *  (and every dot/tooltip) stay on the real data. */
function smoothPath(pts: Array<{ x: number; y: number }>): string {
  if (pts.length === 0) return "";
  if (pts.length === 1) return `M ${pts[0].x},${pts[0].y}`;
  let d = `M ${pts[0].x},${pts[0].y}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${c1x},${c1y} ${c2x},${c2y} ${p2.x},${p2.y}`;
  }
  return d;
}

/** Daily Sales Analysis line chart (Xona) — inline SVG, two series:
 *  Sales (emerald) vs Profit estimate (amber), last 14 days. The
 *  profit line is the same estimate as the KPI cards (sales minus
 *  sold lines at current product cost). */
function DailySalesLineChart({ daily }: { daily: XonaDailyPoint[] }) {
  const points = daily.slice(-14);
  const maxSales = Math.max(0, ...points.map((p) => p.sales_paisa));
  if (points.length === 0 || maxSales === 0) {
    return (
      <Card title="Daily Sales Analysis">
        <EmptyNote>No sales in the last 14 days — completed sales appear here day by day.</EmptyNote>
      </Card>
    );
  }
  const W = 640;
  const H = 220;
  // PL/PR 8 -> 22 (Dec 5 responsive sweep): the first/last date
  // labels are middle-anchored on x(0)/x(last), so an 8px inset
  // clipped half the label at both SVG edges.
  const PL = 22;
  const PR = 22;
  const PT = 18;
  const PB = 26;
  const minProfit = Math.min(0, ...points.map((p) => p.profit_paisa ?? 0));
  const range = maxSales - minProfit || 1;
  const x = (i: number) =>
    points.length <= 1
      ? (W - PL - PR) / 2 + PL
      : PL + (i * (W - PL - PR)) / (points.length - 1);
  const y = (v: number) => PT + (1 - (v - minProfit) / range) * (H - PT - PB);
  const salesPts = points.map((p, i) => ({ x: x(i), y: y(p.sales_paisa) }));
  const profitPts = points.map((p, i) => ({ x: x(i), y: y(p.profit_paisa ?? 0) }));
  const salesPath = smoothPath(salesPts);
  const profitPath = smoothPath(profitPts);
  const last = points.length - 1;
  return (
    <Card
      title="Daily Sales Analysis"
      action={
        <span className="flex items-center gap-2 text-xs text-muted">
          <span className="flex items-center gap-1.5 rounded-full bg-inset px-2 py-0.5 ring-1 ring-inset ring-line">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-400" /> Sales
          </span>
          <span className="flex items-center gap-1.5 rounded-full bg-inset px-2 py-0.5 ring-1 ring-inset ring-line">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-amber-400" /> Profit (estimate)
          </span>
        </span>
      }
    >
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full"
        role="img"
        aria-label={`Daily sales vs profit for the last ${points.length} days; highest sales ${formatPaisa(maxSales)}`}
      >
        <defs>
          <linearGradient id="retail-daily-sales-area" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#5da88a" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#5da88a" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <line
            key={f}
            x1={PL}
            x2={W - PR}
            y1={PT + f * (H - PT - PB)}
            y2={PT + f * (H - PT - PB)}
            stroke="var(--color-line, #2a2f3a)"
            strokeOpacity={0.5}
            strokeDasharray={f === 1 ? undefined : "3 4"}
          />
        ))}
        {/* Premium (Dec 1): soft area under Sales + smooth curves;
            the dots below still sit on the real data points. */}
        <path
          d={`${salesPath} L ${x(last)},${y(minProfit)} L ${x(0)},${y(minProfit)} Z`}
          fill="url(#retail-daily-sales-area)"
          stroke="none"
        />
        <path
          d={profitPath}
          fill="none"
          stroke="#c9a86a"
          strokeWidth={2}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        <path
          d={salesPath}
          fill="none"
          stroke="#5da88a"
          strokeWidth={2.5}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        {/* Endpoint readouts — the latest day's real figures. */}
        <text
          x={x(last) - 6}
          y={Math.max(10, y(points[last].sales_paisa) - 8)}
          textAnchor="end"
          fontSize={10}
          fontWeight={700}
          fill="#5da88a"
        >
          {formatPaisa(points[last].sales_paisa)}
        </text>
        <text
          x={x(last) - 6}
          y={Math.min(H - PB - 2, y(points[last].profit_paisa ?? 0) + 14)}
          textAnchor="end"
          fontSize={10}
          fontWeight={700}
          fill="#c9a86a"
        >
          {fmtProfit(points[last].profit_paisa)}
        </text>
        {points.map((p, i) => (
          <g key={p.date}>
            <circle cx={x(i)} cy={y(p.profit_paisa ?? 0)} r={3} fill="#c9a86a">
              <title>{`${p.date} profit (estimate): ${fmtProfit(p.profit_paisa)}`}</title>
            </circle>
            <circle cx={x(i)} cy={y(p.sales_paisa)} r={3.5} fill="#5da88a">
              <title>{`${p.date}: sales ${formatPaisa(p.sales_paisa)} · profit (estimate) ${fmtProfit(p.profit_paisa)} · ${p.bills} bills`}</title>
            </circle>
            {i % 2 === 0 && (
              <text x={x(i)} y={H - 8} textAnchor="middle" fontSize={10} fill="var(--color-faint, #8a93a6)">
                {shortDateLabel(p.date)}
              </text>
            )}
          </g>
        ))}
      </svg>
      <p className="mt-3 text-xs text-faint">
        Last {points.length} days · highest day {formatPaisa(maxSales)}. Profit is the estimate — sales minus
        sold lines at current product cost.
      </p>
    </Card>
  );
}

/** Top Selling Products (Xona) — top 5 by revenue over the last 30
 *  days, ranked with a share bar against the best seller. */
function TopSellingProducts({ products }: { products: XonaTopProduct[] }) {
  const topRevenue = products.length > 0 ? products[0].revenue_paisa : 0;
  return (
    <Card title="Top Selling Products" action={<span className="text-sm text-muted">Last 30 days</span>}>
      {products.length === 0 ? (
        <EmptyNote>No completed sales in the last 30 days.</EmptyNote>
      ) : (
        <ul className="divide-y divide-line">
          {products.map((p, i) => (
            <li key={p.product_id} className="py-2.5">
              <div className="flex items-center gap-3">
                <span className="tnum w-5 shrink-0 text-sm font-bold text-faint">{i + 1}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-ink">{p.product_name}</span>
                  <span className="block text-xs text-faint">
                    ×{fmtUnits(p.units)} sold · {formatPaisa(p.revenue_paisa)}
                  </span>
                </span>
              </div>
              <div className="ml-8 mt-1.5 h-1.5 overflow-hidden rounded-full bg-line/60">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-emerald-600/80 to-emerald-400"
                  style={{ width: `${topRevenue > 0 ? Math.max(4, (p.revenue_paisa / topRevenue) * 100) : 0}%` }}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}


function fmtTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleTimeString("en-PK", { hour: "2-digit", minute: "2-digit" });
}

function MoneyCells({ row }: { row: GroupRow }) {
  return (
    <>
      <td className={tdNumCls}>{row.bills}</td>
      <td className={tdNumCls}>{formatPaisa(row.gross_sales_paisa ?? row.total_paisa)}</td>
      <td className={tdNumCls}>{formatPaisa(row.returns_paisa ?? 0)}</td>
      <td className={tdNumCls}>{formatPaisa(row.net_sales_paisa ?? row.total_paisa)}</td>
      <td className={tdNumCls}>{formatPaisa(row.discount_paisa)}</td>
      <td className={`${tdNumCls} text-emerald-600`}>{formatPaisa(row.cash_paisa)}</td>
      <td className={tdNumCls}>{formatPaisa(row.card_paisa)}</td>
      <td className={tdNumCls}>{formatPaisa(row.credit_paisa)}</td>
      <td className={tdNumCls}>{formatPaisa(row.split_paisa)}</td>
    </>
  );
}

const MONEY_HEADS = ["Bills", "Gross Sales", "Returns", "Net Sales", "Discount", "Cash (Cash+)", "Card", "Credit", "Split"];

// Connected Systems (owner Dec 17): Counter History on the main
// computer app lists every counter system connected to the main
// server, and the owner can connect / disconnect a counter from
// here. The desktop app supplies this through the preload bridge
// (window.offlineSetup); on the live web there is no bridge and
// the section only shows where to open it.
interface ConnectedSystemRow {
  key: string;
  name: string;
  hostname: string | null;
  address: string | null;
  version: string | null;
  lastSeenAt: string | null;
  connected: boolean;
  blocked: boolean;
  duplicateName?: boolean;
  // Account signed in on that counter (owner Dec 19). null =
  // unknown (older counter app). "Connected" alone only means
  // the computer is on the network; this is the login state.
  accountName?: string | null;
  accountUsername?: string | null;
  accountSignedIn?: boolean | null;
}
interface ConnectedSystemsState {
  role: string;
  main: {
    name: string;
    hostname: string | null;
    address: string | null;
    version: string | null;
    ownerReady: boolean;
    accountName?: string | null;
    accountUsername?: string | null;
  } | null;
  systems: ConnectedSystemRow[];
}
interface ConnectedSystemsBridge {
  connectedSystems?: () => Promise<ConnectedSystemsState>;
  setCounterAccess?: (
    key: string,
    allowed: boolean,
  ) => Promise<{ ok: boolean; error?: string; systems?: ConnectedSystemRow[] }>;
}
function connectedSystemsBridge(): ConnectedSystemsBridge | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { offlineSetup?: ConnectedSystemsBridge }).offlineSetup;
}
function formatLastSeen(value: string | null): string {
  if (!value) return "—";
  const when = new Date(value);
  if (Number.isNaN(when.getTime())) return value;
  const today = new Date();
  const sameDay =
    when.getFullYear() === today.getFullYear() &&
    when.getMonth() === today.getMonth() &&
    when.getDate() === today.getDate();
  const time = when.toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit" });
  if (sameDay) return `Today ${time}`;
  const day = when.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  return `${day}, ${time}`;
}
function versionLabel(version: string | null): string {
  if (!version) return "—";
  return /^\d/.test(version) ? `v${version}` : version;
}
// Username ID likha aaye (owner Dec 19: Owner 3 username ID
// Counter History + Connected Systems mein dikhe). Local login
// domains chhupa kar sirf ID: owner3@...local -> owner3.
function loginIdLabel(email: string | null | undefined): string | null {
  if (!email) return null;
  const clean = email.replace(/^deleted-\d+-/, "");
  const at = clean.lastIndexOf("@");
  if (at > 0 && /\.(local)$/i.test(clean.slice(at + 1))) return clean.slice(0, at);
  return clean;
}
function userIdentityLabel(name: string | null | undefined, email: string | null | undefined): string {
  const id = loginIdLabel(email);
  if (name && id && name.toLowerCase() !== id.toLowerCase()) return `${name} (${id})`;
  return name || id || "";
}

export default function DashboardApp({ mode = "overview" }: { mode?: "overview" | "counter_history" }) {
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  // Counter History tab (owner Dec 16): har counter/system ki
  // session history alag, exact, no mix.
  const dashboardTab = mode;
  const [historyCounter, setHistoryCounter] = useState<string>("all");
  const [historyPage, setHistoryPage] = useState(0);
  const [historyCardPage, setHistoryCardPage] = useState(0);
  const [sessionOpenFor, setSessionOpenFor] = useState<{ counterNo: number; branchId: string | null } | null>(null);
  const [counterLink, setCounterLink] = useState<{ role: string; connectedHost: string | null; savedMainIp: string | null } | null>(null);
  const [manualMainIp, setManualMainIp] = useState("");
  const [manualConnectStatus, setManualConnectStatus] = useState("");
  const [manualConnecting, setManualConnecting] = useState(false);
  useEffect(() => {
    if (mode !== "counter_history") return;
    const bridge = (window as unknown as { offlineSetup?: { counterStatus?: () => Promise<{ role: string; connectedHost: string | null; savedMainIp: string | null }> } }).offlineSetup;
    if (!bridge?.counterStatus) return;
    let live = true;
    const read = () => { void bridge.counterStatus?.().then((v) => { if (live) setCounterLink((cur) => (JSON.stringify(cur) === JSON.stringify(v) ? cur : v)); }).catch(() => {}); };
    read();
    const timer = window.setInterval(read, 20000);
    return () => { live = false; window.clearInterval(timer); };
  }, [mode]);
  // Connected Systems list (main computer app only): refreshed
  // every 5 seconds while the desktop bridge is present.
  const [connectedState, setConnectedState] = useState<ConnectedSystemsState | null>(null);
  const [systemsBridge, setSystemsBridge] = useState<"checking" | "none" | "present">("checking");
  const [systemsReadFailed, setSystemsReadFailed] = useState(false);
  const [systemsBusyKey, setSystemsBusyKey] = useState<string | null>(null);
  const [systemsError, setSystemsError] = useState("");
  const [disconnectTarget, setDisconnectTarget] = useState<ConnectedSystemRow | null>(null);
  const refreshConnectedSystems = useCallback(async () => {
    const bridge = connectedSystemsBridge();
    if (!bridge?.connectedSystems) { setSystemsBridge("none"); return; }
    setSystemsBridge("present");
    try {
      const next = await bridge.connectedSystems();
      setConnectedState((cur) => (JSON.stringify(cur) === JSON.stringify(next) ? cur : next));
      setSystemsReadFailed(false);
    } catch {
      // Keep the last list on screen; the next tick retries.
      setSystemsReadFailed(true);
    }
  }, []);
  useEffect(() => {
    if (mode !== "counter_history") return;
    const bridge = connectedSystemsBridge();
    if (!bridge?.connectedSystems) { setSystemsBridge("none"); return; }
    setSystemsBridge("present");
    void refreshConnectedSystems();
    const timer = window.setInterval(() => { void refreshConnectedSystems(); }, 20000);
    return () => window.clearInterval(timer);
  }, [mode, refreshConnectedSystems]);
  const setCounterAllowed = useCallback(async (system: ConnectedSystemRow, allowed: boolean) => {
    const bridge = connectedSystemsBridge();
    if (!bridge?.setCounterAccess) {
      setSystemsError("Connected systems are shown on the main computer app. Open Counter History on the main computer to connect or disconnect a counter.");
      setDisconnectTarget(null);
      return;
    }
    setSystemsBusyKey(system.key);
    setSystemsError("");
    try {
      const result = await bridge.setCounterAccess(system.key, allowed);
      if (!result.ok) {
        setSystemsError(result.error || `Could not ${allowed ? "connect" : "disconnect"} ${system.name}. Please try again.`);
      } else if (result.systems) {
        const systems = result.systems;
        setConnectedState((prev) => (prev ? { ...prev, systems } : prev));
      }
    } catch {
      setSystemsError(`Could not ${allowed ? "connect" : "disconnect"} ${system.name}. Please try again.`);
    } finally {
      setSystemsBusyKey(null);
      setDisconnectTarget(null);
      void refreshConnectedSystems();
    }
  }, [refreshConnectedSystems]);
  // (T9 3.6) Supplier payments due this week — its own fetch so
  // a failure never blanks the dashboard.
  const [paymentsDue, setPaymentsDue] = useState<{
    rows: {
      grn_id: string;
      grn_no: string;
      supplier_name: string;
      due_date: string;
      days_until_due: number;
      overdue: boolean;
      unpaid_paisa: number;
    }[];
    count: number;
    total_unpaid_paisa: number;
    overdue_count: number;
  } | null>(null);

  // Sales report controls.
  const [from, setFrom] = useState<string>(() => currentShiftDate());
  const [to, setTo] = useState<string>(() => currentShiftDate());
  // Counter History date filter (owner Dec 17): default last 30 days.
  const [chRange, setChRange] = useState(() => {
    const t = currentShiftDate();
    return { from: shiftIsoDays(t, -29), to: t };
  });
  const [groupBy, setGroupBy] = useState<"day" | "branch" | "counter">("day");
  const [report, setReport] = useState<ReportResponse | null>(null);
  const [reportError, setReportError] = useState<string | null>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportKey, setReportKey] = useState(0);
  // (D2) Branch picker: "all" or one branch id. Shown only when
  // the tenant has more than one branch — a single-branch bakery
  // never sees a picker. It filters the dashboard's sales figures
  // and the sales report below (stock value, credit and expenses
  // stay chain-wide — see the API header note). (Dec 8, 2026 —
  // Branch Switcher) The header switcher owns the selection: this
  // picker follows it and writes through the same shared selection
  // so the header badge stays in sync. A fresh device starts on
  // "all" until the switcher resolves Branch 1.
  const [branch, setBranchState] = useState<string>(() => {
    if (typeof window === "undefined") return "all";
    const url = new URLSearchParams(window.location.search).get("branch");
    return url ?? readStoredRetailBranch() ?? "all";
  });
  const setBranch = useCallback((next: string) => {
    setBranchState(next);
    writeRetailBranchSelection(next);
  }, []);
  useEffect(() => {
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (typeof detail === "string" && detail !== "") setBranchState(detail);
    };
    window.addEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
    return () =>
      window.removeEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
  }, []);

  const dataRef = useRef<DashboardResponse | null>(null);
  const loadCore = useCallback(async () => {
    const params = new URLSearchParams({ from, to, ch_from: chRange.from, ch_to: chRange.to, section: mode });
    if (branch !== "all") params.set("branch", branch);
    try {
      const res = await apiGet<DashboardResponse>(`/api/retail/dashboard?${params.toString()}`);
      dataRef.current = res;
      setData(res);
      setError(null);
    } catch (e) {
      const message = e instanceof Error ? e.message : "Failed to load the dashboard";
      // Branch guard (owner Dec 16): stale branch id after live
      // import — fall back to all branches / Branch 1 instead of
      // a khali dashboard. Back/dashboard hamesha kaam kare.
      if (branch !== "all" && /branch/i.test(message)) {
        setBranch("all");
        return;
      }
      throw e instanceof Error ? e : new Error(message);
    }
  }, [branch, from, to, chRange, mode, setBranch]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      await loadCore();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load the dashboard");
    } finally {
      setLoading(false);
    }
  }, [loadCore]);

  useEffect(() => {
    void load();
  }, [load, reloadKey]);

  // (owner Dec 28, 2026) Auto-refresh — ONLY this page
  // (Counter History / Sessions). Every 20 seconds the same
  // data reloads silently in the background: counters'
  // sessions, sales, expected drawer and the session history
  // stay current without the owner ever pressing refresh.
  // Silent means: no loading spinner, no scroll reset, no
  // focus change — the figures simply update in place (the
  // history pagination is clamped in render, so a data swap
  // can never strand the page). A tick is SKIPPED while the
  // tab is hidden, while a popup on this page is open (the
  // session-open / disconnect-confirm states), or while the
  // owner is typing in a field — the next tick lands the data
  // instead. A failed tick keeps the last good data on screen
  // and says nothing. No other page auto-refreshes.
  const silentLoad = useCallback(async () => {
    try {
      await loadCore();
    } catch (e) {
      if (!dataRef.current) {
        setError(e instanceof Error ? e.message : "Failed to load the dashboard");
      }
    }
  }, [loadCore]);
  useEffect(() => {
    if (mode !== "counter_history") return;
    const timer = window.setInterval(() => {
      const active = document.activeElement;
      if (
        !shouldAutoRefreshSessions({
          documentHidden: document.hidden,
          popupOpen: sessionOpenFor !== null || disconnectTarget !== null,
          activeElementTag: active ? active.tagName : null,
        })
      ) {
        return;
      }
      void silentLoad();
    }, SESSIONS_AUTO_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [mode, silentLoad, sessionOpenFor, disconnectTarget]);

  // Header refresh button: re-fetch the dashboard figures in place.
  useRetailRefresh(() => load());

  useEffect(() => {
    if (mode !== "overview") return;
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{
          rows: {
            grn_id: string;
            grn_no: string;
            supplier_name: string;
            due_date: string;
            days_until_due: number;
            overdue: boolean;
            unpaid_paisa: number;
          }[];
          count: number;
          total_unpaid_paisa: number;
          overdue_count: number;
        }>("/api/retail/suppliers/payments-due");
        if (live) setPaymentsDue(res);
      } catch {
        if (live) setPaymentsDue(null);
      }
    })();
    return () => {
      live = false;
    };
  }, [reloadKey, mode]);

  const loadReport = useCallback(async () => {
    setReportLoading(true);
    try {
      const query = new URLSearchParams({ from, to, groupBy });
      if (branch !== "all") query.set("branch", branch);
      const res = await apiGet<ReportResponse>(
        `/api/retail/reports/sales?${query.toString()}`,
      );
      setReport(res);
      setReportError(null);
    } catch (e) {
      setReportError(e instanceof Error ? e.message : "Failed to load the sales report");
    } finally {
      setReportLoading(false);
    }
  }, [from, to, groupBy, branch]);

  useEffect(() => {
    if (mode === "overview") void loadReport();
  }, [loadReport, reportKey, mode]);

  const alerts: { label: string; href: string; tone: "amber" | "red" }[] = [];
  if (data) {
    if (data.stock.low_stock_count > 0) {
      alerts.push({
        label: `${data.stock.low_stock_count} product${data.stock.low_stock_count === 1 ? "" : "s"} at low stock`,
        href: "/retail/stock",
        tone: "amber",
      });
    }
    if (data.stock.expiring_soon_count > 0) {
      alerts.push({
        label: `${data.stock.expiring_soon_count} product${data.stock.expiring_soon_count === 1 ? "" : "s"} expiring soon`,
        href: "/retail/stock",
        tone: "amber",
      });
    }
    if (data.stock.expired_count > 0) {
      alerts.push({
        label: `${data.stock.expired_count} product${data.stock.expired_count === 1 ? "" : "s"} with expired stock`,
        href: "/retail/stock",
        tone: "red",
      });
    }
    if (data.credit.customers_over_limit > 0) {
      alerts.push({
        label: `${data.credit.customers_over_limit} customer${data.credit.customers_over_limit === 1 ? "" : "s"} over the credit limit`,
        href: "/retail/credit",
        tone: "red",
      });
    }
  }

  return (
    <div className="retail-neat retail-fit">
      <PageHeader
        title={mode === "counter_history" ? "Counter History" : "Retail Dashboard"}
        back="sidebar"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {data && data.branches.length > 1 && !data.scope.cashier_scoped && !data.scope.branch_locked && (
              <label className="flex items-center gap-2 text-sm text-muted">
                Branch
                <select
                  className={selectCls}
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                >
                  <option value="all">All branches</option>
                  {data.branches.map((b) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </label>
            )}
            <button type="button" className={btnGhostCls} onClick={() => setReloadKey((k) => k + 1)}>
              Refresh
            </button>
            {/* (T9 3.5) One-tap WhatsApp daily summary to the
                owner's number — hidden when no number is on
                record. */}
            <DailySummaryButton />
            {/* (DoE Train B) Dashboard export: the same tables as
                this screen — today's summary, this month, balances,
                per-branch and recent sales — as CSV, PDF and Excel.
                The branch query follows the picker above, so the
                file matches the figures on screen. */}
            <ExportButtons
              base="/api/retail/exports/dashboard"
              query={branch === "all" ? "" : `branch=${encodeURIComponent(branch)}`}
            />
          </div>
        }
      />

      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {error && !data && !loading && (() => {
        const permissionDenied = /permission|See reports|not allowed/i.test(error);
        return (
        <div className="mx-auto mt-8 max-w-md rounded-3xl border border-[#bfa06f]/50 bg-[#faf8f5] p-6 text-center shadow-xl">
          <p className="text-base font-black text-[#5d3a36]">{permissionDenied ? "Dashboard is not allowed for this account" : "Dashboard could not load"}</p>
          <p className="mt-2 text-sm font-medium text-[#5c4633]">{permissionDenied ? "Ask the owner to tick Dashboard / See reports for you in Users. Your shop data is safe." : "Your shop data is safe."}</p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            {permissionDenied ? (
              <>
                <button type="button" className="rounded-xl bg-gradient-to-r from-[#7d423c] to-[#9c554d] px-4 py-2.5 text-sm font-black text-white ring-1 ring-[#bfa06f]/70" onClick={() => { window.location.href = "/retail/counter"; }}>
                  Go to Sale
                </button>
                <button type="button" className="rounded-xl border border-[#ddd3c4] bg-white px-4 py-2.5 text-sm font-extrabold text-[#5d3a36]" onClick={() => { window.location.href = "/retail/day-close"; }}>
                  Shift Close
                </button>
              </>
            ) : (
              <>
                <button type="button" className="rounded-xl bg-gradient-to-r from-[#7d423c] to-[#9c554d] px-4 py-2.5 text-sm font-black text-white ring-1 ring-[#bfa06f]/70" onClick={() => { setBranch("all"); setReloadKey((k) => k + 1); }}>
                  Open Branch 1 / All
                </button>
                <button type="button" className="rounded-xl border border-[#ddd3c4] bg-white px-4 py-2.5 text-sm font-extrabold text-[#5d3a36]" onClick={() => window.history.back()}>
                  Back
                </button>
              </>
            )}
          </div>
        </div>
        );
      })()}
      {data && dashboardTab !== "counter_history" && data.scope.cashier_scoped && (
        <p className="mt-4 rounded-xl border border-line bg-panel px-4 py-3 text-sm text-muted">
          Showing only your own sales at your branch — other branches and cashiers are hidden from this view. Stock value and credit outstanding below are your branch&apos;s.
        </p>
      )}
      {data && dashboardTab !== "counter_history" && data.scope.branch_locked && !data.scope.cashier_scoped && (
        <p className="mt-4 rounded-xl border border-line bg-panel px-4 py-3 text-sm text-muted">
          Showing your branch only — branch switching is the owner&apos;s right.
        </p>
      )}
      {data && dashboardTab !== "counter_history" && branch !== "all" && !data.scope.branch_locked && (
        <p className="mt-4 rounded-xl border border-line bg-panel px-4 py-3 text-sm text-muted">
          Showing {data.branches.find((b) => b.id === branch)?.name ?? "one branch"} only — today&apos;s sales, profit estimate, recent sales and this month&apos;s figures are that branch&apos;s, as are the per-branch stock value and credit cards. Expenses are the whole chain&apos;s.
        </p>
      )}
      {loading && !data && <p className="mt-4 text-sm text-muted">Loading dashboard…</p>}

      {data && dashboardTab === "counter_history" && (() => {
        // One screen, no scroll (owner Dec 17): har till ka
        // complete latest-session My Today record upar compact
        // cards me, neeche Session History compact table
        // pagination ke sath — expense / payment li-di sab yahin.
        const allSessions = data.counter_history?.sessions ?? [];
        const visibleCounters = (data.counter_history?.counters ?? []).filter(
          (c) => historyCounter === "all" || historyCounter === `${c.branch_id ?? ""}::${c.counter_no}`,
        );
        const visibleSessions = allSessions.filter(
          (x) => historyCounter === "all" || historyCounter === `${x.branch_id ?? ""}::${x.counter_no}`,
        );
        const PAGE = 5;
        const pageCount = Math.max(1, Math.ceil(visibleSessions.length / PAGE));
        const page = Math.min(historyPage, pageCount - 1);
        const pageSessions = visibleSessions.slice(page * PAGE, page * PAGE + PAGE);
        // One screen at 1366x768 even with many till identities:
        // four complete cards per page, then the paginated table.
        const CARD_PAGE = 4;
        const cardPageCount = Math.max(1, Math.ceil(visibleCounters.length / CARD_PAGE));
        const cardPage = Math.min(historyCardPage, cardPageCount - 1);
        const pageCounters = visibleCounters.slice(cardPage * CARD_PAGE, cardPage * CARD_PAGE + CARD_PAGE);
        const stat = (label: string, value: string, tone = "text-ink") => (
          <div key={label} className="min-w-0">
            {/* Owner Dec 19: "EasyPaisa/Bank/COD" box se bahar nikal
                raha tha — label hamesha apne box ke andar wrap ho,
                lamba word card ko chaura na kare. */}
            <p className="whitespace-pre-line break-words text-[9px] font-semibold uppercase leading-tight text-faint" title={label.replace("\n", " ")}>{label}</p>
            <p className={`truncate text-xs font-extrabold tnum ${tone}`} title={value}>{value}</p>
          </div>
        );
        const minus = (v: number) => (v > 0 ? `−${formatPaisa(v)}` : formatPaisa(0));
        const diff = (v: number | null) =>
          v === null ? "—" : `${v < 0 ? "−" : v > 0 ? "+" : ""}${formatPaisa(Math.abs(v))}`;
        const th = "whitespace-nowrap px-1 py-0.5 text-left text-[9px] font-bold uppercase tracking-wide text-faint";
        const thN = `${th} text-right`;
        const td = "whitespace-nowrap px-1 py-0.5 text-ink2";
        const tdN = `${td} text-right tnum`;
        const exportCsv = () => {
          const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
          const rs = (paisa: number) => (paisa / 100).toFixed(2);
          const head = ["Date","Branch","Till","Opened By","Status","Opening","Bills","Net Sales","Cash+","Card","Credit","JazzCash","EasyPaisa","Bank Transfer","COD","Expense-","Supplier-","Customer+","Receiving+","Head Office-","Refund-","Safe Drop-","Bank Deposit-","Expected Drawer","Counted","Difference"];
          const lines = visibleSessions.map((x) => [x.business_date, x.branch_name ?? "", tillLabel(x.counter_no), userIdentityLabel(x.opened_by_name, x.opened_by_username), x.status, rs(x.opening_float_paisa), x.bills, rs(x.net_sales_paisa), rs(x.cash_sales_paisa), rs(x.card_sales_paisa), rs(x.credit_sales_paisa), rs(x.jazzcash_sales_paisa), rs(x.easypaisa_sales_paisa), rs(x.bank_transfer_sales_paisa), rs(x.cash_on_delivery_sales_paisa), rs(-x.expenses_paisa), rs(-x.supplier_payments_paisa), rs(x.customer_receipts_paisa), rs(x.receiving_paisa), rs(-x.head_office_out_paisa), rs(-x.manual_return_refunds_paisa), rs(-x.safe_drops_paisa), rs(-x.bank_deposits_paisa), rs(x.drawer_expected_paisa), x.counted_cash_paisa === null ? "" : rs(x.counted_cash_paisa), x.variance_paisa === null ? "" : rs(x.variance_paisa)].map(esc).join(","));
          const tot = (f: (x: typeof visibleSessions[number]) => number) => visibleSessions.reduce((sum, x) => sum + f(x), 0);
          lines.push(["Total","","","","",rs(tot((x)=>x.opening_float_paisa)),tot((x)=>x.bills),rs(tot((x)=>x.net_sales_paisa)),rs(tot((x)=>x.cash_sales_paisa)),rs(tot((x)=>x.card_sales_paisa)),rs(tot((x)=>x.credit_sales_paisa)),rs(tot((x)=>x.jazzcash_sales_paisa)),rs(tot((x)=>x.easypaisa_sales_paisa)),rs(tot((x)=>x.bank_transfer_sales_paisa)),rs(tot((x)=>x.cash_on_delivery_sales_paisa)),rs(-tot((x)=>x.expenses_paisa)),rs(-tot((x)=>x.supplier_payments_paisa)),rs(tot((x)=>x.customer_receipts_paisa)),rs(tot((x)=>x.receiving_paisa)),rs(-tot((x)=>x.head_office_out_paisa)),rs(-tot((x)=>x.manual_return_refunds_paisa)),rs(-tot((x)=>x.safe_drops_paisa)),rs(-tot((x)=>x.bank_deposits_paisa)),rs(counterHistoryDrawerTotalPaisa(visibleSessions)),"",""].map(esc).join(","));
          const blob = new Blob([[head.map(esc).join(","), ...lines].join("\n")], { type: "text/csv" });
          const a = document.createElement("a");
          a.href = URL.createObjectURL(blob);
          a.download = `counter-history-${chRange.from}-to-${chRange.to}.csv`;
          a.click();
          URL.revokeObjectURL(a.href);
        };
        // Connected Systems section: main server + every counter
        // system, with Connect / Disconnect per counter. Only the
        // main computer app can read or change this (desktop
        // bridge); live web and counter systems see the note.
        const showSystems = systemsBridge === "present" && connectedState?.role === "main";
        const systemRows = connectedState?.systems ?? [];
        const connectedCount = systemRows.filter((s) => s.connected && !s.blocked).length;
        const sTh = "whitespace-nowrap px-2 py-1 text-left text-[9px] font-bold uppercase tracking-wide text-faint";
        const sTd = "whitespace-nowrap px-2 py-1 text-ink2";
        const statusCell = (tone: "green" | "grey" | "red", label: string) => (
          <span className="inline-flex items-center gap-1.5 font-bold">
            <span
              aria-hidden="true"
              className={`h-2 w-2 shrink-0 rounded-full ${tone === "green" ? "bg-emerald-500 shadow-[0_0_0_3px_rgba(16,185,129,0.18)]" : tone === "red" ? "bg-red-500 shadow-[0_0_0_3px_rgba(239,68,68,0.16)]" : "bg-slate-400"}`}
            />
            <span className={tone === "green" ? "text-emerald-600" : tone === "red" ? "text-red-600" : "text-muted"}>{label}</span>
          </span>
        );
        const connectedSystemsSection = (
          <>
            <section className="overflow-hidden rounded-2xl border border-amber-500/40 bg-panel shadow-sm" aria-label="Connected systems">
              <div className="h-1 bg-gradient-to-r from-[#7d423c] via-[#9c4a44] to-[#c9a86a]" aria-hidden="true" />
              <div className="p-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm font-black text-ink">Connected Systems</h2>
                  <span className="rounded-full bg-red-700 px-2.5 py-1 text-[11px] font-extrabold tracking-wide text-white">
                    Main Computer
                  </span>
                  {showSystems && (
                    <span className="ml-auto text-[11px] font-semibold text-muted">
                      {systemRows.length === 0
                        ? "No counter systems yet"
                        : `${connectedCount} of ${systemRows.length} counter${systemRows.length === 1 ? "" : "s"} connected`}
                    </span>
                  )}
                </div>
                {systemsError && (
                  <p className="mt-1.5 rounded-lg border border-red-500/30 bg-red-500/10 px-2 py-1 text-[11px] font-bold text-red-600" role="alert">
                    {systemsError}
                  </p>
                )}
                {!showSystems ? (
                  <p className="mt-1.5 text-xs font-semibold text-muted">
                    {systemsBridge === "present" && !connectedState && !systemsReadFailed
                      ? "Checking connected systems…"
                      : systemsBridge === "present" && !connectedState && systemsReadFailed
                        ? "Connected systems could not be read on this computer. Automatic checking is still ON."
                        : "Connected systems are shown on the main computer app. Open Counter History on the main computer to connect or disconnect a counter."}
                  </p>
                ) : (
                  <div className="mt-1.5 overflow-x-auto rounded-xl border border-line">
                    <table className="w-full text-[11px]">
                      <thead className={theadCls}>
                        <tr>
                          <th className={sTh}>System</th>
                          <th className={sTh}>Computer</th>
                          <th className={sTh}>IP Address</th>
                          <th className={sTh}>Version</th>
                          <th className={sTh}>Status</th>
                          <th className={sTh}>Account</th>
                          <th className={sTh}>Last Seen</th>
                          <th className={`${sTh} text-right`}>Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr className={`${trCls} bg-amber-500/[0.06]`}>
                          <td className={`${sTd} font-extrabold text-ink`}>
                            {connectedState?.main?.name || "Main computer"}
                            <span className="ml-1.5 inline-block rounded-full bg-red-700 px-2 py-0.5 align-middle text-[11px] font-extrabold tracking-wide text-white">
                              Main Computer
                            </span>
                          </td>
                          <td className={sTd}>{connectedState?.main?.hostname || "—"}</td>
                          <td className={`${sTd} tnum`}>{connectedState?.main?.address || "—"}</td>
                          <td className={`${sTd} tnum`}>{versionLabel(connectedState?.main?.version ?? null)}</td>
                          <td className={sTd}>
                            {statusCell("green", connectedState?.main?.ownerReady ? "Connected · Owner signed in" : "Connected · Owner not signed in")}
                          </td>
                          <td className={sTd}>
                            {connectedState?.main?.ownerReady
                              ? statusCell("green", `${userIdentityLabel(connectedState?.main?.accountName, connectedState?.main?.accountUsername) || "Owner"} signed in`)
                              : statusCell("red", "Owner not signed in")}
                          </td>
                          <td className={sTd}>Now</td>
                          <td className={`${sTd} text-right font-semibold text-muted`}>This computer</td>
                        </tr>
                        {systemRows.length === 0 ? (
                          <tr className={trCls}>
                            <td className={`${sTd} text-muted`} colSpan={8}>
                              No counter systems have connected yet. A counter appears here after it connects to this main computer.
                            </td>
                          </tr>
                        ) : (
                          systemRows.map((system) => {
                            const busy = systemsBusyKey === system.key;
                            return (
                              <tr key={system.key} className={trCls}>
                                <td className={`${sTd} font-extrabold text-ink`}>
                                  {system.name}
                                  {system.duplicateName && (
                                    <span
                                      className="ml-1.5 rounded-full bg-red-500/15 px-1.5 py-px text-[9px] font-extrabold uppercase tracking-wide text-red-600 ring-1 ring-red-500/40"
                                      title="Another system has the same counter name. Every counter system must have its own name and its own counter user, or the accounts will look mixed."
                                    >
                                      Same name as another system
                                    </span>
                                  )}
                                </td>
                                <td className={sTd}>{system.hostname || "—"}</td>
                                <td className={`${sTd} tnum`}>{system.address || "—"}</td>
                                <td className={`${sTd} tnum`}>{versionLabel(system.version)}</td>
                                <td className={sTd}>
                                  {system.blocked
                                    ? statusCell("red", "Disconnected by owner")
                                    : system.connected
                                      ? statusCell("green", "Connected")
                                      : statusCell("grey", "Not connected")}
                                </td>
                                <td className={sTd}>
                                  {!system.connected || system.blocked
                                    ? statusCell("grey", "—")
                                    : system.accountSignedIn === true
                                      ? statusCell("green", userIdentityLabel(system.accountName, system.accountUsername) ? `${userIdentityLabel(system.accountName, system.accountUsername)} signed in` : "Signed in")
                                      : system.accountSignedIn === false
                                        ? statusCell("red", "Not signed in")
                                        : statusCell("grey", "—")}
                                </td>
                                <td className={sTd}>{system.connected && !system.blocked ? "Now" : formatLastSeen(system.lastSeenAt)}</td>
                                <td className={`${sTd} text-right`}>
                                  {system.blocked ? (
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => void setCounterAllowed(system, true)}
                                      className="rounded-lg bg-emerald-600 px-3 py-1 text-[11px] font-extrabold text-white shadow-sm transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
                                    >
                                      {busy ? "Connecting…" : "Connect"}
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => setDisconnectTarget(system)}
                                      className="rounded-lg border border-red-500/60 bg-transparent px-3 py-1 text-[11px] font-extrabold text-red-600 transition hover:bg-red-500/10 disabled:cursor-not-allowed disabled:opacity-60"
                                    >
                                      {busy ? "Disconnecting…" : "Disconnect"}
                                    </button>
                                  )}
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </section>
            {disconnectTarget && (
              <div
                className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 am-overlay"
                role="dialog"
                aria-modal="true"
                aria-label={`Disconnect ${disconnectTarget.name}`}
                onClick={() => { if (!systemsBusyKey) setDisconnectTarget(null); }}
              >
                <div
                  className="w-full max-w-md overflow-hidden rounded-2xl border border-amber-500/40 bg-panel shadow-xl"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="h-1 bg-gradient-to-r from-[#7d423c] via-[#9c4a44] to-[#c9a86a]" aria-hidden="true" />
                  <div className="p-4">
                    <h2 className="text-base font-black text-ink">Disconnect {disconnectTarget.name}?</h2>
                    <p className="mt-1.5 text-sm font-medium text-muted">
                      Its screen will show Main server disconnected and the POS cannot be used there until you connect it again.
                    </p>
                    <div className="mt-4 flex justify-end gap-2">
                      <button
                        type="button"
                        className={btnGhostCls}
                        disabled={systemsBusyKey === disconnectTarget.key}
                        onClick={() => setDisconnectTarget(null)}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        autoFocus
                        disabled={systemsBusyKey === disconnectTarget.key}
                        onClick={() => void setCounterAllowed(disconnectTarget, false)}
                        className="rounded-lg bg-red-700 px-4 py-2 text-sm font-extrabold text-white shadow-sm transition hover:bg-red-800 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {systemsBusyKey === disconnectTarget.key ? "Disconnecting…" : "Disconnect"}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </>
        );
        return (
          <div className="mt-2 flex flex-col gap-2">
            <PremiumFilterBar
              title="Date"
              resultText={dateRangeLabel(chRange, data.date)}
              hasActiveFilters={chRange.from !== shiftIsoDays(data.date, -29) || chRange.to !== data.date}
              onClear={() => { setChRange({ from: shiftIsoDays(data.date, -29), to: data.date }); setHistoryPage(0); }}
              actions={<button type="button" className={btnGhostCls} onClick={exportCsv}>Export CSV</button>}
            >
              <FilterDateRange
                range={chRange}
                onChange={(r) => { if (r.from && r.to && r.from <= r.to) { setChRange(r); setHistoryPage(0); setHistoryCardPage(0); } }}
              />
            </PremiumFilterBar>
            <div className="flex flex-wrap items-center gap-2">
              {counterLink && (
                <div className="flex flex-wrap items-center gap-1.5" aria-label="Counter connection">
                  <span className={`rounded-full px-2 py-1 text-[11px] font-extrabold ${counterLink.role === "main" || counterLink.connectedHost ? "bg-emerald-500/15 text-emerald-700" : "bg-red-500/15 text-red-700"}`}>
                    {counterLink.role === "main" ? "Main computer · Connected" : counterLink.connectedHost ? `Connected to main ${counterLink.connectedHost}` : "Not connected to main"}
                  </span>
                  {counterLink.role === "counter" && (
                    <>
                      <input
                        className="h-8 w-32 rounded-lg border border-line bg-panel px-2 text-xs font-bold text-ink"
                        value={manualMainIp}
                        onChange={(e) => setManualMainIp(e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Enter") (e.currentTarget.nextElementSibling as HTMLButtonElement | null)?.click(); }}
                        placeholder={counterLink.savedMainIp || "Main IP"}
                        aria-label="Main computer IP"
                      />
                      <button
                        type="button"
                        className={btnGhostCls}
                        disabled={manualConnecting}
                        onClick={async () => {
                          const ip = manualMainIp.trim() || counterLink.savedMainIp || "";
                          if (!ip) { setManualConnectStatus("Enter the main computer IP."); return; }
                          setManualConnecting(true);
                          try {
                            const bridge = (window as unknown as { offlineSetup?: { setManualMain?: (ip: string) => Promise<{ ok: boolean; status: string }>; counterStatus?: () => Promise<{ role: string; connectedHost: string | null; savedMainIp: string | null }> } }).offlineSetup;
                            const result = await bridge?.setManualMain?.(ip);
                            setManualConnectStatus(result?.status || "Connection check complete.");
                            const next = await bridge?.counterStatus?.();
                            if (next) setCounterLink(next);
                          } catch {
                            setManualConnectStatus("Connection check failed. Automatic checking is still ON.");
                          } finally { setManualConnecting(false); }
                        }}
                      >
                        {manualConnecting ? "Connecting…" : "Connect"}
                      </button>
                      <button
                        type="button"
                        className={btnGhostCls}
                        onClick={async () => {
                          const bridge = (window as unknown as { offlineSetup?: { counterRetry?: () => Promise<boolean>; counterStatus?: () => Promise<{ role: string; connectedHost: string | null; savedMainIp: string | null }> } }).offlineSetup;
                          await bridge?.counterRetry?.().catch(() => false);
                          const next = await bridge?.counterStatus?.().catch(() => null);
                          if (next) setCounterLink(next);
                          setManualConnectStatus("Connection check complete. Automatic checking is still ON.");
                        }}
                      >
                        Retry
                      </button>
                    </>
                  )}
                  {manualConnectStatus && <span className="text-[11px] font-bold text-muted">{manualConnectStatus}</span>}
                </div>
              )}
              <label className="ml-auto flex items-center gap-2 text-sm text-muted">
                Counter
                <select
                  className={selectCls}
                  value={historyCounter}
                  onChange={(e) => { setHistoryCounter(e.target.value); setHistoryPage(0); setHistoryCardPage(0); }}
                  aria-label="Counter history filter"
                >
                  <option value="all">All counters</option>
                  {(data.counter_history?.counters ?? []).map((c) => (
                    <option key={`${c.branch_id ?? ""}::${c.counter_no}`} value={`${c.branch_id ?? ""}::${c.counter_no}`}>
                      {c.branch_name ? `${c.branch_name} · ` : ""}{tillLabel(c.counter_no)}{userIdentityLabel(c.user_name, c.username) ? ` · ${userIdentityLabel(c.user_name, c.username)}` : ""}
                    </option>
                  ))}
                </select>
              </label>
              {cardPageCount > 1 && (
                <div className="flex items-center gap-1" aria-label="Till card pages">
                  <button type="button" className={btnGhostCls} disabled={cardPage <= 0} onClick={() => setHistoryCardPage(cardPage - 1)}>← Tills</button>
                  <span className="text-[11px] font-bold text-muted">{cardPage + 1}/{cardPageCount}</span>
                  <button type="button" className={btnGhostCls} disabled={cardPage >= cardPageCount - 1} onClick={() => setHistoryCardPage(cardPage + 1)}>Tills →</button>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-4">
              {pageCounters.map((c) => {
                const latest = allSessions.find(
                  (x) => x.branch_id === c.branch_id && x.counter_no === c.counter_no,
                );
                return (
                  <section key={`${c.branch_id ?? ""}::${c.counter_no}`} className="min-w-0 overflow-hidden rounded-2xl border border-line bg-panel p-2 shadow-sm">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <h2 className="shrink-0 text-base font-black text-ink">{tillLabel(c.counter_no)}</h2>
                      <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-extrabold ${c.open_sessions > 0 ? "bg-emerald-500/15 text-emerald-600" : "bg-slate-500/15 text-slate-600"}`}>
                        {c.open_sessions > 0 ? "Session ON" : "Session OFF"}
                      </span>
                      <span className="order-last w-full min-w-0 truncate text-[11px] font-semibold text-muted" title={userIdentityLabel(c.user_name, c.username)}>
                        {userIdentityLabel(c.user_name, c.username) || (latest ? userIdentityLabel(latest.opened_by_name, latest.opened_by_username) : "")}{latest ? ` · ${latest.business_date === data.date ? "Today" : latest.business_date}` : c.branch_name ? ` · ${c.branch_name}` : ""}
                      </span>
                      {c.open_sessions === 0 && (data.scope.role === "owner" || data.scope.role === "supervisor" || data.till_counter_no === c.counter_no) && (
                        <button
                          type="button"
                          className="shrink-0 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-extrabold text-white shadow-sm transition hover:bg-emerald-700"
                          onClick={() => setSessionOpenFor({ counterNo: c.counter_no, branchId: c.branch_id })}
                        >
                          Open Session
                        </button>
                      )}
                    </div>
                    {latest ? (
                      <>
                        <div className="mt-1.5 grid grid-cols-4 gap-x-2 gap-y-1">
                          {stat("Opening", formatPaisa(latest.opening_float_paisa))}
                          {stat("Bills", String(latest.bills))}
                          {stat("Net Sales", formatPaisa(latest.net_sales_paisa))}
                          {stat("Cash Sale +", formatPaisa(latest.cash_sales_paisa), "text-emerald-600")}
                          {stat("Card", formatPaisa(latest.card_sales_paisa))}
                          {stat("Credit", formatPaisa(latest.credit_sales_paisa))}
                          {stat("JazzCash", formatPaisa(latest.jazzcash_sales_paisa))}
                          {stat("EasyPaisa\nBank/COD", formatPaisa(latest.easypaisa_sales_paisa + latest.bank_transfer_sales_paisa + latest.cash_on_delivery_sales_paisa))}
                          {stat("Expense -", minus(latest.expenses_paisa), "text-red-600")}
                          {stat("Supplier -", minus(latest.supplier_payments_paisa), "text-red-600")}
                          {stat("Customer +", formatPaisa(latest.customer_receipts_paisa), "text-emerald-600")}
                          {stat("Receiving +", formatPaisa(latest.receiving_paisa), "text-emerald-600")}
                          {stat("Head Office -", minus(latest.head_office_out_paisa), "text-red-600")}
                          {stat("Return -", minus(latest.manual_return_refunds_paisa), "text-red-600")}
                        </div>
                        <div className="mt-1.5 flex items-end justify-between gap-2 border-t border-line pt-1.5">
                          <div>
                            <p className="text-[10px] font-semibold uppercase tracking-wide text-faint">Expected Drawer</p>
                            <p className="text-lg font-black leading-tight text-ink tnum">{formatPaisa(latest.drawer_expected_paisa)}</p>
                          </div>
                          <div className="text-right text-[11px] font-semibold text-muted">
                            <p>Counted {latest.counted_cash_paisa === null ? "—" : formatPaisa(latest.counted_cash_paisa)}</p>
                            <p className={latest.variance_paisa !== null && latest.variance_paisa < 0 ? "font-extrabold text-red-600" : latest.variance_paisa !== null && latest.variance_paisa > 0 ? "font-extrabold text-emerald-600" : ""}>
                              Difference {diff(latest.variance_paisa)}
                            </p>
                          </div>
                        </div>
                      </>
                    ) : (
                      <p className="mt-2 text-xs text-muted">No session in this date range.</p>
                    )}
                    <p className="mt-1.5 text-[10px] leading-tight text-faint">
                      {latest ? `Safe Drop −${formatPaisa(latest.safe_drops_paisa)} · Bank Deposit −${formatPaisa(latest.bank_deposits_paisa)} · ` : ""}{dateRangeLabel(chRange, data.date)}: {c.sessions} sessions · {c.bills} bills · Net {formatPaisa(c.net_sales_paisa)} · Expense −{formatPaisa(c.expenses_paisa)} · Supplier −{formatPaisa(c.supplier_payments_paisa)}
                    </p>
                  </section>
                );
              })}
            </div>

            {connectedSystemsSection}

            <section className="rounded-2xl border border-line bg-panel p-2 shadow-sm">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-black text-ink">Session History</h2>
                <span className="text-[11px] font-semibold text-muted">
                  {visibleSessions.length === 0 ? "0 sessions" : `${page * PAGE + 1}–${Math.min(visibleSessions.length, page * PAGE + PAGE)} of ${visibleSessions.length} sessions`}
                </span>
                {data.counter_history?.truncated && (
                  <span className="text-[11px] font-bold text-red-600">
                    Showing latest {data.counter_history.limit ?? 300} sessions — narrow the date range for older sessions.
                  </span>
                )}
                <div className="ml-auto flex items-center gap-1">
                  <button type="button" className={btnGhostCls} disabled={page <= 0} onClick={() => setHistoryPage(page - 1)}>← Prev</button>
                  <span className="text-[11px] font-bold text-muted">{page + 1}/{pageCount}</span>
                  <button type="button" className={btnGhostCls} disabled={page >= pageCount - 1} onClick={() => setHistoryPage(page + 1)}>Next →</button>
                </div>
              </div>
              {visibleSessions.length === 0 ? (
                <EmptyNote>No counter sessions in this date range.</EmptyNote>
              ) : (
                <div className="mt-1.5 overflow-x-auto rounded-xl border border-line">
                  <table className="w-full text-[10px]">
                    <thead className={theadCls}>
                      <tr>
                        <th className={th}>Date</th>
                        <th className={th}>Branch</th>
                        <th className={th}>Till</th>
                        <th className={th}>Opened By</th>
                        <th className={th}>Status</th>
                        <th className={thN}>Opening</th>
                        <th className={thN}>Bills</th>
                        <th className={thN}>Net Sales</th>
                        <th className={thN} title="Cash sale (Cash+)">Cash+</th>
                        <th className={thN}>Card</th>
                        <th className={thN}>Credit</th>
                        <th className={thN} title="JazzCash + EasyPaisa + Bank Transfer + COD">Other</th>
                        <th className={thN} title="Expense (Cash-)">Exp-</th>
                        <th className={thN} title="Supplier payment (Cash-)">Supp-</th>
                        <th className={thN} title="Customer receipt (Cash+)">Rcpt+</th>
                        <th className={thN} title="Receiving (Cash+)">Recv+</th>
                        <th className={thN} title="Head Office (Cash-)">HO-</th>
                        <th className={thN} title="Return refund (Cash-)">Refund-</th>
                        <th className={thN} title="Safe drop (Cash-)">Safe-</th>
                        <th className={thN} title="Bank deposit (Cash-)">Bank-</th>
                        <th className={thN}>Expected</th>
                        <th className={thN}>Counted</th>
                        <th className={thN}>Diff</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pageSessions.map((x) => (
                        <tr key={x.id} className={trCls}>
                          <td className={td}>{x.business_date}</td>
                          <td className={td}>{x.branch_name ?? "—"}</td>
                          <td className={`${td} font-bold text-ink`}>{tillLabel(x.counter_no)} <OriginTag origin={x.origin} /></td>
                          <td className={td}>{userIdentityLabel(x.opened_by_name, x.opened_by_username) || "—"}</td>
                          <td className={td}>
                            <Pill tone={x.status === "open" ? "green" : "neutral"}>{x.status === "open" ? "ON" : "Closed"}</Pill>
                            {x.auto_closed ? (
                              <span className="ml-1.5 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-bold text-amber-600">Auto closed</span>
                            ) : null}
                          </td>
                          <td className={tdN}>{formatPaisa(x.opening_float_paisa)}</td>
                          <td className={tdN}>{x.bills}</td>
                          <td className={tdN}>{formatPaisa(x.net_sales_paisa)}</td>
                          <td className={`${tdN} font-bold text-emerald-600`}>{formatPaisa(x.cash_sales_paisa)}</td>
                          <td className={tdN}>{formatPaisa(x.card_sales_paisa)}</td>
                          <td className={tdN}>{formatPaisa(x.credit_sales_paisa)}</td>
                          <td className={tdN}>{formatPaisa(x.jazzcash_sales_paisa + x.easypaisa_sales_paisa + x.bank_transfer_sales_paisa + x.cash_on_delivery_sales_paisa)}</td>
                          <td className={`${tdN} text-red-600`}>{minus(x.expenses_paisa)}</td>
                          <td className={`${tdN} text-red-600`}>{minus(x.supplier_payments_paisa)}</td>
                          <td className={`${tdN} text-emerald-600`}>{formatPaisa(x.customer_receipts_paisa)}</td>
                          <td className={`${tdN} text-emerald-600`}>{formatPaisa(x.receiving_paisa)}</td>
                          <td className={`${tdN} text-red-600`}>{minus(x.head_office_out_paisa)}</td>
                          <td className={`${tdN} text-red-600`}>{minus(x.manual_return_refunds_paisa)}</td>
                          <td className={`${tdN} text-red-600`}>{minus(x.safe_drops_paisa)}</td>
                          <td className={`${tdN} text-red-600`}>{minus(x.bank_deposits_paisa)}</td>
                          <td className={`${tdN} font-extrabold text-ink`}>{formatPaisa(x.drawer_expected_paisa)}</td>
                          <td className={tdN}>{x.counted_cash_paisa === null ? "—" : formatPaisa(x.counted_cash_paisa)}</td>
                          <td className={`${tdN} font-bold ${x.variance_paisa !== null && x.variance_paisa < 0 ? "text-red-600" : x.variance_paisa !== null && x.variance_paisa > 0 ? "text-emerald-600" : ""}`}>{diff(x.variance_paisa)}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      {(() => {
                        const tot = (f: (x: typeof visibleSessions[number]) => number) => visibleSessions.reduce((sum, x) => sum + f(x), 0);
                        return (
                          <tr className="border-t border-line2 font-extrabold text-ink">
                            <td className={td} colSpan={5}>Total · {visibleSessions.length} sessions</td>
                            <td className={tdN}>{formatPaisa(tot((x) => x.opening_float_paisa))}</td>
                            <td className={tdN}>{tot((x) => x.bills)}</td>
                            <td className={tdN}>{formatPaisa(tot((x) => x.net_sales_paisa))}</td>
                            <td className={`${tdN} text-emerald-600`}>{formatPaisa(tot((x) => x.cash_sales_paisa))}</td>
                            <td className={tdN}>{formatPaisa(tot((x) => x.card_sales_paisa))}</td>
                            <td className={tdN}>{formatPaisa(tot((x) => x.credit_sales_paisa))}</td>
                            <td className={tdN}>{formatPaisa(tot((x) => x.jazzcash_sales_paisa + x.easypaisa_sales_paisa + x.bank_transfer_sales_paisa + x.cash_on_delivery_sales_paisa))}</td>
                            <td className={`${tdN} text-red-600`}>{minus(tot((x) => x.expenses_paisa))}</td>
                            <td className={`${tdN} text-red-600`}>{minus(tot((x) => x.supplier_payments_paisa))}</td>
                            <td className={`${tdN} text-emerald-600`}>{formatPaisa(tot((x) => x.customer_receipts_paisa))}</td>
                            <td className={`${tdN} text-emerald-600`}>{formatPaisa(tot((x) => x.receiving_paisa))}</td>
                            <td className={`${tdN} text-red-600`}>{minus(tot((x) => x.head_office_out_paisa))}</td>
                            <td className={`${tdN} text-red-600`}>{minus(tot((x) => x.manual_return_refunds_paisa))}</td>
                            <td className={`${tdN} text-red-600`}>{minus(tot((x) => x.safe_drops_paisa))}</td>
                            <td className={`${tdN} text-red-600`}>{minus(tot((x) => x.bank_deposits_paisa))}</td>
                            <td className={tdN}>{formatPaisa(counterHistoryDrawerTotalPaisa(visibleSessions))}</td>
                            <td className={tdN}>—</td>
                            <td className={tdN}>—</td>
                          </tr>
                        );
                      })()}
                    </tfoot>
                  </table>
                </div>
              )}
            </section>
          </div>
        );
      })()}
      {sessionOpenFor && data && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 am-overlay" role="dialog" aria-modal="true" aria-label={`Open session ${tillLabel(sessionOpenFor.counterNo)}`}>
          <div className="w-full max-w-xl">
            <div className="mb-2 flex justify-end">
              <button type="button" className={btnGhostCls} onClick={() => setSessionOpenFor(null)}>Close</button>
            </div>
            <SessionCard
              date={data.date}
              counterNo={sessionOpenFor.counterNo}
              manageCounter
              branchId={sessionOpenFor.branchId ?? "all"}
              compact
              onAlreadyOpen={() => { setSessionOpenFor(null); setReloadKey((k) => k + 1); }}
              onChanged={() => { setSessionOpenFor(null); setReloadKey((k) => k + 1); }}
            />
          </div>
        </div>
      )}
      {data && dashboardTab === "overview" && (
        <div className="retail-scroll mt-2 flex flex-col gap-4">
          {/* Date filter (owner Dec 17): Today / Yesterday / Last 7
              days / This month / apni date — neeche wale cards aur
              Sales Report isi range ke figures dikhate hain. */}
          <PremiumFilterBar
            title="Date"
            resultText={dateRangeLabel({ from, to }, data.date)}
            hasActiveFilters={from !== data.date || to !== data.date}
            onClear={() => { setFrom(data.date); setTo(data.date); }}
          >
            <FilterDateRange
              range={{ from, to }}
              onChange={(r) => { if (r.from && r.to && r.from <= r.to) { setFrom(r.from); setTo(r.to); } }}
            />
          </PremiumFilterBar>
          {/* Period cards (Xona §3a) — above the Xona month
              view, in Xona's order: period cards, today's
              performance, balances, then stock values. Every figure
              shows Rs 0 / 0 when there is nothing to count — no
              permanent "Loading..." on empty states. Profit is the
              estimate everywhere (sales minus sold lines at current
              product cost). */}
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {(
              [
                ["Yesterday", data.business.periods.yesterday],
                ["Last 7 Days", data.business.periods.last7Days],
                ["This Month", data.business.periods.thisMonth],
                ["This Year", data.business.periods.thisYear],
              ] as const
            ).map(([label, period]) => (
              <StatCard
                key={label}
                label={label}
                value={formatPaisa(period.sales_paisa)}
                sub={`${period.profit_paisa !== null && period.profit_paisa !== undefined ? `Total Profit (estimate) ${fmtProfit(period.profit_paisa)} · ` : ""}${period.bills} bill${period.bills === 1 ? "" : "s"}`}
                icon={<IconBanknote className="h-[18px] w-[18px]" />}
              />
            ))}
          </div>

          <p className="text-xs font-semibold uppercase tracking-wider text-faint">
            Performance · {dateRangeLabel({ from, to }, data.date)}
          </p>
          {(() => {
            const sel = data.selected;
            const bills = sel?.bills ?? data.business.today.bills;
            const minus = (v: number) => (v > 0 ? `−${formatPaisa(v)}` : formatPaisa(0));
            return (
              <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                <StatCard label="Net Sales" value={formatPaisa(sel?.net_sales_paisa ?? data.business.today.sales_paisa)} sub={`${bills} bill${bills === 1 ? "" : "s"} · Gross ${formatPaisa(sel?.gross_sales_paisa ?? 0)} · Discount ${formatPaisa(sel?.discount_paisa ?? 0)} · Returns ${formatPaisa(sel?.returns_paisa ?? 0)}`} icon={<IconBanknote className="h-[18px] w-[18px]" />} />
                {(sel ? sel.profit_estimate_paisa : data.business.today.profit_paisa) !== null && (sel ? sel.profit_estimate_paisa : data.business.today.profit_paisa) !== undefined && (<StatCard label="Total Profit (Estimate)" value={fmtProfit(sel ? sel.profit_estimate_paisa : data.business.today.profit_paisa)} sub="Sales minus sold lines at current product cost" icon={<IconReports className="h-[18px] w-[18px]" />} />)}
                <StatCard label="Items Sold" value={fmtUnits(sel?.items_sold ?? data.business.today.items_sold)} sub={`${bills} bill${bills === 1 ? "" : "s"} · quantity sold`} icon={<IconOrders className="h-[18px] w-[18px]" />} />
                <StatCard label="Expenses" value={minus(sel?.total_expenses_paisa ?? 0)} sub={`Cash expense ${minus(sel?.cash_expenses_paisa ?? 0)}`} icon={<IconAccounting className="h-[18px] w-[18px]" />} />
                <StatCard label="Cash Sale (Cash+)" value={formatPaisa(sel?.cash_paisa ?? 0)} sub={`Customer receipts +${formatPaisa(sel?.customer_receipts_paisa ?? 0)} · Receiving +${formatPaisa(sel?.receiving_paisa ?? 0)}`} icon={<IconBanknote className="h-[18px] w-[18px]" />} />
                <StatCard label="Card" value={formatPaisa(sel?.card_paisa ?? 0)} sub={`Credit ${formatPaisa(sel?.credit_paisa ?? 0)} · Split ${formatPaisa(sel?.split_paisa ?? 0)}`} icon={<IconBanknote className="h-[18px] w-[18px]" />} />
                <StatCard label="Supplier Payments" value={minus(sel?.supplier_payments_paisa ?? 0)} sub="Cash paid to suppliers in this date range" icon={<IconCustomers className="h-[18px] w-[18px]" />} />
                <StatCard label="Head Office" value={minus(sel?.head_office_out_paisa ?? 0)} sub="Cash paid to Head Office in this date range" icon={<IconAccounting className="h-[18px] w-[18px]" />} />
              </div>
            );
          })()}

          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <StatCard
              label="Customers Balance To Get"
              value={formatPaisa(data.business.balances.customers_to_get_paisa)}
              sub="Credit ledger — what customers still owe us"
              icon={<IconCustomers className="h-[18px] w-[18px]" />}
            />
            <StatCard
              label="Payable"
              value={formatPaisa(data.business.balances.suppliers_to_give_paisa)}
              sub="Supplier — received purchases minus payments and returns"
              icon={<IconCustomers className="h-[18px] w-[18px]" />}
            />
            <StatCard
              label="Total Expenses (All Time)"
              value={formatPaisa(data.business.balances.total_expense_paisa)}
              sub="All active expenses, all time, all categories"
              icon={<IconAccounting className="h-[18px] w-[18px]" />}
            />
            <StatCard
              label="Total Stock Value (No Profit)"
              value={fmtProfit(data.business.balances.stock_value_paisa)}
              sub="On-hand stock at batch cost"
              icon={<IconInventory className="h-[18px] w-[18px]" />}
            />
          </div>

          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <StatCard
              label="Total Stock Value With Profit"
              value={fmtProfit(data.business.stock.value_with_profit_paisa)}
              sub="On-hand stock at sale prices"
              icon={<IconInventory className="h-[18px] w-[18px]" />}
            />
            <StatCard
              label="Total Stock Value Wholesale Profit"
              value={fmtProfit(data.business.stock.wholesale_profit_paisa)}
              sub="On-hand stock at wholesale prices"
              icon={<IconInventory className="h-[18px] w-[18px]" />}
            />
            <StatCard
              label="Profit After Sale (Sale Price)"
              value={fmtProfit(data.business.stock.profit_after_sale_paisa)}
              sub="Sale-price stock value minus batch cost"
              icon={<IconReports className="h-[18px] w-[18px]" />}
            />
            <StatCard
              label="Profit After Sale (Wholesale)"
              value={fmtProfit(data.business.stock.profit_after_sale_wholesale_paisa)}
              sub="Wholesale stock value minus batch cost"
              icon={<IconReports className="h-[18px] w-[18px]" />}
            />
          </div>

          {/* (T9 3.3/3.4) Stock alerts — the worst few low-stock and
              expiring items by name, from the same fetchStock rows
              the counts above use. Low stock links to Purchase
              Suggestions (the reorder math lives there); expiring
              links to Markdown for clearance pricing. */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Card
              title="Low Stock"
              action={
                <a
                  href="/retail/purchase-suggestions"
                  className="text-sm font-semibold text-emerald-400 hover:underline"
                >
                  Purchase Suggestions →
                </a>
              }
            >
              {data.stock.low_stock_count === 0 ? (
                <EmptyNote>No product is at its low-stock level.</EmptyNote>
              ) : (
                <>
                  <p className="text-sm text-muted">
                    {data.stock.low_stock_count} product
                    {data.stock.low_stock_count === 1 ? "" : "s"} at or below the
                    low-stock level — lowest first:
                  </p>
                  <ul className="mt-2 divide-y divide-line">
                    {(data.stock.low_stock_items ?? []).map((s) => (
                      <li key={s.name} className="flex items-center justify-between py-2">
                        <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">
                          {s.name}
                        </span>
                        <span className="tnum text-sm text-muted">
                          {fmtUnits(s.total_qty)} {s.base_unit} left
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </Card>
            <Card
              title="Expiring Soon"
              action={
                <span className="flex gap-3">
                  <a
                    href="/retail/stock/markdown"
                    className="text-sm font-semibold text-emerald-400 hover:underline"
                  >
                    Markdown →
                  </a>
                  <a
                    href="/retail/stock"
                    className="text-sm font-semibold text-emerald-400 hover:underline"
                  >
                    Stock →
                  </a>
                </span>
              }
            >
              {data.stock.expiring_soon_count === 0 && data.stock.expired_count === 0 ? (
                <EmptyNote>Nothing is expiring soon and no stock has expired.</EmptyNote>
              ) : (
                <>
                  <p className="text-sm text-muted">
                    {data.stock.expiring_soon_count} product
                    {data.stock.expiring_soon_count === 1 ? "" : "s"} expiring soon
                    {data.stock.expired_count > 0
                      ? ` · ${data.stock.expired_count} with expired stock`
                      : ""}
                    {" — nearest expiry first:"}
                  </p>
                  <ul className="mt-2 divide-y divide-line">
                    {(data.stock.expiring_items ?? []).map((s) => (
                      <li key={s.name} className="flex items-center justify-between py-2">
                        <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">
                          {s.name}
                        </span>
                        <span className="tnum text-sm text-muted">
                          {fmtUnits(s.total_qty)} {s.base_unit} · expires{" "}
                          {s.nearest_expiry ? shortDateLabel(s.nearest_expiry) : "—"}
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </Card>
          </div>

          {/* (T9 3.6) Supplier payments due this week — the same
              FIFO list the Suppliers page shows in full. */}
          {paymentsDue && (
            <Card
              title="Payments Due This Week"
              action={
                <a
                  href="/retail/suppliers"
                  className="text-sm font-semibold text-emerald-400 hover:underline"
                >
                  Suppliers →
                </a>
              }
            >
              {paymentsDue.count === 0 ? (
                <EmptyNote>No supplier payment is due in the next 7 days.</EmptyNote>
              ) : (
                <>
                  <p className="text-sm text-muted">
                    {paymentsDue.count} payment{paymentsDue.count === 1 ? "" : "s"} due
                    {paymentsDue.overdue_count > 0
                      ? ` (${paymentsDue.overdue_count} overdue)`
                      : ""}{" "}
                    — total {formatPaisa(paymentsDue.total_unpaid_paisa)} unpaid.
                  </p>
                  <ul className="mt-2 divide-y divide-line">
                    {paymentsDue.rows.slice(0, 3).map((r) => (
                      <li key={r.grn_id} className="flex items-center justify-between py-2">
                        <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">
                          {r.supplier_name}
                          <span className="text-muted">
                            {" "}
                            · {r.grn_no || "GRN"} · due {shortDateLabel(r.due_date)}
                            {r.overdue ? ` (overdue ${Math.abs(r.days_until_due)}d)` : ""}
                          </span>
                        </span>
                        <span className="tnum text-sm font-semibold text-ink">
                          {formatPaisa(r.unpaid_paisa)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </Card>
          )}

          {/* Xona month view (Phase 1) — this month's KPIs, charts and
              top products. The figures below it ("Today") are the
              pre-existing dashboard, kept as-is. */}
          <p className="text-xs font-semibold uppercase tracking-wider text-faint">
            This month · {monthLabel(data.xona.month)}
          </p>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <StatCard
              label="Net Sales"
              value={formatPaisa(data.xona.total_sale_paisa)}
              sub={`${data.xona.monthly.bills} bills this month · ${monthLabel(data.xona.month)}`}
              icon={<IconBanknote className="h-[18px] w-[18px]" />}
            />
            {data.xona.total_profit_estimate_paisa !== null && data.xona.total_profit_estimate_paisa !== undefined && (
            <StatCard
              label="Total Profit (Estimate)"
              value={fmtProfit(data.xona.total_profit_estimate_paisa)}
              sub="This month's sales minus sold lines at current product cost"
              icon={<IconReports className="h-[18px] w-[18px]" />}
            />
            )}
            <StatCard
              label="Pending Payment"
              value={formatPaisa(data.xona.pending_payment_paisa)}
              sub={`${data.credit.customers_with_balance} customers with an outstanding credit balance`}
              icon={<IconCustomers className="h-[18px] w-[18px]" />}
              alert={data.credit.customers_over_limit > 0}
            />
            <StatCard
              label="Total Expense"
              value={formatPaisa(data.xona.total_expense_paisa)}
              sub={
                data.xona.total_expense_paisa === 0
                  ? "No expenses recorded this month"
                  : "Active manual expenses this month (AUTO categories excluded)"
              }
              icon={<IconAccounting className="h-[18px] w-[18px]" />}
            />
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <div className="lg:col-span-2">
              <WeeklySalesChart daily={data.xona.daily} weeks={data.xona.monthly_weeks} />
            </div>
            <Card
              title="Monthly Net Sales"
              action={<span className="text-sm text-muted">{monthLabel(data.xona.month)}</span>}
            >
              <p className="text-3xl font-bold tracking-tight text-ink">
                {formatPaisa(data.xona.monthly.total_sale_paisa)}
              </p>
              <p className="mt-1 text-sm text-muted">
                {data.xona.monthly.bills} bills · avg {formatPaisa(data.xona.monthly.avg_daily_paisa)} / day
              </p>
              <div className="mt-4 space-y-2 border-t border-line pt-4 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted">Last month</span>
                  <span className="tnum font-medium text-ink">
                    {formatPaisa(data.xona.monthly.prev_month_sale_paisa)}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted">Change vs last month</span>
                  {data.xona.monthly.change_pct === null ? (
                    <span className="text-muted">— no sales last month</span>
                  ) : (
                    <Pill tone={data.xona.monthly.change_pct >= 0 ? "green" : "red"}>
                      {data.xona.monthly.change_pct >= 0 ? "+" : ""}
                      {data.xona.monthly.change_pct}%
                    </Pill>
                  )}
                </div>
              </div>
              <p className="mt-4 text-xs text-faint">
                {data.xona.total_profit_estimate_paisa !== null && data.xona.total_profit_estimate_paisa !== undefined ? "Profit for the month is on the Total Profit card above; expenses are on the Total Expense" : "Expenses are on the Total Expense"}
                card.{" "}
                <Link href="#sales-report" className="font-medium text-accent hover:underline">
                  View Report →
                </Link>
              </p>
            </Card>
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <div className="lg:col-span-2">
              <DailySalesLineChart daily={data.xona.daily} />
            </div>
            <TopSellingProducts products={data.xona.top_products} />
          </div>

          <p className="text-xs font-semibold uppercase tracking-wider text-faint">Today · {data.date}</p>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <StatCard
              label="Net Sales"
              value={formatPaisa(data.today.net_sales_paisa ?? data.today.total_paisa)}
              sub={`${data.today.sales_count} bills · Gross Sales ${formatPaisa(data.today.gross_sales_paisa ?? data.today.total_paisa)} · Returns ${formatPaisa(data.today.returns_paisa ?? 0)}`}
              icon={<IconBanknote className="h-[18px] w-[18px]" />}
            />
            <StatCard
              label="Gross Profit (Estimate)"
              value={fmtProfit(data.gross_profit_estimate_paisa)}
              sub="Today's total minus sold lines at current product cost"
              icon={<IconReports className="h-[18px] w-[18px]" />}
            />
            <StatCard
              label="Stock Value"
              value={fmtProfit(data.stock.stock_value_paisa)}
              sub={`${data.stock.total_products} products · at batch cost`}
              icon={<IconInventory className="h-[18px] w-[18px]" />}
            />
            <StatCard
              label="Receivable"
              value={formatPaisa(data.credit.total_outstanding_paisa)}
              sub={`${data.credit.customers_with_balance} customers with a balance`}
              icon={<IconCustomers className="h-[18px] w-[18px]" />}
              alert={data.credit.customers_over_limit > 0}
            />
            <StatCard label="Cash Today" value={formatPaisa(data.today.cash_paisa)} sub={`Cash sale (Cash+) − Expenses (Cash-) ${formatPaisa(data.today.cash_expenses_paisa ?? 0)} + Receiving (Cash+) ${formatPaisa(data.today.receiving_paisa ?? 0)} − Head Office (Cash-) ${formatPaisa(data.today.owner_cash_out_paisa ?? 0)} = Expected in drawer ${formatPaisa(data.today.expected_cash_paisa ?? data.today.cash_paisa)}`} icon={<IconBanknote className="h-[18px] w-[18px]" />} />
            <StatCard label="Card Today" value={formatPaisa(data.today.card_paisa)} sub="Card payments" icon={<IconAccounting className="h-[18px] w-[18px]" />} />
            <StatCard label="Credit Sales Today" value={formatPaisa(data.today.credit_paisa)} sub="Booked to the credit ledger" icon={<IconCustomers className="h-[18px] w-[18px]" />} />
            <StatCard label="Split Today" value={formatPaisa(data.today.split_paisa)} sub="Split bills total (counted in the methods above)" icon={<IconOrders className="h-[18px] w-[18px]" />} />
          </div>

          {alerts.length > 0 && (
            <div className="flex flex-wrap gap-2" role="status">
              {alerts.map((a) => (
                <Link
                  key={a.label}
                  href={a.href}
                  className={`inline-flex items-center gap-2 rounded-lg border px-3.5 py-2 text-sm font-medium transition hover:brightness-125 ${
                    a.tone === "red"
                      ? "border-red-500/30 bg-red-500/[0.08] text-red-200"
                      : "border-amber-500/30 bg-amber-500/[0.08] text-amber-200"
                  }`}
                >
                  <IconAlert className="h-4 w-4" />
                  {a.label}
                  <span aria-hidden="true">→</span>
                </Link>
              ))}
            </div>
          )}

          {/* Per-branch KPI cards (D2, department_store) — one card
              per branch with today's net total, bills and cash. The
              cards sum to the consolidated "Today" figures above.
              A single-branch shop has one row in the table below
              instead, so the cards only render for a chain. */}
          {data.sales_by_branch.length > 1 && (
            <div>
              <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-faint">
                Today · Per-branch
              </p>
              <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                {data.sales_by_branch.map((row) => (
                  <StatCard
                    key={row.branch_id ?? "branch"}
                    label={row.branch_name ?? "Unknown branch"}
                    value={formatPaisa(row.total_paisa)}
                    sub={`${row.bills} bill${row.bills === 1 ? "" : "s"} · Cash (Cash+) ${formatPaisa(row.cash_paisa)}`}
                    icon={<IconBanknote className="h-[18px] w-[18px]" />}
                  />
                ))}
              </div>
            </div>
          )}

          {/* Per-branch stock value + credit outstanding (D5) — the
              D2 gap. Stock is valued at batch cost; credit is the
              FIFO-attributed outstanding (see the API note). The
              branches' stock values sum to the chain stock value,
              and Σ branch credit + the unallocated remainder equals
              the chain outstanding. */}
          {(data.stock_by_branch ?? []).length > 1 && (
            <div>
              <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-faint">
                Stock value · Per-branch
              </p>
              <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                {(data.stock_by_branch ?? []).map((row) => (
                  <StatCard
                    key={row.branch_id ?? "branch"}
                    label={row.branch_name ?? "Unknown branch"}
                    value={fmtProfit(row.stock_value_paisa)}
                    sub={`${row.batch_count} batch${row.batch_count === 1 ? "" : "es"} in stock`}
                    icon={<IconInventory className="h-[18px] w-[18px]" />}
                  />
                ))}
              </div>
            </div>
          )}
          {(data.credit_by_branch ?? []).length > 1 && (
            <div>
              <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-faint">
                Credit outstanding · Per-branch
              </p>
              <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                {(data.credit_by_branch ?? []).map((row) => (
                  <StatCard
                    key={row.branch_id ?? "branch"}
                    label={row.branch_name ?? "Unknown branch"}
                    value={formatPaisa(row.outstanding_paisa)}
                    sub="Credit sales at this branch, less payments applied oldest-first"
                    icon={<IconCustomers className="h-[18px] w-[18px]" />}
                  />
                ))}
              </div>
              {(data.credit_unallocated_paisa ?? 0) !== 0 && (
                <p className="mt-2 text-xs text-muted">
                  Unallocated credit {formatPaisa(data.credit_unallocated_paisa ?? 0)} — payments
                  with no open credit-sale lot to settle (e.g. advance payments taken before any sale).
                </p>
              )}
            </div>
          )}

          <Card title="Sales by Branch" action={<span className="text-sm text-muted">Today · {data.date}</span>}>
            {data.sales_by_branch.length === 0 ? (
              <EmptyNote>No sales were recorded today.</EmptyNote>
            ) : (
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Branch</th>
                      {MONEY_HEADS.map((h) => (
                        <th key={h} className={thNumCls}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.sales_by_branch.map((row) => (
                      <tr key={row.branch_id ?? "branch"} className={trCls}>
                        <td className={tdCls}>{row.branch_name ?? "Unknown branch"}</td>
                        <MoneyCells row={row} />
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card title="Sales by Counter" action={<span className="text-sm text-muted">Today · {data.date}</span>}>
            {data.sales_by_counter.length === 0 ? (
              <EmptyNote>No sales were recorded today.</EmptyNote>
            ) : (
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Counter</th>
                      {MONEY_HEADS.map((h) => (
                        <th key={h} className={thNumCls}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.sales_by_counter.map((row) => (
                      <tr key={`${row.branch_id ?? ""}::${row.counter_no ?? "counter"}`} className={trCls}>
                        <td className={tdCls}>{row.branch_name ? `${row.branch_name} · ` : ""}{tillLabel(row.counter_no)}</td>
                        <MoneyCells row={row} />
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card title="Recent Sales" action={<span className="text-sm text-muted">Last 10 sales, newest first</span>}>
            {data.recent_sales.length === 0 ? (
              <EmptyNote>No sales were recorded today.</EmptyNote>
            ) : (
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Time</th>
                      <th className={thCls}>Branch</th>
                      <th className={thCls}>Counter</th>
                      <th className={thCls}>Cashier</th>
                      <th className={thCls}>Payment</th>
                      <th className={thCls}>Status</th>
                      <th className={thNumCls}>Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.recent_sales.map((sale) => (
                      <tr key={sale.id} className={trCls}>
                        <td className={tdCls}>{fmtTime(sale.created_at)}</td>
                        <td className={tdCls}>{sale.branch_name ?? "—"}</td>
                        <td className={tdCls}>{tillLabel(sale.counter_no)}</td>
                        <td className={tdCls}>{sale.cashier_name ?? "Unknown cashier"}</td>
                        <td className={tdCls}>{saleMethodDisplay(sale.payment_method, sale.split_legs, formatPaisa)}</td>
                        <td className={tdCls}>
                          {sale.status === "void" ? (
                            <Pill tone="red">Void</Pill>
                          ) : (
                            <Pill tone="green">Completed</Pill>
                          )}
                        </td>
                        <td className={tdNumCls}>{formatPaisa(sale.total_paisa)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <div id="sales-report" className="scroll-mt-4">
          <Card
            title="Sales Report"
            action={
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-2 text-sm text-muted">
                  From
                  <input type="date" className={inputCls} value={from} onChange={(e) => setFrom(e.target.value)} />
                </label>
                <label className="flex items-center gap-2 text-sm text-muted">
                  To
                  <input type="date" className={inputCls} value={to} onChange={(e) => setTo(e.target.value)} />
                </label>
                <label className="flex items-center gap-2 text-sm text-muted">
                  Group by
                  <select
                    className={selectCls}
                    value={groupBy}
                    onChange={(e) => setGroupBy(e.target.value as "day" | "branch" | "counter")}
                  >
                    <option value="day">Day</option>
                    <option value="branch">Branch</option>
                    <option value="counter">Counter</option>
                  </select>
                </label>
                {data && data.branches.length > 1 && !data.scope.cashier_scoped && !data.scope.branch_locked && (
                  <label className="flex items-center gap-2 text-sm text-muted">
                    Branch
                    <select
                      className={selectCls}
                      value={branch}
                      onChange={(e) => setBranch(e.target.value)}
                    >
                      <option value="all">All branches</option>
                      {data.branches.map((b) => (
                        <option key={b.id} value={b.id}>{b.name}</option>
                      ))}
                    </select>
                  </label>
                )}
                <button type="button" className={btnGhostCls} onClick={() => setReportKey((k) => k + 1)}>
                  Refresh report
                </button>
              </div>
            }
          >
            <ErrorBox error={reportError} onDismiss={() => setReportError(null)} />
            {reportLoading && !report && (
              <p className="text-sm text-muted">Loading report…</p>
            )}
            {report && report.rows.length === 0 ? (
              <EmptyNote>No sales in this date range.</EmptyNote>
            ) : report ? (
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>
                        {groupBy === "day" ? "Date" : groupBy === "branch" ? "Branch" : "Counter"}
                      </th>
                      {MONEY_HEADS.map((h) => (
                        <th key={h} className={thNumCls}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {report.rows.map((row) => (
                      <tr key={row.key} className={trCls}>
                        <td className={tdCls}>
                          {groupBy === "day"
                            ? row.date
                            : groupBy === "branch"
                              ? (row.branch_name ?? "Unknown branch")
                              : `Counter ${row.counter_no}`}
                        </td>
                        <MoneyCells row={row} />
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-line2 font-semibold">
                      <td className={tdCls}>Total</td>
                      <MoneyCells row={report.totals} />
                    </tr>
                  </tfoot>
                </table>
              </div>
            ) : null}
            <p className="mt-3 text-xs text-faint">
              A single day in this report matches the Shift Close figures for that day. Voided sales are excluded from every total.
            </p>
          </Card>
          </div>
        </div>
      )}
    </div>
  );
}
