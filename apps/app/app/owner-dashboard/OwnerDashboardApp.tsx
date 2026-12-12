"use client";

// Accounting Dashboard (client) — the Owner Finance Suite extended
// into the restaurant's one accounting home (Accounting Dashboard
// build): the same P&L / balances / cash flow, plus a Staff Salaries
// section (monthly salary bill, per-staff salaries, open advances)
// and the doors into the books (Accounting) and Payroll & HR.
// Renders ONLY what /api/owner-dashboard returns; the API computes
// every figure from the canonical sources (Daily Sales figures,
// Inventory COGS, the Accounting journal, employee profiles and the
// FIFO advance balances), so this page can never disagree with
// Reports, Inventory, Accounting or Payroll. The P&L's payroll line
// is the journal's Salary Expense account (finalized salary sheets),
// broken out of operating expenses so it is counted exactly once;
// rider fees are their own line, as in the Accounting P&L.

import { useCallback, useEffect, useState } from "react";
import OwnerGlance from "./OwnerGlance";
import { apiGet } from "@/lib/client";
import PnlBlock from "./PnlBlock";
import { downloadCsv, type CsvRow } from "@/lib/csv-download";
import { formatPaisa } from "@/lib/money";
import {
  Card,
  EmptyNote,
  ErrorBox,
  PageHeader,
  Pill,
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
} from "../components/ui";
import {
  IconAccounting,
  IconBanknote,
  IconDownload,
  IconInventory,
  IconOrders,
  IconPayroll,
  IconReports,
} from "../components/icons";

type Preset = "today" | "week" | "month" | "custom";

interface OwnerFigures {
  gross_paisa: number;
  gross_before_discounts_paisa: number;
  discounts_paisa: number;
  refunds_paisa: number;
  net_paisa: number;
  orders: number;
  avg_ticket_paisa: number;
  consumption_paisa: number;
  opex_paisa: number;
  payroll_paisa: number;
  rider_fees_paisa: number;
  expenses_paisa: number;
  gross_profit_paisa: number;
  estimated_profit_paisa: number;
}

interface OwnerBranchFigures extends OwnerFigures {
  branch_id: string;
  branch_name: string;
  is_active: boolean;
}

interface OwnerData {
  period: { preset: Preset; from: string; to: string };
  branches: OwnerBranchFigures[];
  unassigned_expenses_paisa: number;
  unassigned: {
    opex_paisa: number;
    payroll_paisa: number;
    rider_fees_paisa: number;
    expenses_paisa: number;
  };
  combined: OwnerFigures;
  opex_accounts: { code: string; name: string; amount_paisa: number }[];
  staff_salaries: {
    employees: {
      user_id: string;
      full_name: string;
      staff_code: string | null;
      role_name: string | null;
      monthly_salary_paisa: number;
      advances_outstanding_paisa: number;
      rider_fees_earned_paisa: number;
      bonus_paisa: number;
      self_order_dues_paisa: number;
    }[];
    total_monthly_salary_paisa: number;
    advances_outstanding_paisa: number;
    total_rider_fees_paisa: number;
    bonus_period: string;
    total_bonus_paisa: number;
    total_self_order_dues_paisa: number;
    owner_khata_outstanding_paisa: number;
  };
  balances: {
    as_of: string;
    accounts: { code: string; name: string; balance_paisa: number }[];
    total_paisa: number;
  };
  cash_flow: { day: string; in_paisa: number; out_paisa: number }[];
  daily: {
    trading_day: string;
    net_sales_paisa: number;
    cogs_paisa: number;
    gross_profit_paisa: number;
  }[] | null;
  previous: {
    period: { from: string; to: string };
    combined: OwnerFigures;
  };
}

const PRESETS: { key: Preset; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "week", label: "This week" },
  { key: "month", label: "This month" },
  { key: "custom", label: "Custom range" },
];

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

function fmtDay(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

function fmtDayShort(iso: string): string {
  const [, m, d] = iso.split("-").map(Number);
  if (!m || !d) return iso;
  return `${d} ${MONTHS[m - 1]}`;
}

function rangeText(from: string, to: string): string {
  return from === to ? fmtDay(from) : `${fmtDay(from)} – ${fmtDay(to)}`;
}

/** Δ of a money figure vs the previous period: "▲ Rs 1,200 · +8.1%".
 *  The % is omitted when the previous figure is 0 (no honest base). */
function deltaText(cur: number, prev: number): string {
  const d = cur - prev;
  if (d === 0) return "No change vs previous period";
  const arrow = d > 0 ? "▲" : "▼";
  const pct =
    prev !== 0
      ? ` · ${d > 0 ? "+" : ""}${((d / Math.abs(prev)) * 100).toFixed(1)}%`
      : "";
  return `${arrow} ${formatPaisa(Math.abs(d))}${pct} vs previous period`;
}

function DeltaChip({ cur, prev }: { cur: number; prev: number }) {
  const d = cur - prev;
  if (d === 0) {
    return <span className="text-xs text-faint">— no change</span>;
  }
  const pct =
    prev !== 0 ? ` (${d > 0 ? "+" : ""}${((d / Math.abs(prev)) * 100).toFixed(1)}%)` : "";
  return (
    <span
      className={`text-xs font-medium ${d > 0 ? "text-emerald-300" : "text-red-300"}`}
    >
      {d > 0 ? "▲" : "▼"} {formatPaisa(Math.abs(d))}
      {pct}
    </span>
  );
}

function chipCls(active: boolean): string {
  return active
    ? "min-h-10 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-sm font-semibold text-white shadow-glow ring-1 ring-inset ring-white/15 transition active:scale-[0.98] max-[1100px]:min-h-11"
    : "min-h-10 rounded-lg border border-line bg-panel px-3.5 py-1.5 text-sm font-medium text-ink2 shadow-sm transition brand-ghost-hover hover:text-ink active:scale-[0.98] max-[1100px]:min-h-11";
}

function FigRow({
  label,
  value,
  strong = false,
  tone,
}: {
  label: string;
  value: string;
  strong?: boolean;
  tone?: "red" | "green";
}) {
  return (
    <div
      className={`flex items-baseline justify-between gap-3 py-1.5 ${
        strong ? "border-t border-line mt-1 pt-2.5" : ""
      }`}
    >
      <span className={strong ? "font-semibold text-ink" : "text-sm text-muted"}>
        {label}
      </span>
      <span
        className={`tnum ${strong ? "text-base font-bold" : "text-sm"} ${
          tone === "red"
            ? "text-red-300"
            : tone === "green"
              ? "text-emerald-300"
              : "text-ink"
        }`}
      >
        {value}
      </span>
    </div>
  );
}

/** One P&L statement line. `less` lines are deductions; `total` lines
 *  are the bolded sub-results; `delta` shows the previous-period chip
 *  on the statement's net lines. */
function PlRow({
  label,
  amount,
  less = false,
  total = false,
  indent = false,
  delta,
}: {
  label: string;
  amount: number;
  less?: boolean;
  total?: boolean;
  indent?: boolean;
  delta?: { cur: number; prev: number };
}) {
  return (
    <div
      className={`flex items-baseline justify-between gap-3 ${
        total
          ? "mt-1 border-t border-line py-2"
          : "py-1"
      } ${indent ? "pl-4" : ""}`}
    >
      <span
        className={`flex flex-wrap items-baseline gap-x-2 ${
          total ? "font-semibold text-ink" : "text-sm text-muted"
        }`}
      >
        {label}
        {delta && <DeltaChip cur={delta.cur} prev={delta.prev} />}
      </span>
      <span
        className={`tnum ${
          total ? "text-base font-bold text-ink" : "text-sm text-ink"
        }`}
      >
        {less && amount !== 0 ? `− ${formatPaisa(amount)}` : formatPaisa(amount)}
      </span>
    </div>
  );
}

/* Print: the P&L statement only, on white — the QR print-sheet
   pattern (own scoped CSS keyed on .pl-print-area, own @page; the
   receipt print block in globals.css is never touched). On screen
   the print area is hidden entirely. */
const PL_PRINT_CSS = `
@media print {
  @page { size: A4 portrait; margin: 12mm; }
  body:has(.pl-print-area) *:not(:has(.pl-print-area)):not(.pl-print-area):not(.pl-print-area *) {
    display: none !important;
  }
  body:has(.pl-print-area) *:has(.pl-print-area) {
    position: static !important;
    height: auto !important;
    min-height: 0 !important;
    max-height: none !important;
    margin: 0 !important;
    padding: 0 !important;
    transform: none !important;
    overflow: visible !important;
    background: transparent !important;
    box-shadow: none !important;
  }
  .pl-print-area { display: block !important; }
}
@media screen {
  .pl-print-area { display: none; }
}
`;

const rupees = (paisa: number): string => (paisa / 100).toFixed(2);

/** Role names are stored lowercase ("cashier"); display capitalized. */
const capRole = (role: string | null): string =>
  role ? role.charAt(0).toUpperCase() + role.slice(1) : "—";

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** 'YYYY-MM' → "Oct 2026" (bonus figures belong to a salary month). */
const monthLabel = (period: string): string => {
  const m = /^(\d{4})-(\d{2})$/.exec(period);
  if (!m) return period;
  return `${MONTH_NAMES[Number(m[2]) - 1] ?? m[2]} ${m[1]}`;
};

export default function OwnerDashboardApp() {
  const [preset, setPreset] = useState<Preset>("month");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [data, setData] = useState<OwnerData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (p: Preset, f: string, t: string) => {
    setLoading(true);
    setError(null);
    try {
      const qs =
        p === "custom"
          ? `preset=custom&from=${encodeURIComponent(f)}&to=${encodeURIComponent(t)}`
          : `preset=${p}`;
      const d = await apiGet<OwnerData>(`/api/owner-dashboard?${qs}`);
      setData(d);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the dashboard");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (preset !== "custom") void load(preset, "", "");
  }, [preset, load]);

  const forbidden =
    error !== null &&
    /forbidden|not allowed|pin verification/i.test(error);

  const c = data?.combined;
  const prev = data?.previous.combined;

  const exportCsv = () => {
    if (!data || !c || !prev) return;
    const line = (label: string, cur: number, prv: number | null): CsvRow => [
      label,
      rupees(cur),
      prv === null ? "" : rupees(prv),
      prv === null ? "" : rupees(cur - prv),
    ];
    const rows: CsvRow[] = [
      ["Profit & Loss — Accounting Dashboard"],
      ["Period", data.period.from, "to", data.period.to],
      [
        "Previous period",
        data.previous.period.from,
        "to",
        data.previous.period.to,
      ],
      [],
      ["Line", "Amount (Rs)", "Previous period (Rs)", "Change (Rs)"],
      line("Gross sales (before discounts)", c.gross_before_discounts_paisa, prev.gross_before_discounts_paisa),
      line("Less: Discounts given", -c.discounts_paisa, -prev.discounts_paisa),
      line("Less: Refunds", -c.refunds_paisa, -prev.refunds_paisa),
      line("Net sales", c.net_paisa, prev.net_paisa),
      line("Less: Stock used (COGS)", -c.consumption_paisa, -prev.consumption_paisa),
      line("Gross profit", c.gross_profit_paisa, prev.gross_profit_paisa),
      ...data.opex_accounts.map(
        (a): CsvRow => [
          `Less: ${a.name} (${a.code})`,
          rupees(-a.amount_paisa),
          "",
          "",
        ],
      ),
      line("Operating expenses (total)", -c.opex_paisa, -prev.opex_paisa),
      line("Less: Payroll (salaries)", -c.payroll_paisa, -prev.payroll_paisa),
      line("Less: Delivery & rider fees", -c.rider_fees_paisa, -prev.rider_fees_paisa),
      line("Net profit (estimated)", c.estimated_profit_paisa, prev.estimated_profit_paisa),
      [],
      ["Orders", c.orders, prev.orders, c.orders - prev.orders],
      ["Average ticket (Rs)", rupees(c.avg_ticket_paisa), rupees(prev.avg_ticket_paisa), rupees(c.avg_ticket_paisa - prev.avg_ticket_paisa)],
      [],
      ["Branch", "Net sales (Rs)", "Stock used (Rs)", "Gross profit (Rs)", "Operating expenses (Rs)", "Payroll (Rs)", "Rider fees (Rs)", "Net profit, estimated (Rs)"],
      ...data.branches.map(
        (b): CsvRow => [
          b.branch_name,
          rupees(b.net_paisa),
          rupees(b.consumption_paisa),
          rupees(b.gross_profit_paisa),
          rupees(b.opex_paisa),
          rupees(b.payroll_paisa),
          rupees(b.rider_fees_paisa),
          rupees(b.estimated_profit_paisa),
        ],
      ),
      ...(data.unassigned.expenses_paisa !== 0
        ? [
            [
              "Not assigned to a branch",
              rupees(0),
              rupees(0),
              rupees(0),
              rupees(data.unassigned.opex_paisa),
              rupees(data.unassigned.payroll_paisa),
              rupees(data.unassigned.rider_fees_paisa),
              rupees(-data.unassigned.expenses_paisa),
            ] as CsvRow,
          ]
        : []),
      [
        "All branches (total)",
        rupees(c.net_paisa),
        rupees(c.consumption_paisa),
        rupees(c.gross_profit_paisa),
        rupees(c.opex_paisa),
        rupees(c.payroll_paisa),
        rupees(c.rider_fees_paisa),
        rupees(c.estimated_profit_paisa),
      ],
      [],
      [`Cash & bank balances as of ${data.balances.as_of}`],
      ...data.balances.accounts.map(
        (a): CsvRow => [`${a.name} (${a.code})`, rupees(a.balance_paisa)],
      ),
      ["Total balances", rupees(data.balances.total_paisa)],
      [],
      ["Staff salaries & dues (salaries/advances current; rider fees for the period)"],
      ["Monthly salary bill (total)", rupees(data.staff_salaries.total_monthly_salary_paisa)],
      ["Advances outstanding (total)", rupees(data.staff_salaries.advances_outstanding_paisa)],
      ["Staff self orders outstanding (total)", rupees(data.staff_salaries.total_self_order_dues_paisa)],
      ["Delivery fees earned this period — riders (settlements; not added to the salary bill)", rupees(data.staff_salaries.total_rider_fees_paisa)],
      [`Bonuses recorded for ${monthLabel(data.staff_salaries.bonus_period)} (total)`, rupees(data.staff_salaries.total_bonus_paisa)],
      ["Owner Credit outstanding (the owner's personal credit)", rupees(data.staff_salaries.owner_khata_outstanding_paisa)],
      ["Salaries posted this period (P&L payroll line)", rupees(c.payroll_paisa)],
      [],
      ["Staff", "Role", "Monthly salary (Rs)", "Advance outstanding (Rs)", "Self orders due (Rs)", "Delivery fees earned, period (Rs)", `Bonus ${monthLabel(data.staff_salaries.bonus_period)} (Rs)`],
      ...data.staff_salaries.employees.map(
        (e): CsvRow => [
          e.staff_code ? `${e.full_name} (${e.staff_code})` : e.full_name,
          capRole(e.role_name),
          rupees(e.monthly_salary_paisa),
          rupees(e.advances_outstanding_paisa),
          rupees(e.self_order_dues_paisa),
          rupees(e.rider_fees_earned_paisa),
          rupees(e.bonus_paisa),
        ],
      ),
    ];
    downloadCsv(
      `profit-and-loss-${data.period.from}-to-${data.period.to}.csv`,
      rows,
    );
  };

  const cashIn = data?.cash_flow.reduce((a, d) => a + d.in_paisa, 0) ?? 0;
  const cashOut = data?.cash_flow.reduce((a, d) => a + d.out_paisa, 0) ?? 0;
  const maxDailyNet = data?.daily
    ? Math.max(1, ...data.daily.map((d) => d.net_sales_paisa))
    : 1;

  return (
    <main className="w-full">
      <PageHeader
        title="Accounting Dashboard"
        subtitle="Your restaurant's whole accounting in one place — sales, stock cost, expenses, payroll, staff salaries and an estimated profit — in one professional statement. Only the owner and the accountant can see this page."
        back={{ href: "/", label: "Home" }}
      />

      {/* period selector */}
      <div className="mb-6 flex flex-wrap items-center gap-2">
        {PRESETS.map((p) => (
          <button
            key={p.key}
            className={chipCls(preset === p.key)}
            onClick={() => setPreset(p.key)}
          >
            {p.label}
          </button>
        ))}
        {preset === "custom" && (
          <span className="flex flex-wrap items-center gap-2">
            <input
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              className={`${inputCls} mt-0 w-auto`}
              aria-label="From date"
            />
            <span className="text-sm text-muted">to</span>
            <input
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              className={`${inputCls} mt-0 w-auto`}
              aria-label="To date"
            />
            <button
              className={btnCls}
              onClick={() => {
                if (!from || !to) {
                  setError("Pick both a start and an end date for a custom range.");
                  return;
                }
                void load("custom", from, to);
              }}
            >
              Apply
            </button>
          </span>
        )}
        {data && (
          <span className="ml-1 text-sm text-muted">
            {rangeText(data.period.from, data.period.to)}
            {" · compared with "}
            {rangeText(data.previous.period.from, data.previous.period.to)}
          </span>
        )}
        {data && (
          <span className="ml-auto flex gap-2">
            <button className={btnGhostCls} onClick={exportCsv}>
              <span className="inline-flex items-center gap-1.5">
                <IconDownload className="h-4 w-4" /> P&amp;L CSV
              </span>
            </button>
            <button className={btnGhostCls} onClick={() => window.print()}>
              🖨 Print P&amp;L
            </button>
          </span>
        )}
      </div>

      {/* Live P&L (36B): its own period switch, computed from live
          sales/COGS/expenses — hides itself if it cannot load. */}
      {!forbidden && <PnlBlock />}

      {forbidden ? (
        <EmptyNote>
          Owner &amp; accountant only — this page shows the whole
          business&rsquo;s profit and every staff salary, so it is
          restricted to the owner and accountant accounts.
        </EmptyNote>
      ) : (
        <>
          <ErrorBox error={forbidden ? null : error} />
          {/* Owner Clarity: the live glance strip + expenses view
              (own fetch + own Today/Week/Month switch; the full
              posted-picture statement follows below). */}
          <OwnerGlance />
          {loading && !data && (
            <p className="py-10 text-center text-sm text-muted">
              Loading your branches&rsquo; figures…
            </p>
          )}
          {data && c && prev && (
            <div className={loading ? "opacity-60 transition-opacity" : ""}>
              {/* combined headline */}
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <StatCard
                  label="Net sales — all branches"
                  value={formatPaisa(c.net_paisa)}
                  sub={deltaText(c.net_paisa, prev.net_paisa)}
                  icon={<IconBanknote className="h-5 w-5" />}
                />
                <StatCard
                  label="Net profit (estimated)"
                  value={formatPaisa(c.estimated_profit_paisa)}
                  sub={deltaText(c.estimated_profit_paisa, prev.estimated_profit_paisa)}
                  icon={<IconReports className="h-5 w-5" />}
                />
                <StatCard
                  label="Orders"
                  value={String(c.orders)}
                  sub={
                    c.orders === prev.orders
                      ? "No change vs previous period"
                      : `${c.orders > prev.orders ? "▲" : "▼"} ${Math.abs(c.orders - prev.orders)} vs previous period`
                  }
                  icon={<IconOrders className="h-5 w-5" />}
                />
                <StatCard
                  label="Average ticket"
                  value={formatPaisa(c.avg_ticket_paisa)}
                  sub={deltaText(c.avg_ticket_paisa, prev.avg_ticket_paisa)}
                  icon={<IconBanknote className="h-5 w-5" />}
                />
              </div>

              {/* profit & loss statement */}
              <div className="mt-5">
                <Card title={`Profit & Loss — ${rangeText(data.period.from, data.period.to)}`}>
                  <div>
                    <PlRow label="Gross sales (before discounts)" amount={c.gross_before_discounts_paisa} />
                    <PlRow label="Less: Discounts given" amount={c.discounts_paisa} less />
                    <PlRow label="Less: Refunds" amount={c.refunds_paisa} less />
                    <PlRow
                      label="Net sales"
                      amount={c.net_paisa}
                      total
                      delta={{ cur: c.net_paisa, prev: prev.net_paisa }}
                    />
                    <PlRow label="Less: Stock used (COGS)" amount={c.consumption_paisa} less />
                    <PlRow
                      label="Gross profit"
                      amount={c.gross_profit_paisa}
                      total
                      delta={{ cur: c.gross_profit_paisa, prev: prev.gross_profit_paisa }}
                    />
                    {data.opex_accounts.length > 0 ? (
                      data.opex_accounts.map((a) => (
                        <PlRow
                          key={a.code}
                          label={`Less: ${a.name}`}
                          amount={a.amount_paisa}
                          less
                          indent
                        />
                      ))
                    ) : (
                      <PlRow label="Less: Operating expenses" amount={0} less indent />
                    )}
                    <PlRow label="Operating expenses (total)" amount={c.opex_paisa} less />
                    <PlRow label="Less: Payroll (salaries)" amount={c.payroll_paisa} less />
                    <PlRow label="Less: Delivery & rider fees" amount={c.rider_fees_paisa} less />
                    <PlRow
                      label="Net profit (estimated)"
                      amount={c.estimated_profit_paisa}
                      total
                      delta={{
                        cur: c.estimated_profit_paisa,
                        prev: prev.estimated_profit_paisa,
                      }}
                    />
                  </div>
                  <p className="mt-3 text-[13px] leading-relaxed text-muted">
                    Payroll is counted exactly once: it is the
                    Accounting journal&rsquo;s Salary Expense from
                    finalized salary sheets, shown on its own line and
                    taken out of operating expenses. Rider fees are
                    likewise their own line — the same split the
                    Accounting P&amp;L uses.
                  </p>
                </Card>
              </div>

              {/* daily chart */}
              <div className="mt-5">
                <Card title="Daily net sales & gross profit">
                  {data.daily === null ? (
                    <p className="text-sm text-muted">
                      The daily chart covers periods of up to 92 days —
                      pick a shorter range to see it.
                    </p>
                  ) : data.daily.every(
                      (d) => d.net_sales_paisa === 0 && d.cogs_paisa === 0,
                    ) ? (
                    <p className="text-sm text-muted">
                      No sales or stock use in this period yet.
                    </p>
                  ) : (
                    <>
                      <div className="flex h-36 items-end gap-[3px]">
                        {data.daily.map((d) => (
                          <div
                            key={d.trading_day}
                            className="flex min-w-0 flex-1 items-end justify-center gap-[2px]"
                            title={`${fmtDay(d.trading_day)} — Net sales ${formatPaisa(d.net_sales_paisa)} · Gross profit ${formatPaisa(d.gross_profit_paisa)}`}
                          >
                            <div
                              className="w-1/2 rounded-t bg-emerald-500/85"
                              style={{
                                height: `${Math.max(1.5, (d.net_sales_paisa / maxDailyNet) * 100)}%`,
                              }}
                            />
                            <div
                              className={`w-1/2 rounded-t ${
                                d.gross_profit_paisa < 0
                                  ? "bg-red-400/80"
                                  : "bg-sky-400/70"
                              }`}
                              style={{
                                height: `${Math.max(1.5, (Math.abs(d.gross_profit_paisa) / maxDailyNet) * 100)}%`,
                              }}
                            />
                          </div>
                        ))}
                      </div>
                      <div className="mt-2 flex justify-between text-[11px] text-faint">
                        <span>{fmtDayShort(data.daily[0].trading_day)}</span>
                        <span>
                          {fmtDayShort(data.daily[data.daily.length - 1].trading_day)}
                        </span>
                      </div>
                      <div className="mt-2 flex flex-wrap gap-4 text-[13px] text-muted">
                        <span className="inline-flex items-center gap-1.5">
                          <span className="h-2.5 w-2.5 rounded-sm bg-emerald-500/85" />
                          Net sales (Daily Sales figures)
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <span className="h-2.5 w-2.5 rounded-sm bg-sky-400/70" />
                          Gross profit (net sales − stock used that day)
                        </span>
                      </div>
                    </>
                  )}
                </Card>
              </div>

              {/* cash & bank */}
              <div className="mt-5 grid gap-4 lg:grid-cols-2">
                <Card title={`Cash & bank — balances at ${fmtDay(data.balances.as_of)}`}>
                  <div>
                    {data.balances.accounts.map((a) => (
                      <FigRow
                        key={a.code}
                        label={`${a.name}`}
                        value={formatPaisa(a.balance_paisa)}
                      />
                    ))}
                    <FigRow
                      label="Total in the books"
                      value={formatPaisa(data.balances.total_paisa)}
                      strong
                    />
                  </div>
                  <p className="mt-3 text-[13px] leading-relaxed text-muted">
                    From the Accounting journal. A day&rsquo;s sales
                    reach these accounts when the day is posted in
                    Accounting — money not yet posted is not in these
                    balances.
                  </p>
                </Card>
                <Card title="Cash flow — money in / out (journal dates)">
                  <div>
                    <FigRow label="Money in" value={formatPaisa(cashIn)} />
                    <FigRow label="Money out" value={formatPaisa(cashOut)} />
                    <FigRow
                      label="Net movement"
                      value={formatPaisa(cashIn - cashOut)}
                      strong
                      tone={cashIn - cashOut < 0 ? "red" : "green"}
                    />
                  </div>
                  <div className="mt-3 max-h-44 overflow-y-auto pr-1">
                    {data.cash_flow.map((d) => (
                      <div
                        key={d.day}
                        className="flex items-baseline justify-between gap-3 py-1 text-[13px]"
                      >
                        <span className="text-muted">{fmtDayShort(d.day)}</span>
                        <span className="tnum text-emerald-300">
                          + {formatPaisa(d.in_paisa)}
                        </span>
                        <span className="tnum text-red-300">
                          − {formatPaisa(d.out_paisa)}
                        </span>
                      </div>
                    ))}
                  </div>
                </Card>
              </div>

              {/* staff salaries & dues */}
              <div className="mt-5">
                <Card title="Staff salaries & dues">
                  <div>
                    <FigRow
                      label="Monthly salary bill — all active staff"
                      value={formatPaisa(data.staff_salaries.total_monthly_salary_paisa)}
                      strong
                    />
                    <FigRow
                      label="Advances outstanding — owed back by staff"
                      value={formatPaisa(data.staff_salaries.advances_outstanding_paisa)}
                      strong
                    />
                    <FigRow
                      label="Staff self orders outstanding — owed back by staff"
                      value={formatPaisa(data.staff_salaries.total_self_order_dues_paisa)}
                      strong
                    />
                    <FigRow
                      label="Delivery fees earned in this period — riders"
                      value={formatPaisa(data.staff_salaries.total_rider_fees_paisa)}
                    />
                    <FigRow
                      label={`Bonuses recorded for ${monthLabel(data.staff_salaries.bonus_period)} — all staff`}
                      value={formatPaisa(data.staff_salaries.total_bonus_paisa)}
                    />
                    <FigRow
                      label="Owner Credit outstanding — the owner's personal credit"
                      value={formatPaisa(data.staff_salaries.owner_khata_outstanding_paisa)}
                    />
                    <FigRow
                      label="Salaries posted in this period (the Payroll line above)"
                      value={formatPaisa(c.payroll_paisa)}
                    />
                  </div>
                  {data.staff_salaries.employees.length === 0 ? (
                    <p className="mt-3 text-[13px] text-muted">
                      No staff salaries are set yet — add them under
                      Payroll &amp; HR → Employees.
                    </p>
                  ) : (
                    <div className={`${tableWrapCls} mt-4`}>
                      <table className="w-full text-sm">
                        <thead className={theadCls}>
                          <tr>
                            <th className={thCls}>Staff</th>
                            <th className={thCls}>Role</th>
                            <th className={thNumCls}>Monthly salary</th>
                            <th className={thNumCls}>Advance outstanding</th>
                            <th className={thNumCls}>Self orders due</th>
                            <th className={thNumCls}>Delivery fees (period)</th>
                            <th className={thNumCls}>Bonus ({monthLabel(data.staff_salaries.bonus_period)})</th>
                          </tr>
                        </thead>
                        <tbody>
                          {data.staff_salaries.employees.map((e) => (
                            <tr key={e.user_id} className={trCls}>
                              <td className={tdCls}>
                                <span className="font-medium text-ink">{e.full_name}</span>
                                {e.staff_code && (
                                  <span className="ml-1.5 font-mono text-xs text-muted">{e.staff_code}</span>
                                )}
                              </td>
                              <td className={tdCls}>{capRole(e.role_name)}</td>
                              <td className={tdNumCls}>
                                {e.monthly_salary_paisa > 0 ? formatPaisa(e.monthly_salary_paisa) : "—"}
                              </td>
                              <td className={tdNumCls}>{formatPaisa(e.advances_outstanding_paisa)}</td>
                              <td className={tdNumCls}>
                                {e.self_order_dues_paisa > 0 ? formatPaisa(e.self_order_dues_paisa) : "—"}
                              </td>
                              <td className={tdNumCls}>
                                {e.role_name === "rider" ? formatPaisa(e.rider_fees_earned_paisa) : "—"}
                              </td>
                              <td className={tdNumCls}>
                                {e.bonus_paisa > 0 ? formatPaisa(e.bonus_paisa) : "—"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  <p className="mt-3 text-[13px] leading-relaxed text-muted">
                    Salary figures are each person&rsquo;s current
                    monthly salary from Payroll &amp; HR; the advances
                    column is what each person still owes back
                    (advances taken minus what finalized salary sheets
                    have already deducted, oldest first). Riders are
                    full staff members: a rider&rsquo;s delivery fees
                    for this period come from their signed-off rider
                    settlements — shown here per rider and never added
                    to the salary bill (once a day is posted, those
                    same fees are the Delivery &amp; rider fees line in
                    the statement above). A rider paid by fees only
                    shows no monthly salary. Bonuses are recorded per
                    salary month in Payroll &amp; HR → Adjustments
                    (kind Bonus) and land on that month&rsquo;s salary
                    sheet as their own Bonus line, counted once in the
                    books through the sheet&rsquo;s salary posting.
                    The self orders column is what each person still
                    owes for their own confirmed staff orders — the
                    same balance the next finalized salary sheet
                    deducts after advances. The Owner Credit line is
                    the owner&rsquo;s personal credit balance (friends
                    treated on the house), the exact figure My Credit
                    shows; it is the owner&rsquo;s own due, not a
                    staff due, and is settled from the till&rsquo;s
                    Owner Credit view. Salary sheets and advance
                    records are managed in Payroll &amp; HR; the
                    posted salary cost for the period is the Payroll
                    line in the statement above.
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <a href="/payroll" className={btnGhostCls}>Payroll &amp; HR — salaries, sheets &amp; advances</a>
                    <a href="/accounting" className={btnGhostCls}>Accounting — journal, expenses &amp; P&amp;L</a>
                  </div>
                </Card>
              </div>

              {/* how it is worked out */}
              <div className="mt-5">
                <Card title="How these figures are worked out">
                  <div className="space-y-2 text-sm leading-relaxed text-ink2">
                    <p>
                      <strong className="text-ink">Net profit here is an estimate in plain words, not the audited profit</strong>{" "}
                      — read it together with the notes below. For the
                      accountant&rsquo;s profit, use Accounting → P&amp;L.
                    </p>
                    <p>
                      <strong className="text-ink">Sales</strong> are the
                      Daily Sales report&rsquo;s figures for the same
                      days: gross is the bills&rsquo; value before
                      discounts, net is the bills&rsquo; totals minus
                      refunds. Net sales includes the sales tax
                      collected at the till, so this is a cash view of
                      the business.
                    </p>
                    <p>
                      <strong className="text-ink">Stock used</strong> is
                      the ingredients your sold dishes consumed, valued
                      at the cost of the day they were used — the same
                      COGS figure as the Inventory report. A dish with no
                      recipe recorded consumes no stock here, so its food
                      cost is missing from this figure.
                    </p>
                    <p>
                      <strong className="text-ink">Expenses, payroll and rider fees</strong>{" "}
                      are the entries posted in Accounting for these
                      dates, split exactly as the Accounting P&amp;L
                      splits them: payroll is the Salary Expense posted
                      when a salary sheet is finalized (counted once —
                      it is not also inside operating expenses), rider
                      fees are their own line, and the journal&rsquo;s
                      COGS postings are never added on top of stock
                      used. A salary sheet for the whole business (no
                      branch) appears in the &ldquo;Not assigned&rdquo;
                      row of the branch table and in every total.
                    </p>
                    <p>
                      <strong className="text-ink">Comparison</strong>{" "}
                      figures come from the same definitions over the
                      equal-length period immediately before the one you
                      picked.
                    </p>
                    <p className="text-muted">
                      Sales and stock use trading days (the Karachi
                      calendar day, as everywhere in Reports); expenses,
                      payroll and cash flow use the date they were posted
                      in Accounting.
                    </p>
                  </div>
                </Card>
              </div>

              {/* per-branch cards */}
              {data.branches.length === 0 ? (
                <div className="mt-5">
                  <EmptyNote>No branches yet.</EmptyNote>
                </div>
              ) : (
                <div className="mt-5 grid gap-4 lg:grid-cols-2">
                  {data.branches.map((b) => (
                    <Card
                      key={b.branch_id}
                      title={b.branch_name}
                      action={
                        b.is_active ? undefined : (
                          <Pill tone="neutral">Inactive</Pill>
                        )
                      }
                    >
                      <div>
                        <FigRow label="Gross sales" value={formatPaisa(b.gross_paisa)} />
                        <FigRow label="Discounts given" value={formatPaisa(b.discounts_paisa)} />
                        <FigRow label="Refunds" value={formatPaisa(b.refunds_paisa)} />
                        <FigRow label="Net sales" value={formatPaisa(b.net_paisa)} strong />
                        <FigRow label="Orders" value={String(b.orders)} />
                        <FigRow label="Average ticket" value={formatPaisa(b.avg_ticket_paisa)} />
                        <FigRow label="Stock used (at cost)" value={formatPaisa(b.consumption_paisa)} />
                        <FigRow label="Gross profit" value={formatPaisa(b.gross_profit_paisa)} />
                        <FigRow label="Operating expenses" value={formatPaisa(b.opex_paisa)} />
                        <FigRow label="Payroll (salaries)" value={formatPaisa(b.payroll_paisa)} />
                        <FigRow label="Delivery & rider fees" value={formatPaisa(b.rider_fees_paisa)} />
                        <FigRow
                          label="Net profit (estimated)"
                          value={formatPaisa(b.estimated_profit_paisa)}
                          strong
                          tone={b.estimated_profit_paisa < 0 ? "red" : "green"}
                        />
                      </div>
                    </Card>
                  ))}
                </div>
              )}

              {/* branch comparison */}
              {data.branches.length > 0 && (
                <div className="mt-5">
                  <Card title="Branch comparison">
                    <div className={tableWrapCls}>
                      <table className="w-full border-collapse text-sm">
                        <thead className={theadCls}>
                          <tr>
                            <th className={thCls}>Branch</th>
                            <th className={thNumCls}>Net sales</th>
                            <th className={thNumCls}>Stock used</th>
                            <th className={thNumCls}>Gross profit</th>
                            <th className={thNumCls}>Op. expenses</th>
                            <th className={thNumCls}>Payroll</th>
                            <th className={thNumCls}>Rider fees</th>
                            <th className={thNumCls}>Net profit (est.)</th>
                          </tr>
                        </thead>
                        <tbody>
                          {data.branches.map((b) => (
                            <tr key={b.branch_id} className={trCls}>
                              <td className={`${tdCls} font-medium text-ink`}>
                                {b.branch_name}
                                {!b.is_active && (
                                  <span className="text-faint"> (inactive)</span>
                                )}
                              </td>
                              <td className={tdNumCls}>{formatPaisa(b.net_paisa)}</td>
                              <td className={tdNumCls}>{formatPaisa(b.consumption_paisa)}</td>
                              <td className={tdNumCls}>{formatPaisa(b.gross_profit_paisa)}</td>
                              <td className={tdNumCls}>{formatPaisa(b.opex_paisa)}</td>
                              <td className={tdNumCls}>{formatPaisa(b.payroll_paisa)}</td>
                              <td className={tdNumCls}>{formatPaisa(b.rider_fees_paisa)}</td>
                              <td
                                className={`${tdNumCls} font-semibold ${
                                  b.estimated_profit_paisa < 0
                                    ? "text-red-300"
                                    : "text-emerald-300"
                                }`}
                              >
                                {formatPaisa(b.estimated_profit_paisa)}
                              </td>
                            </tr>
                          ))}
                          {data.unassigned.expenses_paisa !== 0 && (
                            <tr className={trCls}>
                              <td className={`${tdCls} text-muted`}>
                                Not assigned to a branch
                              </td>
                              <td className={tdNumCls}>—</td>
                              <td className={tdNumCls}>—</td>
                              <td className={tdNumCls}>—</td>
                              <td className={tdNumCls}>
                                {formatPaisa(data.unassigned.opex_paisa)}
                              </td>
                              <td className={tdNumCls}>
                                {formatPaisa(data.unassigned.payroll_paisa)}
                              </td>
                              <td className={tdNumCls}>
                                {formatPaisa(data.unassigned.rider_fees_paisa)}
                              </td>
                              <td className={tdNumCls}>
                                {formatPaisa(-data.unassigned.expenses_paisa)}
                              </td>
                            </tr>
                          )}
                          <tr className="border-t-2 border-line2 bg-inset/40 font-semibold">
                            <td className={`${tdCls} font-bold text-ink`}>
                              All branches (total)
                            </td>
                            <td className={`${tdNumCls} text-ink`}>{formatPaisa(c.net_paisa)}</td>
                            <td className={`${tdNumCls} text-ink`}>{formatPaisa(c.consumption_paisa)}</td>
                            <td className={`${tdNumCls} text-ink`}>{formatPaisa(c.gross_profit_paisa)}</td>
                            <td className={`${tdNumCls} text-ink`}>{formatPaisa(c.opex_paisa)}</td>
                            <td className={`${tdNumCls} text-ink`}>{formatPaisa(c.payroll_paisa)}</td>
                            <td className={`${tdNumCls} text-ink`}>{formatPaisa(c.rider_fees_paisa)}</td>
                            <td
                              className={`${tdNumCls} font-bold ${
                                c.estimated_profit_paisa < 0
                                  ? "text-red-300"
                                  : "text-emerald-300"
                              }`}
                            >
                              {formatPaisa(c.estimated_profit_paisa)}
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                    <p className="mt-3 text-[13px] leading-relaxed text-muted">
                      The total row is the sum of the rows above it
                      {data.unassigned.expenses_paisa !== 0
                        ? ", including expenses that are not assigned to a branch (for example a whole-business salary sheet)"
                        : ""}
                      .
                    </p>
                    <div className="mt-3 flex flex-wrap gap-4 text-[13px] text-muted">
                      <span className="inline-flex items-center gap-1.5">
                        <IconInventory className="h-4 w-4" /> Stock used = Inventory COGS figure
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <IconAccounting className="h-4 w-4" /> Expenses = Accounting journal, P&amp;L split
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <IconPayroll className="h-4 w-4" /> Payroll = finalized salary sheets (journal)
                      </span>
                    </div>
                  </Card>
                </div>
              )}

              {/* print-only P&L (see PL_PRINT_CSS) */}
              <style>{PL_PRINT_CSS}</style>
              <div className="pl-print-area" aria-hidden="true">
                <div style={{ color: "#000", fontFamily: "Georgia, serif" }}>
                  <h1 style={{ fontSize: "20px", margin: "0 0 2px" }}>
                    Profit &amp; Loss Statement
                  </h1>
                  <p style={{ fontSize: "12px", margin: "0 0 14px", color: "#444" }}>
                    {rangeText(data.period.from, data.period.to)} · Compared
                    with {rangeText(data.previous.period.from, data.previous.period.to)}{" "}
                    · AsanTech POS — Accounting Dashboard
                  </p>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "13px" }}>
                    <tbody>
                      {[
                        ["Gross sales (before discounts)", c.gross_before_discounts_paisa, false],
                        ["Less: Discounts given", -c.discounts_paisa, false],
                        ["Less: Refunds", -c.refunds_paisa, false],
                        ["Net sales", c.net_paisa, true],
                        ["Less: Stock used (COGS)", -c.consumption_paisa, false],
                        ["Gross profit", c.gross_profit_paisa, true],
                        ...data.opex_accounts.map(
                          (a) => [`Less: ${a.name}`, -a.amount_paisa, false] as [string, number, boolean],
                        ),
                        ["Operating expenses (total)", -c.opex_paisa, false],
                        ["Less: Payroll (salaries)", -c.payroll_paisa, false],
                        ["Less: Delivery & rider fees", -c.rider_fees_paisa, false],
                        ["Net profit (estimated)", c.estimated_profit_paisa, true],
                      ].map(([label, amount, strong]) => (
                        <tr
                          key={label as string}
                          style={
                            strong
                              ? { borderTop: "1.5px solid #000", fontWeight: 700 }
                              : undefined
                          }
                        >
                          <td style={{ padding: "4px 6px" }}>{label}</td>
                          <td
                            style={{
                              padding: "4px 6px",
                              textAlign: "right",
                              fontVariantNumeric: "tabular-nums",
                            }}
                          >
                            {formatPaisa(amount as number)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <h2 style={{ fontSize: "15px", margin: "18px 0 6px" }}>
                    Branch comparison
                  </h2>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
                    <thead>
                      <tr style={{ borderBottom: "1.5px solid #000", textAlign: "left" }}>
                        <th style={{ padding: "3px 6px" }}>Branch</th>
                        <th style={{ padding: "3px 6px", textAlign: "right" }}>Net sales</th>
                        <th style={{ padding: "3px 6px", textAlign: "right" }}>Stock used</th>
                        <th style={{ padding: "3px 6px", textAlign: "right" }}>Gross profit</th>
                        <th style={{ padding: "3px 6px", textAlign: "right" }}>Expenses</th>
                        <th style={{ padding: "3px 6px", textAlign: "right" }}>Net profit (est.)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.branches.map((b) => (
                        <tr key={b.branch_id}>
                          <td style={{ padding: "3px 6px" }}>{b.branch_name}</td>
                          <td style={{ padding: "3px 6px", textAlign: "right" }}>{formatPaisa(b.net_paisa)}</td>
                          <td style={{ padding: "3px 6px", textAlign: "right" }}>{formatPaisa(b.consumption_paisa)}</td>
                          <td style={{ padding: "3px 6px", textAlign: "right" }}>{formatPaisa(b.gross_profit_paisa)}</td>
                          <td style={{ padding: "3px 6px", textAlign: "right" }}>{formatPaisa(b.expenses_paisa)}</td>
                          <td style={{ padding: "3px 6px", textAlign: "right" }}>{formatPaisa(b.estimated_profit_paisa)}</td>
                        </tr>
                      ))}
                      {data.unassigned.expenses_paisa !== 0 && (
                        <tr>
                          <td style={{ padding: "3px 6px" }}>Not assigned to a branch</td>
                          <td style={{ padding: "3px 6px", textAlign: "right" }}>—</td>
                          <td style={{ padding: "3px 6px", textAlign: "right" }}>—</td>
                          <td style={{ padding: "3px 6px", textAlign: "right" }}>—</td>
                          <td style={{ padding: "3px 6px", textAlign: "right" }}>{formatPaisa(data.unassigned.expenses_paisa)}</td>
                          <td style={{ padding: "3px 6px", textAlign: "right" }}>{formatPaisa(-data.unassigned.expenses_paisa)}</td>
                        </tr>
                      )}
                      <tr style={{ borderTop: "1.5px solid #000", fontWeight: 700 }}>
                        <td style={{ padding: "3px 6px" }}>All branches (total)</td>
                        <td style={{ padding: "3px 6px", textAlign: "right" }}>{formatPaisa(c.net_paisa)}</td>
                        <td style={{ padding: "3px 6px", textAlign: "right" }}>{formatPaisa(c.consumption_paisa)}</td>
                        <td style={{ padding: "3px 6px", textAlign: "right" }}>{formatPaisa(c.gross_profit_paisa)}</td>
                        <td style={{ padding: "3px 6px", textAlign: "right" }}>{formatPaisa(c.expenses_paisa)}</td>
                        <td style={{ padding: "3px 6px", textAlign: "right" }}>{formatPaisa(c.estimated_profit_paisa)}</td>
                      </tr>
                    </tbody>
                  </table>
                  <h2 style={{ fontSize: "15px", margin: "18px 0 6px" }}>
                    Cash &amp; bank balances at {fmtDay(data.balances.as_of)}
                  </h2>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
                    <tbody>
                      {data.balances.accounts.map((a) => (
                        <tr key={a.code}>
                          <td style={{ padding: "3px 6px" }}>{a.name}</td>
                          <td style={{ padding: "3px 6px", textAlign: "right" }}>{formatPaisa(a.balance_paisa)}</td>
                        </tr>
                      ))}
                      <tr style={{ borderTop: "1.5px solid #000", fontWeight: 700 }}>
                        <td style={{ padding: "3px 6px" }}>Total in the books</td>
                        <td style={{ padding: "3px 6px", textAlign: "right" }}>{formatPaisa(data.balances.total_paisa)}</td>
                      </tr>
                    </tbody>
                  </table>
                  <p style={{ fontSize: "11px", color: "#444", marginTop: "14px" }}>
                    Net profit is an estimate: stock used is recipe-based
                    COGS, and net sales is the till&rsquo;s
                    tax-inclusive total. Payroll is the journal&rsquo;s
                    Salary Expense from finalized salary sheets, counted
                    once. For the audited profit use Accounting → P&amp;L.
                  </p>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </main>
  );
}
