"use client";

// Owner Day Close (owner Dec 9, 2026 ~19:44: "ak day close ham ny
// owner k liye b bnana hai") — the whole shop's day on one screen,
// owner/supervisor only. Every figure comes from
// /api/retail/day-close/owner, which aggregates with the same core
// as the cashier Day Close and the same sources as A-01/A-05/A-21/
// A-27, so this screen always ties to the reports. A minus figure
// is always RED (owner Dec 9: "ye minus ku aya or red ku ni aya").

import { useCallback, useEffect, useMemo, useState } from "react";
import { apiGet } from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import { csvEscape } from "@/lib/retail-csv";
import { DayClosePopup } from "../day-close/EasyDayClose";
import {
  OWNER_DAY_CLOSE_PRESETS,
  ownerDayCloseCsvRows,
  ownerDayCloseRange,
  type OwnerDayClosePreset,
} from "@/lib/retail-owner-day-close";
import {
  Card,
  ErrorBox,
  PageHeader,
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

interface Bucket {
  bills: number;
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
    cash_expenses_paisa: number;
    cash_supplier_payments_paisa: number;
    safe_drops_paisa: number;
    bank_deposits_paisa: number;
    cash_you_should_have_paisa: number;
    cash_shortage_paisa: number;
    counted_paisa: number | null;
    variance_paisa: number | null;
    closes: CloseRow[];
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

function todayKarachi(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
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
  accent,
}: {
  label: string;
  paisa: number;
  sub?: string;
  accent?: boolean;
}) {
  return (
    <div
      className={`rounded-2xl border p-4 shadow-sm ${
        accent
          ? "border-emerald-200 bg-emerald-50"
          : "border-line bg-panel"
      }`}
    >
      <div className="text-[11px] font-semibold uppercase tracking-wide text-muted">
        {label}
      </div>
      <div className="mt-1 text-[22px] font-bold leading-tight text-ink">
        <Money paisa={paisa} />
      </div>
      {sub ? <div className="mt-0.5 text-xs text-muted">{sub}</div> : null}
    </div>
  );
}

function Line({
  label,
  paisa,
  strong,
  sub,
}: {
  label: string;
  paisa: number;
  strong?: boolean;
  sub?: string;
}) {
  return (
    <div
      className={`flex items-baseline justify-between gap-4 py-1.5 ${
        strong ? "border-t border-line pt-2.5" : ""
      }`}
    >
      <div className={strong ? "font-semibold text-ink" : "text-ink"}>
        {label}
        {sub ? <span className="ml-2 text-xs text-muted">{sub}</span> : null}
      </div>
      <div
        className={`tabular-nums ${strong ? "text-lg font-bold" : "font-medium"}`}
      >
        <Money paisa={paisa} />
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
  const [customFrom, setCustomFrom] = useState(todayKarachi());
  const [customTo, setCustomTo] = useState(todayKarachi());
  const [branch, setBranch] = useState<string>("all");
  const [data, setData] = useState<OwnerDayCloseData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [showClose, setShowClose] = useState(false);

  const range = useMemo(() => {
    if (preset === "custom") return { from: customFrom, to: customTo };
    return ownerDayCloseRange(preset, todayKarachi()) ?? {
      from: todayKarachi(),
      to: todayKarachi(),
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
      setError(e instanceof Error ? e.message : "Could not load ACC Day Close.");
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
    <div className="mx-auto w-full max-w-6xl px-4 pb-10">
      <PageHeader
        title="ACC Day Close"
        subtitle="The whole shop's day on one screen — sale, money in and out, drawer, banks and profit. Owner / supervisor only."
        actions={
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="rounded-xl bg-emerald-600 px-6 py-3 text-base font-bold text-white shadow-sm transition hover:bg-emerald-700"
              onClick={() => setShowClose(true)}
            >
              Day Close
            </button>
            <button type="button" className={btnGhostCls} onClick={downloadCsv} disabled={!data}>
              Download CSV
            </button>
            <button
              type="button"
              className={btnCls}
              onClick={() => window.print()}
              disabled={!data}
            >
              Print
            </button>
          </div>
        }
      />

      {/* Close the day from here (owner Dec 9 ~20:54: "day close
          krny ka button kaha h ?? confusion h abe b") — the same
          cashier Day Close flow/API in a popup: counted cash,
          bank deposit, keep float, session close. One record,
          never a double close. */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-600/30 bg-emerald-500/10 px-4 py-3">
        <p className="text-sm text-ink">
          <strong>Close today&apos;s day here</strong> — count the drawer cash,
          deposit to bank, keep tomorrow&apos;s float. Same Day Close as the
          counter, one record only.
        </p>
        <button
          type="button"
          className="rounded-xl bg-emerald-600 px-6 py-3 text-base font-bold text-white shadow-sm transition hover:bg-emerald-700"
          onClick={() => setShowClose(true)}
        >
          Day Close
        </button>
      </div>

      {/* Date chips + branch */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {OWNER_DAY_CLOSE_PRESETS.map((p) => (
          <button
            key={p.key}
            type="button"
            onClick={() => setPreset(p.key)}
            className={`rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors ${
              preset === p.key
                ? "border-emerald-600 bg-emerald-600 text-white"
                : "border-line bg-panel text-ink hover:border-emerald-400"
            }`}
          >
            {p.label}
          </button>
        ))}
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
          <label className="text-sm text-muted" htmlFor="odc-branch">
            Branch
          </label>
          <select
            id="odc-branch"
            className="rounded-xl border border-line bg-inset px-3 py-1.5 text-sm text-ink"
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

      {error ? <ErrorBox error={error} /> : null}
      {loading && !data ? (
        <div className="py-16 text-center text-muted">Loading the day…</div>
      ) : null}

      {data && c ? (
        <div className={loading ? "opacity-60 transition-opacity" : ""}>
          <div className="mb-4 text-sm text-muted">
            {data.from === data.to
              ? data.from
              : `${data.from} to ${data.to}`}{" "}
            · {branchLabel}
          </div>

          {/* Headline figures */}
          <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard
              label="Total sale"
              paisa={c.total_paisa}
              sub={`${c.bills} bills · discount ${formatPaisa(c.discount_paisa)}`}
              accent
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
              label="Expenses"
              paisa={data.expenses.total_paisa}
              sub={`${data.expenses.count} entries`}
            />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Sale">
              <Line label="Gross sale" paisa={c.gross_paisa} />
              <Line label="Discount given" paisa={-c.discount_paisa} />
              <Line
                label="Total sale"
                paisa={c.total_paisa}
                strong
                sub={`${c.bills} bills`}
              />
              <Line
                label="Returns"
                paisa={c.returns_paisa}
                sub={`${c.returns_count} bills`}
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
            </Card>

            <Card title="How the sale was paid">
              <Line label="Cash" paisa={c.cash_paisa} />
              <Line
                label={`Card — ${cardBank?.name ?? "Card Bank"}`}
                paisa={c.card_paisa}
              />
              <Line
                label={`Bank Transfer — ${bank?.name ?? "Bank"}`}
                paisa={c.bank_transfer_paisa}
              />
              <Line label="Credit (khata)" paisa={c.credit_paisa} />
              {c.jazzcash_paisa !== 0 ? (
                <Line label="JazzCash" paisa={c.jazzcash_paisa} />
              ) : null}
              {c.easypaisa_paisa !== 0 ? (
                <Line label="EasyPaisa" paisa={c.easypaisa_paisa} />
              ) : null}
              {c.cash_on_delivery_paisa !== 0 ? (
                <Line label="Cash on Delivery" paisa={c.cash_on_delivery_paisa} />
              ) : null}
              {c.split_paisa !== 0 ? (
                <div className="pt-1 text-xs text-muted">
                  Split bills {formatPaisa(c.split_paisa)} — each part is
                  already counted in its own line above.
                </div>
              ) : null}
            </Card>

            <Card title="Money in / out (ledgers)">
              <Line
                label="Customer receipts"
                paisa={data.customer_receipts.total}
                sub={`${data.customer_receipts.count} entries`}
              />
              {methodLines(data.customer_receipts.byMethod).map((l) => (
                <div key={`cr-${l.label}`} className="pl-4">
                  <Line label={l.label} paisa={l.paisa} />
                </div>
              ))}
              <Line
                label="Supplier payments"
                paisa={data.supplier_payments.total}
                sub={`${data.supplier_payments.count} entries`}
              />
              {methodLines(data.supplier_payments.byMethod).map((l) => (
                <div key={`sp-${l.label}`} className="pl-4">
                  <Line label={l.label} paisa={l.paisa} />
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
                      label={k === "bank" ? "Paid from bank" : "Paid from cash"}
                      paisa={v}
                    />
                  </div>
                ))}
              <Line
                label="Total money in (receipts)"
                paisa={data.customer_receipts.total}
                strong
              />
              <Line
                label="Total money out (supplier + expenses)"
                paisa={data.supplier_payments.total + data.expenses.total_paisa}
                strong
              />
            </Card>

            <Card title="Cash drawer">
              <Line label="Opening float" paisa={data.drawer.float_paisa} />
              <Line label="Cash sale" paisa={data.drawer.cash_sale_paisa} />
              <Line
                label="Cash received (khata)"
                paisa={data.drawer.money_received_paisa}
              />
              <Line
                label="Cash expenses"
                paisa={-data.drawer.cash_expenses_paisa}
              />
              <Line
                label="Cash supplier payments"
                paisa={-data.drawer.cash_supplier_payments_paisa}
              />
              {data.drawer.safe_drops_paisa !== 0 ? (
                <Line label="Safe drops" paisa={-data.drawer.safe_drops_paisa} />
              ) : null}
              {data.drawer.bank_deposits_paisa !== 0 ? (
                <Line
                  label="Deposited to bank"
                  paisa={-data.drawer.bank_deposits_paisa}
                />
              ) : null}
              <Line
                label="Cash you should have"
                paisa={data.drawer.cash_you_should_have_paisa}
                strong
              />
              {data.drawer.cash_shortage_paisa > 0 ? (
                <Line
                  label="Cash Shortage"
                  paisa={-data.drawer.cash_shortage_paisa}
                  strong
                />
              ) : data.drawer.variance_paisa !== null &&
                data.drawer.variance_paisa < 0 ? (
                <Line
                  label="Cash Shortage"
                  paisa={data.drawer.variance_paisa}
                  strong
                />
              ) : null}
              {data.cash_extra_paisa > 0 ? (
                <Line label="Cash Extra" paisa={data.cash_extra_paisa} strong />
              ) : data.drawer.variance_paisa !== null &&
                data.drawer.variance_paisa > 0 ? (
                <Line label="Cash Extra" paisa={data.drawer.variance_paisa} strong />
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
            </Card>

            <Card title="Bank balances (now)">
              {data.banks.length === 0 ? (
                <div className="text-sm text-muted">No bank accounts yet.</div>
              ) : (
                data.banks.map((b) => (
                  <Line
                    key={b.id}
                    label={`${b.name} (${b.is_card_bank ? "Card" : "Bank"})`}
                    paisa={b.balance_paisa}
                  />
                ))
              )}
              <div className="pt-1 text-xs text-muted">
                Card money and bank money are always separate.
              </div>
            </Card>

            <Card title="Position now">
              <Line
                label="Khata receivable — customers owe"
                paisa={data.khata_receivable_paisa}
              />
              <Line
                label="Supplier payable — we owe"
                paisa={data.supplier_payable_paisa}
              />
            </Card>
          </div>

          {/* Branch-wise */}
          <div className="mt-4">
            <Card title="Branch-wise sale">
              <div className={tableWrapCls}>
                <table className="w-full">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Branch</th>
                      <th className={thNumCls}>Bills</th>
                      <th className={thNumCls}>Total sale</th>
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
            </Card>
          </div>

          {/* Counter-wise */}
          <div className="mt-4">
            <Card title="Counter-wise sale">
              <div className={tableWrapCls}>
                <table className="w-full">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Counter</th>
                      <th className={thNumCls}>Bills</th>
                      <th className={thNumCls}>Total sale</th>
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
            </Card>
          </div>
        </div>
      ) : null}
      {showClose && (
        <DayClosePopup
          mode="close"
          counterNo={1}
          branchId={branch}
          onClose={() => {
            setShowClose(false);
            void load();
          }}
        />
      )}
    </div>
  );
}
