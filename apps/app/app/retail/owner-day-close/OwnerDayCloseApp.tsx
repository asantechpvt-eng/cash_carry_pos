"use client";

// Owner Day Close (owner Dec 9, 2026 ~19:44: "ak day close ham ny
// owner k liye b bnana hai") — the whole shop's day on one screen,
// owner/supervisor only. Every figure comes from
// /api/retail/day-close/owner, which aggregates with the same core
// as the cashier Shift Close and the same sources as A-01/A-05/A-21/
// A-27, so this screen always ties to the reports. A minus figure
// is always RED (owner Dec 9: "ye minus ku aya or red ku ni aya").

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { readStoredRetailBranch } from "@/lib/retail-branch-selection";
import { apiGet } from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import { CashFlowBadge, ModeBadge } from "@/lib/CashFlowBadge";
import { cashFlowOfAmount, entryModeBadge, isCashMethod, paymentModeLabel, type CashFlowDirection } from "@/lib/cash-flow-label";
import { csvEscape } from "@/lib/retail-csv";
import { DayClosePopup, SessionCard } from "../day-close/EasyDayClose";
import { PendingDayCloses } from "../day-close/PendingDayCloses";
import {
  OWNER_DAY_CLOSE_PRESETS,
  ownerDayCloseCsvRows,
  ownerDayCloseRange,
  type OwnerDayClosePreset,
} from "@/lib/retail-owner-day-close";
import {
  ErrorBox,
  MenuBackButtons,
  btnCls,
  btnGhostCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  thCls,
  thNumCls,
  theadCls,
  trCls,
} from "../../components/ui";
import {
  IconAccounting,
  IconBanknote,
  IconReports,
  IconStore,
  IconTill,
} from "../../components/icons";
import { currentShiftDate } from "@/lib/retail-shift-time";

interface Bucket {
  bills: number;
  gross_sales_paisa?: number;
  net_sales_paisa?: number;
  gross_paisa: number;
  discount_paisa: number;
  total_paisa: number;
  cash_paisa: number;
  card_paisa: number;
  credit_paisa: number;
  split_paisa: number;
  jazzcash_paisa: number;
  easypaisa_paisa: number;
  bank_transfer_paisa: number;
  cash_on_delivery_paisa: number;
  voids_count: number;
  voids_paisa: number;
  returns_count: number;
  returns_paisa: number;
}
interface BranchRow extends Bucket {
  branch_id: string | null;
  branch_name: string | null;
}
interface CounterRow extends Bucket {
  branch_id: string | null;
  branch_name: string | null;
  counter_no: number;
}
interface CloseRow {
  branch_name: string | null;
  counter_no: number;
  business_date: string;
  counted_cash_paisa: number;
  expected_cash_paisa: number | null;
  variance_paisa: number | null;
  deposit_paisa: number;
  next_float_paisa: number | null;
  counted_by_name: string | null;
}
interface OwnerDayCloseData {
  till_counter_no?: number | null;
  from: string;
  to: string;
  today: string;
  branch_filter: string;
  all_branches: { id: string; name: string }[];
  consolidated: Bucket & { expected_cash_paisa: number };
  branches: BranchRow[];
  counters: CounterRow[];
  expenses: {
    total_paisa: number;
    count: number;
    by_paid_from: Record<string, number>;
  };
  supplier_payments: {
    byMethod: Record<string, number>;
    total: number;
    count: number;
  };
  customer_receipts: {
    byMethod: Record<string, number>;
    total: number;
    count: number;
  };
  drawer: {
    float_paisa: number;
    cash_sale_paisa: number;
    money_received_paisa: number;
    receiving_paisa?: number;
    receiving_by_type?: { type_name: string; total_paisa: number; count: number }[];
    money_entries?: {
      kind: string;
      title: string;
      party: string | null;
      paid_by?: string | null;
      note: string | null;
      method: string | null;
      mode_label?: string | null;
      h_office_name?: string | null;
      amount_paisa: number;
    }[];
    owner_cash_out_paisa?: number;
    purchase_returns_paisa?: number;
    purchase_returns_count?: number;
    cash_expenses_paisa: number;
    cash_supplier_payments_paisa: number;
    manual_return_refunds_paisa?: number;
    safe_drops_paisa: number;
    bank_deposits_paisa: number;
    cash_you_should_have_paisa: number;
    cash_shortage_paisa: number;
    counted_paisa: number | null;
    variance_paisa: number | null;
    closes: CloseRow[];
    attribution?: {
      counters: { counter_no: number; branch_id?: string | null; branch_name?: string | null; drawer_paisa: number }[];
      unattributed: { label: string; drawer_paisa: number };
    };
  };
  banks: {
    id: string;
    name: string;
    is_card_bank: boolean;
    balance_paisa: number;
  }[];
  cash_extra_paisa: number;
  other_income_paisa: number;
  khata_receivable_paisa: number;
  supplier_payable_paisa: number;
  profit: {
    bills: number;
    net_sale_paisa: number;
    net_cogs_paisa: number;
    gross_profit_paisa: number;
    margin_percent: number | null;
  };
}


/** Money, minus always red. */
function Money({
  paisa,
  className = "",
}: {
  paisa: number;
  className?: string;
}) {
  return (
    <span
      className={`${paisa < 0 ? "font-semibold text-red-600" : ""} ${className}`}
    >
      {formatPaisa(paisa)}
    </span>
  );
}

function StatCard({
  label,
  paisa,
  sub,
  tone = "panel",
}: {
  label: string;
  paisa: number;
  sub?: string;
  tone?: "hero" | "panel" | "amber" | "rose";
}) {
  const negative = paisa < 0;
  if (tone === "hero") {
    return (
      <div className="stat-card relative overflow-hidden rounded-3xl bg-gradient-to-br from-[#5d3a36] via-[#7d423c] to-[#8a4a44] p-5 text-white shadow-lg">
        <div className="pointer-events-none absolute -right-8 -top-10 h-32 w-32 rounded-full bg-white/10" />
        <div className="pointer-events-none absolute -bottom-14 -left-6 h-28 w-28 rounded-full bg-white/10" />
        <div className="relative text-[11px] font-bold uppercase tracking-[0.14em] text-[#f0e2c4]">
          {label}
        </div>
        <div className="relative mt-1.5 text-[30px] font-extrabold leading-none tabular-nums">
          {formatPaisa(paisa)}
        </div>
        {sub ? (
          <div className="relative mt-2 text-xs font-medium text-[#f0e2c4]/90">
            {sub}
          </div>
        ) : null}
      </div>
    );
  }
  const bar =
    tone === "amber"
      ? "from-amber-400 to-orange-500"
      : tone === "rose"
        ? "from-rose-400 to-red-500"
        : "from-teal-400 to-emerald-500";
  return (
    <div
      className={`stat-card relative overflow-hidden rounded-3xl border p-5 shadow-sm ${
        negative
          ? "border-red-500/40 bg-red-500/[0.06]"
          : "border-line bg-panel"
      }`}
    >
      <div className={`absolute inset-x-0 top-0 h-1 bg-gradient-to-r ${bar}`} />
      <div className="text-[11px] font-bold uppercase tracking-[0.14em] text-muted">
        {label}
      </div>
      <div className="mt-1.5 text-[28px] font-extrabold leading-none tabular-nums text-ink">
        <Money paisa={paisa} />
      </div>
      {sub ? <div className="mt-2 text-xs font-medium text-muted">{sub}</div> : null}
    </div>
  );
}

/** Premium section shell — icon chip header, clean body. */
function Section({
  title,
  subtitle,
  icon,
  chipCls,
  children,
}: {
  title: string;
  subtitle?: string;
  icon: ReactNode;
  chipCls: string;
  children: ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-3xl border border-line bg-panel shadow-sm">
      <header className="flex items-center gap-3 border-b border-line/70 px-5 py-4">
        <span
          className={`grid h-10 w-10 shrink-0 place-items-center rounded-2xl text-white shadow-sm ${chipCls}`}
        >
          {icon}
        </span>
        <div className="min-w-0">
          <h2 className="truncate text-[15px] font-bold tracking-tight text-ink">
            {title}
          </h2>
          {subtitle ? (
            <p className="truncate text-xs text-muted">{subtitle}</p>
          ) : null}
        </div>
      </header>
      <div className="px-5 py-3">{children}</div>
    </section>
  );
}

/** Payment split row with share bar (Card / Bank / Cash, always separate). */
function PayLine({
  label,
  paisa,
  total,
  barCls,
}: {
  label: string;
  paisa: number;
  total: number;
  barCls: string;
}) {
  const share =
    total > 0 && paisa > 0 ? Math.min(100, (paisa / total) * 100) : 0;
  return (
    <div className="border-b border-line/50 py-2.5 last:border-0">
      <div className="flex items-baseline justify-between gap-4">
        <div className="flex items-center gap-2 text-sm font-medium text-ink">
          <span className={`h-2.5 w-2.5 rounded-full ${barCls}`} />
          {label}
        </div>
        <div className="flex items-baseline gap-2 tabular-nums">
          {total > 0 ? (
            <span className="text-xs font-medium text-muted">
              {share.toFixed(0)}%
            </span>
          ) : null}
          <span className="font-bold">
            <Money paisa={paisa} />
          </span>
        </div>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-inset">
        <div
          className={`h-full rounded-full ${barCls} transition-all duration-500`}
          style={{ width: `${share}%` }}
        />
      </div>
    </div>
  );
}

function Line({
  label,
  paisa,
  strong,
  sub,
  cashFlow,
  modeBadge,
}: {
  label: string;
  paisa: number;
  strong?: boolean;
  sub?: string;
  /** Cash+/Cash- badge (owner Dec 12, 2026): cash in/out only —
   * balances, totals across methods and profit lines pass nothing. */
  cashFlow?: CashFlowDirection | null;
  /** Payment-mode badge for NON-cash entries (owner Dec 23,
   * 2026): Head Office / Bank Transfer / Card entries carry
   * their mode as a pill next to the amount too. */
  modeBadge?: { label: string; direction: CashFlowDirection } | null;
}) {
  if (strong) {
    return (
      <div
        className={`my-2 flex items-baseline justify-between gap-4 rounded-2xl px-4 py-3 ${
          paisa < 0 ? "bg-red-500/10" : "bg-emerald-500/10"
        }`}
      >
        <div className="font-bold text-ink">
          {label}
          {sub ? (
            <span className="ml-2 text-xs font-medium text-muted">{sub}</span>
          ) : null}
        </div>
        <div className="text-lg font-extrabold tabular-nums">
          <Money paisa={paisa} />
          <CashFlowBadge direction={cashFlow ?? null} />
          <ModeBadge badge={modeBadge ?? null} />
        </div>
      </div>
    );
  }
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-line/50 py-2 last:border-0">
      <div className="text-sm text-ink2">
        {label}
        {sub ? <span className="ml-2 text-xs text-muted">{sub}</span> : null}
      </div>
      <div className="font-semibold tabular-nums text-ink">
        <Money paisa={paisa} />
        <CashFlowBadge direction={cashFlow ?? null} />
        <ModeBadge badge={modeBadge ?? null} />
      </div>
    </div>
  );
}

const METHOD_LABELS: Record<string, string> = {
  cash: "Cash",
  card: "Card",
  bank_transfer: "Bank Transfer",
  cheque: "Cheque",
  jazzcash: "JazzCash",
  easypaisa: "EasyPaisa",
};

function methodLines(byMethod: Record<string, number>) {
  return Object.entries(byMethod)
    .filter(([, v]) => v !== 0)
    .sort((a, b) => b[1] - a[1])
    .map(([m, v]) => ({ label: METHOD_LABELS[m] ?? m, paisa: v }));
}

export default function OwnerDayCloseApp() {
  const [preset, setPreset] = useState<OwnerDayClosePreset>("today");
  const [customFrom, setCustomFrom] = useState(currentShiftDate());
  const [customTo, setCustomTo] = useState(currentShiftDate());
  const [branch, setBranch] = useState<string>(() => readStoredRetailBranch() ?? "all");
  const [data, setData] = useState<OwnerDayCloseData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [showClose, setShowClose] = useState(false);
  // (Dec 12, owner: "day close k bd session open wali screen ay
  // phr e opening float k sat session open ho") After a TODAY
  // close the session-open screen appears right here, with the
  // opening float — the day summary stays visible above, but the
  // counter cannot punch again until the next session opens.
  // Past-day settles never set this (DayClosePopup only calls
  // onShiftClosed for today).
  const [sessionGate, setSessionGate] = useState<{
    date: string;
    counterNo: number;
    branchId: string | null;
  } | null>(null);

  const range = useMemo(() => {
    if (preset === "custom") return { from: customFrom, to: customTo };
    return ownerDayCloseRange(preset, currentShiftDate()) ?? {
      from: currentShiftDate(),
      to: currentShiftDate(),
    };
  }, [preset, customFrom, customTo]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const q = new URLSearchParams({
        from: range.from,
        to: range.to,
        branch,
      });
      const d = await apiGet<OwnerDayCloseData>(
        `/api/retail/day-close/owner?${q.toString()}`,
      );
      setData(d);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load Day Close.");
    } finally {
      setLoading(false);
    }
  }, [range.from, range.to, branch]);

  useEffect(() => {
    void load();
  }, [load]);

  const c = data?.consolidated;
  const cardBank = data?.banks.find((b) => b.is_card_bank);
  const bank = data?.banks.find((b) => !b.is_card_bank);
  const branchLabel =
    branch === "all"
      ? "All branches"
      : (data?.all_branches.find((b) => b.id === branch)?.name ?? "Branch");

  const downloadCsv = () => {
    if (!data || !c) return;
    const rows = ownerDayCloseCsvRows({
      from: data.from,
      to: data.to,
      branchLabel,
      bills: c.bills,
      grossPaisa: c.gross_paisa,
      discountPaisa: c.discount_paisa,
      totalSalePaisa: c.total_paisa,
      returnsCount: c.returns_count,
      returnsPaisa: c.returns_paisa,
      voidsCount: c.voids_count,
      voidsPaisa: c.voids_paisa,
      cashPaisa: c.cash_paisa,
      cardPaisa: c.card_paisa,
      cardBankName: cardBank?.name ?? "Card Bank",
      bankTransferPaisa: c.bank_transfer_paisa,
      bankName: bank?.name ?? "Bank",
      creditPaisa: c.credit_paisa,
      jazzcashPaisa: c.jazzcash_paisa,
      easypaisaPaisa: c.easypaisa_paisa,
      codPaisa: c.cash_on_delivery_paisa,
      expensesPaisa: data.expenses.total_paisa,
      supplierPaymentsPaisa: data.supplier_payments.total,
      customerReceiptsPaisa: data.customer_receipts.total,
      grossProfitPaisa: data.profit.gross_profit_paisa,
      netSalePaisa: data.profit.net_sale_paisa,
      cogsPaisa: data.profit.net_cogs_paisa,
      cashExtraPaisa: data.cash_extra_paisa,
      otherIncomePaisa: data.other_income_paisa,
      marginPercent: data.profit.margin_percent,
      floatPaisa: data.drawer.float_paisa,
      cashYouShouldHavePaisa: data.drawer.cash_you_should_have_paisa,
      countedPaisa: data.drawer.counted_paisa,
      cashShortagePaisa: data.drawer.cash_shortage_paisa,
      variancePaisa: data.drawer.variance_paisa,
      banks: data.banks.map((b) => ({
        name: b.name,
        channel: b.is_card_bank ? "Card" : "Bank",
        balancePaisa: b.balance_paisa,
      })),
      khataReceivablePaisa: data.khata_receivable_paisa,
      supplierPayablePaisa: data.supplier_payable_paisa,
      branches: data.branches.map((b) => ({
        name: b.branch_name ?? "No branch",
        bills: b.bills,
        totalPaisa: b.total_paisa,
        cashPaisa: b.cash_paisa,
        cardPaisa: b.card_paisa,
        bankTransferPaisa: b.bank_transfer_paisa,
        creditPaisa: b.credit_paisa,
      })),
      counters: data.counters.map((x) => ({
        branchName: x.branch_name ?? "No branch",
        counterNo: x.counter_no,
        bills: x.bills,
        totalPaisa: x.total_paisa,
        cashPaisa: x.cash_paisa,
      })),
    });
    const csv = rows.map((r) => r.map(csvEscape).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `acc-day-close-${data.from}-to-${data.to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="mx-auto w-full max-w-[1440px] px-4 pb-10 sm:px-6">
      {/* Header band (owner Dec 9 ~23:48: heading + description
          design mein fit nahi lag rahi) — one tidy card: Menu/Back,
          title + one-line description, actions aligned on the same
          row. Figures/logic unchanged. */}
      <div className="mb-5 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-3xl border border-line bg-panel px-4 py-3.5 shadow-sm sm:px-5">
        <MenuBackButtons />
        <div className="min-w-0 flex-1">
          <h1 className="text-[24px] font-bold leading-none tracking-tight text-ink">
            Day Close
          </h1>
          <p className="mt-1.5 text-sm leading-snug text-muted lg:whitespace-nowrap">
            Sale, cash in and out, drawer, banks and profit · Owner / supervisor only
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            className="inline-flex h-11 items-center rounded-xl bg-emerald-600 px-6 text-base font-bold text-white shadow-sm transition hover:bg-emerald-700"
            onClick={() => setShowClose(true)}
          >
            Day Close
          </button>
          <button
            type="button"
            className={`${btnGhostCls} inline-flex h-11 items-center px-4`}
            onClick={downloadCsv}
            disabled={!data}
          >
            Download CSV
          </button>
          <button
            type="button"
            className={`${btnCls} inline-flex h-11 items-center px-5`}
            onClick={() => window.print()}
            disabled={!data}
          >
            Print
          </button>
        </div>
      </div>

      {/* (Dec 12) Session-open screen after a Day Close: the day
          is closed, so the next session opens here with the
          opening float (kept float prefilled) before any punching.
          The summary below stays readable; the counter itself is
          blocked by the closed session until this opens. */}
      {sessionGate ? (
        <div className="mb-5">
          <p className="mb-2 text-base font-bold text-ink">
            Day closed — open the next session to start punching again
          </p>
          <SessionCard
            date={sessionGate.date}
            counterNo={sessionGate.counterNo}
            manageCounter
            branchId={sessionGate.branchId ?? "all"}
            onChanged={() => void load()}
          />
        </div>
      ) : null}

      {/* Date chips + branch */}
      <div className="mb-5 flex flex-wrap items-center gap-3 rounded-3xl border border-line bg-panel p-3 shadow-sm">
        <div className="flex flex-wrap items-center gap-1 rounded-full bg-inset p-1">
        {OWNER_DAY_CLOSE_PRESETS.map((p) => (
          <button
            key={p.key}
            type="button"
            onClick={() => setPreset(p.key)}
            className={`rounded-full px-4 py-2 text-sm font-semibold transition-all ${
              preset === p.key
                ? "bg-gradient-to-r from-[#7d423c] to-[#9c4a44] text-white shadow-md"
                : "text-ink2 hover:bg-panel hover:text-ink"
            }`}
          >
            {p.label}
          </button>
        ))}
        </div>
        {preset === "custom" ? (
          <span className="flex items-center gap-2">
            <input
              type="date"
              className="rounded-xl border border-line bg-inset px-3 py-1.5 text-sm text-ink"
              value={customFrom}
              onChange={(e) => setCustomFrom(e.target.value)}
              aria-label="From date"
            />
            <span className="text-muted">to</span>
            <input
              type="date"
              className="rounded-xl border border-line bg-inset px-3 py-1.5 text-sm text-ink"
              value={customTo}
              onChange={(e) => setCustomTo(e.target.value)}
              aria-label="To date"
            />
          </span>
        ) : null}
        <span className="ml-auto flex items-center gap-2">
          <label className="text-sm font-semibold text-muted" htmlFor="odc-branch">
            Branch
          </label>
          <select
            id="odc-branch"
            className="rounded-full border border-line bg-inset px-4 py-2 text-sm font-semibold text-ink outline-none transition hover:border-emerald-400"
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
          >
            <option value="all">All branches</option>
            {(data?.all_branches ?? []).map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </span>
      </div>

      {/* Pending Day Closes (owner Dec 10 ~14:00): kal close miss
          ho to pending din + har din ka hisaab saaf yahin, oldest
          first settle. Nothing renders when all settled. */}
      <PendingDayCloses branch={branch} title="Pending Day Closes" onSettled={() => void load()} canClearAll />

      {error ? <ErrorBox error={error} /> : null}
      {loading && !data ? (
        <div className="py-16 text-center text-muted">Loading the day…</div>
      ) : null}

      {data && c ? (
        <div className={loading ? "opacity-60 transition-opacity" : ""}>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-emerald-500/10 px-3.5 py-1.5 text-sm font-bold text-emerald-700 dark:text-emerald-300">
              {data.from === data.to
                ? data.from
                : `${data.from} to ${data.to}`}
            </span>
            <span className="rounded-full bg-inset px-3.5 py-1.5 text-sm font-semibold text-ink2">
              {branchLabel}
            </span>
            <span className="text-xs text-muted">
              Use the Day Close button above to count the cash and close the day.
            </span>
          </div>

          {/* Headline figures */}
          <div className="mb-5 grid grid-cols-2 gap-4 lg:grid-cols-4">
            <StatCard
              label="Net Sales"
              paisa={c.net_sales_paisa ?? c.total_paisa}
              sub={`${c.bills} bills · Gross Sales ${formatPaisa(c.gross_sales_paisa ?? c.total_paisa)} · Returns ${formatPaisa(c.returns_paisa)}`}
              tone="hero"
            />
            <StatCard
              label="Gross profit"
              paisa={data.profit.gross_profit_paisa}
              sub={
                data.profit.margin_percent === null
                  ? "margin —"
                  : `margin ${data.profit.margin_percent}%`
              }
            />
            <StatCard
              tone="amber"
              label="Cash you should have"
              paisa={data.drawer.cash_you_should_have_paisa}
              sub={
                data.drawer.cash_shortage_paisa > 0
                  ? `Cash Shortage ${formatPaisa(data.drawer.cash_shortage_paisa)}`
                  : data.drawer.counted_paisa === null
                    ? "not counted yet"
                    : `counted ${formatPaisa(data.drawer.counted_paisa)}`
              }
            />
            <StatCard
              tone="rose"
              label="Expenses"
              paisa={data.expenses.total_paisa}
              sub={`${data.expenses.count} entries`}
            />
          </div>

          <div className="grid items-start gap-5 lg:grid-cols-2">
            <Section
              title="Sale & Profit"
              subtitle="Gross Sales to net profit, one clear account"
              icon={<IconReports className="h-5 w-5" />}
              chipCls="bg-gradient-to-br from-[#5da88a] to-[#5f8f88]"
            >
              <Line
                label="Gross Sales"
                paisa={c.gross_sales_paisa ?? c.total_paisa}
                sub={`${c.bills} bills · before discount`}
              />
              <Line
                label="Less: Discount"
                paisa={-c.discount_paisa}
                sub="discount given on the day's bills"
              />
              <Line
                label="Net Sales"
                paisa={c.net_sales_paisa ?? c.total_paisa}
                strong
              />
              <Line
                label="Returns"
                paisa={c.returns_paisa}
                sub={`${c.returns_count} bills · already taken out of the figures above`}
              />
              <Line
                label="Void bills"
                paisa={c.voids_paisa}
                sub={`${c.voids_count} bills`}
              />
              <Line label="Net sale (after returns)" paisa={data.profit.net_sale_paisa} />
              <Line label="Cost of goods (COGS)" paisa={data.profit.net_cogs_paisa} />
              <Line
                label="Gross profit"
                paisa={data.profit.gross_profit_paisa}
                strong
                sub={
                  data.profit.margin_percent === null
                    ? undefined
                    : `${data.profit.margin_percent}% margin`
                }
              />
              {data.cash_extra_paisa > 0 ? (
                <Line label="Cash Extra (profit hit +)" paisa={data.cash_extra_paisa} />
              ) : null}
              <Line label="Other income (incl. Cash Extra)" paisa={data.other_income_paisa} />
              <Line label="Less: expenses" paisa={-data.expenses.total_paisa} />
              <Line
                label="Net profit"
                paisa={
                  data.profit.gross_profit_paisa +
                  data.other_income_paisa -
                  data.expenses.total_paisa
                }
                strong
                sub="gross + other income − expenses"
              />
            </Section>

            <Section
              title="How the sale was paid"
              subtitle="Card and Bank Transfer are always separate"
              icon={<IconBanknote className="h-5 w-5" />}
              chipCls="bg-gradient-to-br from-[#7d9bb8] to-[#5b84a8]"
            >
              {(() => {
                const paidTotal =
                  Math.max(0, c.cash_paisa) +
                  Math.max(0, c.card_paisa) +
                  Math.max(0, c.bank_transfer_paisa) +
                  Math.max(0, c.credit_paisa) +
                  Math.max(0, c.jazzcash_paisa) +
                  Math.max(0, c.easypaisa_paisa) +
                  Math.max(0, c.cash_on_delivery_paisa);
                return (
                  <>
                    <PayLine
                      label="Cash"
                      paisa={c.cash_paisa}
                      total={paidTotal}
                      barCls="bg-emerald-500"
                    />
                    <PayLine
                      label={`Card — ${cardBank?.name ?? "Card Bank"}`}
                      paisa={c.card_paisa}
                      total={paidTotal}
                      barCls="bg-sky-500"
                    />
                    <PayLine
                      label={`Bank Transfer — ${bank?.name ?? "Bank"}`}
                      paisa={c.bank_transfer_paisa}
                      total={paidTotal}
                      barCls="bg-violet-500"
                    />
                    <PayLine
                      label="Credit"
                      paisa={c.credit_paisa}
                      total={paidTotal}
                      barCls="bg-amber-500"
                    />
                    {c.jazzcash_paisa !== 0 ? (
                      <PayLine
                        label="JazzCash"
                        paisa={c.jazzcash_paisa}
                        total={paidTotal}
                        barCls="bg-rose-500"
                      />
                    ) : null}
                    {c.easypaisa_paisa !== 0 ? (
                      <PayLine
                        label="EasyPaisa"
                        paisa={c.easypaisa_paisa}
                        total={paidTotal}
                        barCls="bg-teal-500"
                      />
                    ) : null}
                    {c.cash_on_delivery_paisa !== 0 ? (
                      <PayLine
                        label="Cash on Delivery"
                        paisa={c.cash_on_delivery_paisa}
                        total={paidTotal}
                        barCls="bg-orange-500"
                      />
                    ) : null}
                  </>
                );
              })()}
              {c.split_paisa !== 0 ? (
                <div className="pt-1 text-xs text-muted">
                  Split bills {formatPaisa(c.split_paisa)} — each part is
                  already counted in its own line above.
                </div>
              ) : null}
            </Section>

            <Section
              title="Cash in / out (ledgers)"
              subtitle="Customer receipts, supplier payments, expenses"
              icon={<IconAccounting className="h-5 w-5" />}
              chipCls="bg-gradient-to-br from-[#a293c4] to-[#8a7ab8]"
            >
              <Line
                label="Customer receipts"
                paisa={data.customer_receipts.total}
                sub={`${data.customer_receipts.count} entries`}
              />
              {methodLines(data.customer_receipts.byMethod).map((l) => (
                <div key={`cr-${l.label}`} className="pl-4">
                  <Line label={l.label} paisa={l.paisa} cashFlow={l.label === "Cash" ? "in" : null} />
                </div>
              ))}
              <Line
                label="Supplier payments"
                paisa={data.supplier_payments.total}
                sub={`${data.supplier_payments.count} entries`}
              />
              {methodLines(data.supplier_payments.byMethod).map((l) => (
                <div key={`sp-${l.label}`} className="pl-4">
                  <Line label={l.label} paisa={l.paisa} cashFlow={l.label === "Cash" ? "out" : null} />
                </div>
              ))}
              <Line
                label="Expenses"
                paisa={data.expenses.total_paisa}
                sub={`${data.expenses.count} entries`}
              />
              {Object.entries(data.expenses.by_paid_from)
                .filter(([, v]) => v !== 0)
                .map(([k, v]) => (
                  <div key={`exp-${k}`} className="pl-4">
                    <Line
                      label={
                        k === "bank"
                          ? "Paid from bank"
                          : k === "h_office"
                            ? "Paid from Head Office"
                            : k === "card"
                              ? "Paid from card"
                              : "Paid from cash"
                      }
                      paisa={v}
                      cashFlow={k === "cash" ? "out" : null}
                    />
                  </div>
                ))}
              <Line
                label="Total cash in (receipts)"
                paisa={data.customer_receipts.total}
                strong
              />
              <Line
                label="Total cash out (supplier + expenses)"
                paisa={data.supplier_payments.total + data.expenses.total_paisa}
                strong
              />
            </Section>

            <Section
              title="Cash drawer"
              subtitle="Float in, cash out — what should be in the drawer"
              icon={<IconTill className="h-5 w-5" />}
              chipCls="bg-gradient-to-br from-[#c9a86a] to-[#c07f5a]"
            >
              <Line label="Opening float" paisa={data.drawer.float_paisa} />
              <Line label="Cash sale" paisa={data.drawer.cash_sale_paisa} cashFlow="in" />
              <Line
                label="Cash received (credit)"
                paisa={data.drawer.money_received_paisa}
                cashFlow="in"
              />
              {(data.drawer.receiving_by_type ?? []).length > 0 ? (
                (data.drawer.receiving_by_type ?? []).map((t) => (
                  <Line
                    key={t.type_name}
                    label={`Receiving — ${t.type_name}${t.count > 1 ? ` (${t.count})` : ""}`}
                    paisa={t.total_paisa}
                    cashFlow="in"
                  />
                ))
              ) : (
                <Line
                  label="Receiving (cash in at counter)"
                  paisa={data.drawer.receiving_paisa ?? 0}
                  cashFlow="in"
                />
              )}
              <Line
                label="Head Office"
                paisa={-(data.drawer.owner_cash_out_paisa ?? 0)}
                cashFlow="out"
              />
              <Line
                label="Cash expenses"
                paisa={-data.drawer.cash_expenses_paisa}
                cashFlow="out"
              />
              <Line
                label="Cash supplier payments"
                paisa={-data.drawer.cash_supplier_payments_paisa}
                cashFlow="out"
              />
              {(data.drawer.manual_return_refunds_paisa ?? 0) !== 0 ? (
                <Line
                  label="Manual return refunds"
                  paisa={-(data.drawer.manual_return_refunds_paisa ?? 0)}
                  cashFlow="out"
                />
              ) : null}
              {data.drawer.safe_drops_paisa !== 0 ? (
                <Line label="Safe drops" paisa={-data.drawer.safe_drops_paisa} cashFlow="out" />
              ) : null}
              {data.drawer.bank_deposits_paisa !== 0 ? (
                <Line
                  label="Deposited to bank"
                  paisa={-data.drawer.bank_deposits_paisa}
                  cashFlow="out"
                />
              ) : null}
              <Line
                label="Cash you should have"
                paisa={data.drawer.cash_you_should_have_paisa}
                strong
              />
              {(data.drawer.attribution?.counters ?? []).map((ct) => (
                <Line
                  key={`${ct.branch_id ?? ""}-${ct.counter_no}`}
                  label={`${ct.branch_name ? `${ct.branch_name} ` : ""}Counter ${ct.counter_no} drawer`}
                  paisa={ct.drawer_paisa}
                  sub="own float + own cash sale + own receiving − own payments"
                />
              ))}
              {data.drawer.attribution ? (
                <Line
                  label={data.drawer.attribution.unattributed.label}
                  paisa={data.drawer.attribution.unattributed.drawer_paisa}
                  sub="charged to no counter"
                />
              ) : null}
              {(data.drawer.money_entries ?? []).map((e, i) => (
                <Line
                  key={`${e.kind}-${i}`}
                  label={`${e.kind === "expense" ? "Expense — " : e.kind === "receiving" ? "Receiving — " : e.kind === "customer_receipt" ? "Received — " : e.kind === "supplier_payment" ? "Paid — " : ""}${e.title}${e.kind === "expense" && e.h_office_name ? ` (Head Office — ${e.h_office_name})` : ""}${e.party ? (e.kind === "expense" ? ` to ${e.party}` : (e.kind === "owner_cash_out" || e.title === "Head Office") ? ` — ${e.party}` : e.kind === "supplier_payment" || e.kind === "customer_receipt" ? ` (ACC Account — ${e.party})` : e.kind === "purchase_return" || e.kind === "purchase_return_cancelled" ? ` — ${e.party}` : ` from ${e.party}`) : ""}${e.paid_by ? ` (ACC Account — ${e.paid_by})` : ""}${e.note ? ` (${e.note})` : ""}${(e.mode_label ?? paymentModeLabel(e.method)) ? ` · ${e.mode_label ?? paymentModeLabel(e.method)}` : ""}`}
                  paisa={e.amount_paisa}
                  cashFlow={isCashMethod(e.method) ? cashFlowOfAmount(e.amount_paisa) : null}
                  modeBadge={entryModeBadge(e.method, e.mode_label, e.amount_paisa)}
                />
              ))}
              {data.drawer.cash_shortage_paisa > 0 ? (
                <Line
                  label="Cash Shortage"
                  paisa={-data.drawer.cash_shortage_paisa}
                  cashFlow="out"
                  strong
                />
              ) : data.drawer.variance_paisa !== null &&
                data.drawer.variance_paisa < 0 ? (
                <Line
                  label="Cash Shortage"
                  paisa={data.drawer.variance_paisa}
                  cashFlow="out"
                  strong
                />
              ) : null}
              {data.cash_extra_paisa > 0 ? (
                <Line label="Cash Extra" paisa={data.cash_extra_paisa} cashFlow="in" strong />
              ) : data.drawer.variance_paisa !== null &&
                data.drawer.variance_paisa > 0 ? (
                <Line label="Cash Extra" paisa={data.drawer.variance_paisa} cashFlow="in" strong />
              ) : null}
              {data.drawer.counted_paisa !== null ? (
                <Line label="Counted cash" paisa={data.drawer.counted_paisa} />
              ) : (
                <div className="pt-1 text-xs text-muted">
                  Day not counted / closed yet for this range.
                </div>
              )}
              {data.drawer.variance_paisa !== null ? (
                <Line
                  label={
                    data.drawer.variance_paisa < 0
                      ? "Short"
                      : data.drawer.variance_paisa > 0
                        ? "Extra"
                        : "Difference"
                  }
                  paisa={data.drawer.variance_paisa}
                  strong
                />
              ) : null}
              {data.drawer.closes.map((x, i) => (
                <div key={i} className="pt-1 text-xs text-muted">
                  {x.branch_name ?? "Branch"} Counter {x.counter_no} ·{" "}
                  {x.business_date} · counted{" "}
                  {formatPaisa(x.counted_cash_paisa)}
                  {x.counted_by_name ? ` by ${x.counted_by_name}` : ""}
                  {x.deposit_paisa
                    ? ` · deposit ${formatPaisa(x.deposit_paisa)}`
                    : ""}
                  {x.next_float_paisa !== null
                    ? ` · next float ${formatPaisa(x.next_float_paisa)}`
                    : ""}
                </div>
              ))}
            </Section>

            <Section
              title="Bank balances (now)"
              subtitle="Card money and bank money, never mixed"
              icon={<IconBanknote className="h-5 w-5" />}
              chipCls="bg-gradient-to-br from-[#5f8f88] to-[#5da88a]"
            >
              {data.banks.length === 0 ? (
                <div className="text-sm text-muted">No bank accounts yet.</div>
              ) : (
                <div className="grid gap-3 py-2 sm:grid-cols-2">
                  {data.banks.map((b) => (
                    <div
                      key={b.id}
                      className={`rounded-2xl border p-4 ${
                        b.is_card_bank
                          ? "border-sky-500/30 bg-sky-500/[0.07]"
                          : "border-violet-500/30 bg-violet-500/[0.07]"
                      }`}
                    >
                      <span
                        className={`inline-block rounded-full px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-white ${
                          b.is_card_bank ? "bg-sky-500" : "bg-violet-500"
                        }`}
                      >
                        {b.is_card_bank ? "Card" : "Bank Transfer"}
                      </span>
                      <div className="mt-2 text-sm font-bold text-ink">
                        {b.name}
                      </div>
                      <div className="mt-0.5 text-[22px] font-extrabold tabular-nums text-ink">
                        <Money paisa={b.balance_paisa} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <div className="pt-1 text-xs text-muted">
                Card money and bank money are always separate.
              </div>
            </Section>

            <Section
              title="Position now"
              subtitle="What customers owe us, what we owe suppliers"
              icon={<IconStore className="h-5 w-5" />}
              chipCls="bg-gradient-to-br from-[#c98a92] to-[#b3544e]"
            >
              <div className="grid gap-3 py-2 sm:grid-cols-2">
                <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/[0.07] p-4">
                  <div className="text-[11px] font-bold uppercase tracking-[0.12em] text-muted">
                    Credit receivable
                  </div>
                  <div className="mt-1 text-[22px] font-extrabold tabular-nums text-ink">
                    <Money paisa={data.khata_receivable_paisa} />
                  </div>
                  <div className="mt-0.5 text-xs text-muted">
                    Customers owe us
                  </div>
                </div>
                <div className="rounded-2xl border border-rose-500/30 bg-rose-500/[0.07] p-4">
                  <div className="text-[11px] font-bold uppercase tracking-[0.12em] text-muted">
                    Supplier payable
                  </div>
                  <div className="mt-1 text-[22px] font-extrabold tabular-nums text-ink">
                    <Money paisa={data.supplier_payable_paisa} />
                  </div>
                  <div className="mt-0.5 text-xs text-muted">We owe suppliers</div>
                </div>
              </div>
            </Section>
          </div>

          {/* Branch-wise */}
          <div className="mt-5">
            <Section
              title="Branch-wise sale"
              subtitle="Every branch, side by side"
              icon={<IconStore className="h-5 w-5" />}
              chipCls="bg-gradient-to-br from-[#5da88a] to-[#4f9577]"
            >
              <div className={tableWrapCls}>
                <table className="w-full">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Branch</th>
                      <th className={thNumCls}>Bills</th>
                      <th className={thNumCls}>Net Sales</th>
                      <th className={thNumCls}>Cash</th>
                      <th className={thNumCls}>Card</th>
                      <th className={thNumCls}>Bank Transfer</th>
                      <th className={thNumCls}>Credit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.branches.map((b, i) => (
                      <tr key={b.branch_id ?? `none-${i}`} className={trCls}>
                        <td className={tdCls}>{b.branch_name ?? "No branch"}</td>
                        <td className={tdNumCls}>{b.bills}</td>
                        <td className={tdNumCls}>
                          <Money paisa={b.total_paisa} />
                        </td>
                        <td className={tdNumCls}>
                          <Money paisa={b.cash_paisa} />
                        </td>
                        <td className={tdNumCls}>
                          <Money paisa={b.card_paisa} />
                        </td>
                        <td className={tdNumCls}>
                          <Money paisa={b.bank_transfer_paisa} />
                        </td>
                        <td className={tdNumCls}>
                          <Money paisa={b.credit_paisa} />
                        </td>
                      </tr>
                    ))}
                    {data.branches.length > 1 ? (
                      <tr className="border-t-2 border-line bg-emerald-500/[0.06] font-bold">
                        <td className={tdCls}>Total</td>
                        <td className={tdNumCls}>
                          {data.branches.reduce((a, b) => a + b.bills, 0)}
                        </td>
                        <td className={tdNumCls}>
                          <Money
                            paisa={data.branches.reduce(
                              (a, b) => a + b.total_paisa,
                              0,
                            )}
                          />
                        </td>
                        <td className={tdNumCls}>
                          <Money
                            paisa={data.branches.reduce(
                              (a, b) => a + b.cash_paisa,
                              0,
                            )}
                          />
                        </td>
                        <td className={tdNumCls}>
                          <Money
                            paisa={data.branches.reduce(
                              (a, b) => a + b.card_paisa,
                              0,
                            )}
                          />
                        </td>
                        <td className={tdNumCls}>
                          <Money
                            paisa={data.branches.reduce(
                              (a, b) => a + b.bank_transfer_paisa,
                              0,
                            )}
                          />
                        </td>
                        <td className={tdNumCls}>
                          <Money
                            paisa={data.branches.reduce(
                              (a, b) => a + b.credit_paisa,
                              0,
                            )}
                          />
                        </td>
                      </tr>
                    ) : null}
                    {data.branches.length === 0 ? (
                      <tr className={trCls}>
                        <td className={tdCls} colSpan={7}>
                          No sale in this range.
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
            </Section>
          </div>

          {/* Counter-wise */}
          <div className="mt-5">
            <Section
              title="Counter-wise sale"
              subtitle="Every counter, side by side"
              icon={<IconTill className="h-5 w-5" />}
              chipCls="bg-gradient-to-br from-slate-500 to-slate-700"
            >
              <div className={tableWrapCls}>
                <table className="w-full">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Counter</th>
                      <th className={thNumCls}>Bills</th>
                      <th className={thNumCls}>Net Sales</th>
                      <th className={thNumCls}>Cash</th>
                      <th className={thNumCls}>Card</th>
                      <th className={thNumCls}>Bank Transfer</th>
                      <th className={thNumCls}>Credit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.counters.map((x, i) => (
                      <tr
                        key={`${x.branch_id ?? "none"}-${x.counter_no}-${i}`}
                        className={trCls}
                      >
                        <td className={tdCls}>
                          {x.branch_name ?? "No branch"} · Counter {x.counter_no}
                        </td>
                        <td className={tdNumCls}>{x.bills}</td>
                        <td className={tdNumCls}>
                          <Money paisa={x.total_paisa} />
                        </td>
                        <td className={tdNumCls}>
                          <Money paisa={x.cash_paisa} />
                        </td>
                        <td className={tdNumCls}>
                          <Money paisa={x.card_paisa} />
                        </td>
                        <td className={tdNumCls}>
                          <Money paisa={x.bank_transfer_paisa} />
                        </td>
                        <td className={tdNumCls}>
                          <Money paisa={x.credit_paisa} />
                        </td>
                      </tr>
                    ))}
                    {data.counters.length === 0 ? (
                      <tr className={trCls}>
                        <td className={tdCls} colSpan={7}>
                          No sale in this range.
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
            </Section>
          </div>
        </div>
      ) : null}
      {showClose && (
        <DayClosePopup
          mode="close"
          counterNo={data?.till_counter_no ?? 99}
          manageCounter
          branchId={branch}
          onClose={() => {
            setShowClose(false);
            void load();
          }}
          onShiftClosed={(closed) => {
            setSessionGate({
              date: currentShiftDate(),
              counterNo: closed.counterNo,
              branchId: closed.branchId,
            });
          }}
          onSessionOpened={() => {
            setSessionGate(null);
            setShowClose(false);
            void load();
          }}
        />
      )}
    </div>
  );
}
