"use client";

// Retail Expenses (Xona full-parity, Nov 2026) — /retail/expenses:
// the shop's MANUAL expenses over the shared expenses table.
// Premium redesign (owner Dec 13, 2026: "ye design mjy bilkul
// b ni psnd" — compact stat cards fully visible, Add Expense in
// header, one tidy filter row, Expense Categories cards, no
// "Manual expenses" wording, no Account Heads hint):
//   - header with a prominent Reports button (one tap to the A-06
//     expense report with the SAME figures — see expenseReportHref)
//     + Refresh;
//   - 4 stat cards: Total (current filter), This Month (same
//     definition as the dashboard TOTAL EXPENSE KPI), Records,
//     and Paid From (Cash / Bank Transfer / Card / Head Office);
//   - filters in one tidy bar: date chips, then From/To + Expense
//     Head + Paid From + Search in one row;
//   - Expense Heads as proper cards (click = filter the list);
//   - the list as a real table — Date / Head (exact name) / Paid
//     From / Paid To / Amount (Cash amounts red) / Recorded By /
//     Edit + Delete (void, with reversal) — with a totals row at
//     the bottom.
//
// One definition everywhere: the list, the KPI total and the
// footer total all come from GET /api/retail/expenses for the
// CURRENT filter (manual expenses only — AUTO categories
// excluded), so the This Month total equals the dashboard TOTAL
// EXPENSE KPI for the same month. Voided rows stay listed for
// the audit trail but never count in any total.
import { useCallback, useEffect, useMemo, useState } from "react";
import { usePagedRows } from "../components/PagedList";
import { SafeDownloadButton } from "../components/SafeDownload";
import Link from "next/link";
import { apiDelete, apiGet, apiPost } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import { filterExpenses } from "@/lib/retail-list-search";
import { formatPaisa } from "@/lib/money";
import {
  EXPENSE_FILTERS,
  EXPENSE_FILTER_FOOTER_LABELS,
  EXPENSE_FILTER_LABELS,
  PAID_FROM_LABELS,
  expenseReportHref,
  summarizePaidFrom,
  type ExpenseFilter,
} from "@/lib/retail-expenses";
import type { RetailExpenseRow } from "@/lib/retail-expenses-store";
import {
  Card,
  EmptyNote,
  ErrorBox,
  PageHeader,
  btnCls,
  btnGhostCls,
  inputCls,
} from "../../components/ui";
import AddExpenseModal from "./AddExpenseModal";
import EditExpenseModal from "./EditExpenseModal";
import {
  FilterSelect,
  PremiumFilterBar,
  filterFieldCls,
  karachiMonthRange,
} from "../components/PremiumFilterBar";

interface ExpensesResponse {
  filter: ExpenseFilter;
  from: string;
  to: string;
  expenses: RetailExpenseRow[];
  expense_heads?: { id: string; code: string; name: string }[];
  banks?: { id: string; name: string; is_card_bank: boolean; balance_paisa?: number }[];
  branches?: { id: string; name: string }[];
  can_create_head?: boolean;
  is_owner?: boolean;
  total_paisa: number;
  this_month_total_paisa?: number;
  count: number;
}

type PaidFromFilter = "all" | "cash" | "card" | "bank" | "h_office";

const PAID_FROM_OPTIONS: { value: PaidFromFilter; label: string }[] = [
  { value: "all", label: "All methods" },
  { value: "cash", label: "Cash" },
  { value: "bank", label: "Bank Transfer" },
  { value: "card", label: "Card" },
  { value: "h_office", label: "Head Office" },
];

function paidFromBadge(e: RetailExpenseRow): { label: string; cls: string } {
  if (e.paid_from === "card")
    return {
      label: `Card${e.bank_name ? ` · ${e.bank_name}` : ""}`,
      cls: "bg-blue-500/12 text-blue-600",
    };
  if (e.paid_from === "bank")
    return {
      label: `Bank Transfer${e.bank_name ? ` · ${e.bank_name}` : ""}`,
      cls: "bg-violet-500/12 text-violet-600",
    };
  if (e.paid_from === "owner_pocket")
    return { label: "ACC Account", cls: "bg-rose-500/12 text-rose-600" };
  if (e.paid_from === "h_office")
    return {
      label: `Head Office — ${e.h_office_account_name ?? ""}`,
      cls: "bg-teal-500/12 text-teal-600",
    };
  return { label: "Cash", cls: "bg-amber-500/12 text-amber-600" };
}

export default function ExpensesApp({ autoOpenAdd = false }: { autoOpenAdd?: boolean } = {}) {
  const [filter, setFilter] = useState<ExpenseFilter>("all");
  const [data, setData] = useState<ExpensesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  // Premium filters (owner Dec 7): a custom From/To range and a
  // category dropdown. The API only takes presets, so a custom
  // range loads everything (filter=all) and narrows on screen by
  // expense_date + category — the footer total and the PDF export
  // both follow the effective range, so the file still matches
  // the screen.
  const [customRange, setCustomRange] = useState<{ from: string; to: string } | null>(null);
  const [category, setCategory] = useState("all");
  const [method, setMethod] = useState<PaidFromFilter>("all");
  const [addOpen, setAddOpen] = useState(autoOpenAdd);
  // Owner-only add-category (Dec 13): Expense tab page only,
  // never till popups. Server enforces owner-only too.
  const [catOpen, setCatOpen] = useState(false);
  const [catName, setCatName] = useState("");
  const [catSaving, setCatSaving] = useState(false);
  const [catError, setCatError] = useState<string | null>(null);
  const [editing, setEditing] = useState<RetailExpenseRow | null>(null);
  const [deleteArmed, setDeleteArmed] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const load = useCallback(async (f: ExpenseFilter) => {
    setLoading(true);
    try {
      const res = await apiGet<ExpensesResponse>(
        `/api/retail/expenses?filter=${f}`,
      );
      setData(res);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(customRange ? "all" : filter);
  }, [filter, customRange, load]);

  // Header refresh button: re-fetch expenses for the current filter.
  useRetailRefresh(() => load(customRange ? "all" : filter));

  const expenses = data?.expenses ?? [];
  // Expense categories (owner Dec 13, 2026): fixed ready list,
  // head banane ki field kahin nahi — the filter and category
  // totals read the same name off every row.
  const categories = useMemo(
    () =>
      Array.from(
        new Set([
          ...(data?.expense_heads ?? []).map((h) => h.name),
          ...expenses.map((e) => e.account_name),
        ].filter(Boolean)),
      ).sort(),
    [data, expenses],
  );
  // Rows after the effective date/head filter (the search box and
  // the method filter narrow further, below). Without a custom
  // range the server's preset already filtered the dates.
  const effectiveRows = useMemo(
    () =>
      expenses.filter(
        (e) =>
          (!customRange ||
            (e.expense_date >= customRange.from &&
              e.expense_date <= customRange.to)) &&
          (category === "all" || e.account_name === category),
      ),
    [expenses, customRange, category],
  );
  // Totals for the CURRENT filter (date + head) — active rows
  // only, one definition for the KPI card, the Paid From card,
  // the head cards and the footer.
  const totals = useMemo(() => summarizePaidFrom(effectiveRows), [effectiveRows]);
  const methodRows = useMemo(
    () =>
      method === "all"
        ? effectiveRows
        : effectiveRows.filter((e) => e.paid_from === method),
    [effectiveRows, method],
  );
  const visible = useMemo(
    () => filterExpenses(methodRows, query),
    [methodRows, query],
  );
  // Totals for exactly the rows on screen (method + search
  // applied) — the totals row at the bottom of the list.
  const shownTotals = useMemo(() => summarizePaidFrom(visible), [visible]);
  // Head-wise totals for the current filter — click a head to
  // filter the list to it. Active rows only, so the cards tie to
  // the Total card above.
  const headTotals = useMemo(() => {
    const by = new Map<string, { total: number; count: number }>();
    for (const e of expenses) {
      if (e.status !== "active") continue;
      if (
        customRange &&
        (e.expense_date < customRange.from || e.expense_date > customRange.to)
      ) {
        continue;
      }
      const cur = by.get(e.account_name) ?? { total: 0, count: 0 };
      cur.total += e.amount_paisa;
      cur.count += 1;
      by.set(e.account_name, cur);
    }
    return Array.from(by.entries())
      .map(([name, v]) => ({ name, ...v }))
      .sort((a, b) => b.total - a.total);
  }, [expenses, customRange]);
  const exportUrl = data
    ? `/api/retail/exports/expenses?format=pdf&manual=1&from=${customRange ? customRange.from : data.from}&to=${customRange ? customRange.to : data.to}`
    : undefined;
  // The Reports shortcut lands on the A-06 expense report with
  // this page's range and manual=1 — the SAME figures as here.
  const reportRange = customRange ?? (data ? { from: data.from, to: data.to } : karachiMonthRange());
  const reportHref = expenseReportHref(reportRange.from, reportRange.to);

  const saveCategory = async () => {
    const name = catName.trim();
    if (!name) {
      setCatError("Write the category name first.");
      return;
    }
    setCatSaving(true);
    setCatError(null);
    try {
      await apiPost("/api/retail/expenses/categories", { name });
      setCatOpen(false);
      setCatName("");
      await load(customRange ? "all" : filter);
    } catch (err) {
      setCatError((err as Error).message);
    } finally {
      setCatSaving(false);
    }
  };

  const voidExpense = async (e: RetailExpenseRow) => {
    if (deleteArmed !== e.id) {
      setDeleteArmed(e.id);
      return;
    }
    setDeleteArmed(null);
    setDeletingId(e.id);
    setError(null);
    try {
      await apiDelete(`/api/retail/expenses/${e.id}`);
      await load(customRange ? "all" : filter);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setDeletingId(null);
    }
  };

  const rowsPaging = usePagedRows(visible);
  // Full width (owner Dec 23, 2026 photo: side space bach raha tha,
  // page poori width use nahi kar raha tha) — the old
  // max-w-[1210px] cap was only on this page; every other retail
  // page runs full width, so this one does too.
  return (
    <div className="retail-neat retail-fit w-full space-y-4">
      <PageHeader
        title="Expenses"
        subtitle="Shop expenses — category, paid from and total in one place"
        back="sidebar"
        tone="light"
        actions={
          <>
            <button
              type="button"
              className={`${btnCls} inline-flex min-h-12 items-center gap-1.5`}
              onClick={() => setAddOpen(true)}
            >
              + Add Expense
            </button>
            {data?.is_owner && (
              <button
                type="button"
                className={`${btnGhostCls} inline-flex min-h-12 items-center gap-1.5`}
                onClick={() => { setCatError(null); setCatOpen(true); }}
              >
                + Add Expense Category
              </button>
            )}
            <Link href={reportHref} className={`${btnGhostCls} inline-flex min-h-12 items-center gap-1.5`}>
              Reports →
            </Link>
            <button
              type="button"
              className={`${btnGhostCls} inline-flex min-h-12 items-center gap-1.5`}
              onClick={() => void load(customRange ? "all" : filter)}
              disabled={loading}
            >
              ↻ {loading ? "Refreshing…" : "Refresh"}
            </button>
          </>
        }
      />

      <div className="retail-scroll space-y-4 px-0.5 pt-1">
      <ErrorBox error={error} onDismiss={() => setError(null)} />

      {/* KPI cards: total for the CURRENT filter, this month (the
          dashboard's figure, whatever the filter is), record count,
          and the Paid From split. */}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {[
          {
            label: "Total Expenses",
            value: formatPaisa(totals.total),
            sub: customRange ? "Custom range" : EXPENSE_FILTER_LABELS[filter],
            accent: "border-t-blue-500",
          },
          {
            label: "This Month",
            value: formatPaisa(data?.this_month_total_paisa ?? 0),
            sub: "Same as dashboard",
            accent: "border-t-emerald-500",
          },
          {
            label: "Records",
            value: String(totals.count),
            sub: "Expenses in this filter",
            accent: "border-t-violet-500",
          },
        ].map((c) => (
          <div
            key={c.label}
            className={`rounded-2xl border border-line border-t-4 ${c.accent} bg-panel px-4 py-3.5 shadow-lg`}
          >
            <p className="text-xs font-bold uppercase tracking-wider text-muted">
              {c.label}
            </p>
            <p className="mt-1 text-2xl font-extrabold tabular-nums text-ink">
              {c.value}
            </p>
            <p className="mt-0.5 text-xs text-muted">{c.sub}</p>
          </div>
        ))}
        <div className="rounded-2xl border border-line border-t-4 border-t-amber-500 bg-panel px-4 py-3.5 shadow-lg">
          <p className="text-xs font-bold uppercase tracking-wider text-muted">
            Paid From
          </p>
          <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2">
            {(["cash", "bank", "card", "h_office"] as const).map((m) => (
              <div key={m} className="flex min-w-0 items-baseline justify-between gap-2">
                <p className="truncate text-[11px] font-bold uppercase tracking-wide text-muted">
                  {PAID_FROM_LABELS[m]}
                  {m === "cash" ? " (Cash-)" : ""}
                </p>
                <p
                  className={`whitespace-nowrap text-[15px] font-extrabold tabular-nums ${m === "cash" ? "text-red-500" : "text-ink"}`}
                >
                  {formatPaisa(totals[m])}
                </p>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Expense Overview: the 8 date-filter chips on one row,
          then From/To + Expense Head + Paid From + Search in one
          tidy row. Picking a chip changes the KPI cards, the head
          cards, the list and the footer; picking a custom range
          clears the chip. */}
      <PremiumFilterBar
        title="Filter expenses"
        hasActiveFilters={customRange !== null || category !== "all" || method !== "all" || query.trim() !== ""}
        onClear={() => {
          setCustomRange(null);
          setCategory("all");
          setMethod("all");
          setQuery("");
          setFilter("all");
        }}
        resultText={`${totals.count} ${totals.count === 1 ? "expense" : "expenses"}`}
        activeChips={[
          ...(customRange ? [{ key: "range", label: `Range: ${customRange.from} to ${customRange.to}`, onRemove: () => setCustomRange(null) }] : []),
          ...(category !== "all" ? [{ key: "category", label: `Category: ${category}`, onRemove: () => setCategory("all") }] : []),
          ...(method !== "all" ? [{ key: "method", label: `Paid From: ${PAID_FROM_LABELS[method] ?? method}`, onRemove: () => setMethod("all") }] : []),
        ]}
      >
        <div
          className="col-span-full flex w-full flex-nowrap gap-2 overflow-x-auto pb-1"
          role="group"
          aria-label="Date filter"
        >
          {EXPENSE_FILTERS.map((f) => {
            const active = f === filter && customRange === null;
            return (
              <button
                key={f}
                type="button"
                onClick={() => {
                  setCustomRange(null);
                  setFilter(f);
                }}
                aria-pressed={active}
                className={`min-h-[38px] shrink-0 whitespace-nowrap rounded-full px-4 text-sm font-semibold transition active:scale-[0.97] ${
                  active
                    ? "bg-grad-primary text-white shadow ring-1 ring-inset ring-white/15"
                    : "border border-line bg-inset text-muted hover:text-ink"
                }`}
              >
                {EXPENSE_FILTER_LABELS[f]}
              </button>
            );
          })}
        </div>
        {/* Fields sit DIRECTLY in the PremiumFilterBar grid (owner
            Dec 23, 2026 photo: this row used to be wrapped in its
            own nested grid, so the whole row was squeezed into ONE
            grid column — All/Today/Yesterday chips, From/To, the
            Expense Category select and Search all collided and the
            category label overlapped its select). Flat children =
            one field per column, labels above fields, no overlap
            at any width. */}
        <label className="block min-w-0 text-[11px] font-semibold uppercase leading-tight tracking-wide text-faint">
          From
          <input
            type="date"
            className={filterFieldCls}
            value={(customRange ?? karachiMonthRange()).from}
            onChange={(e) =>
              setCustomRange({
                from: e.target.value,
                to: (customRange ?? karachiMonthRange()).to,
              })
            }
            aria-label="From date"
          />
        </label>
        <label className="block min-w-0 text-[11px] font-semibold uppercase leading-tight tracking-wide text-faint">
          To
          <input
            type="date"
            className={filterFieldCls}
            value={(customRange ?? karachiMonthRange()).to}
            onChange={(e) =>
              setCustomRange({
                from: (customRange ?? karachiMonthRange()).from,
                to: e.target.value,
              })
            }
            aria-label="To date"
          />
        </label>
        {categories.length > 0 && (
          <FilterSelect
            label="Expense Category"
            value={category}
            onChange={setCategory}
            options={[{ value: "all", label: "All categories" }, ...categories.map((c) => ({ value: c, label: c }))]}
          />
        )}
        <FilterSelect
          label="Paid From"
          value={method}
          onChange={(v) => setMethod(v as PaidFromFilter)}
          options={PAID_FROM_OPTIONS}
        />
        <label className="block min-w-0 text-[11px] font-semibold uppercase leading-tight tracking-wide text-faint">
          Search
          <input
            type="text"
            className={filterFieldCls}
            value={query}
            placeholder="Search by detail or category"
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search expenses"
          />
        </label>
      </PremiumFilterBar>

      {/* Head-wise totals: what each expense head cost in this
          filter, as proper cards. Click a head to filter the list
          to it; click again to clear. */}
      {headTotals.length > 0 && (
        <Card title="Expense Categories — totals for this filter">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {headTotals.map((h) => {
              const active = category === h.name;
              return (
                <button
                  key={h.name}
                  type="button"
                  onClick={() =>
                    setCategory(category === h.name ? "all" : h.name)
                  }
                  aria-pressed={active}
                  className={`rounded-2xl border-l-4 px-4 py-3 text-left shadow-sm transition active:scale-[0.98] ${
                    active
                      ? "border-l-emerald-600 bg-grad-primary text-white shadow ring-1 ring-inset ring-white/15"
                      : "border border-line border-l-emerald-500 bg-gradient-to-b from-emerald-500/[0.07] to-transparent hover:border-line2"
                  }`}
                >
                  <span className={`block text-sm font-bold ${active ? "text-white" : "text-ink"}`}>
                    {h.name}
                  </span>
                  <span className={`mt-1 block text-xl font-bold tabular-nums ${active ? "text-white" : "text-ink"}`}>
                    {formatPaisa(h.total)}
                  </span>
                  <span className={`mt-0.5 block text-xs ${active ? "text-white/80" : "text-muted"}`}>
                    {h.count} {h.count === 1 ? "expense" : "expenses"}
                    {active ? " · Click to clear" : " · Click to filter"}
                  </span>
                </button>
              );
            })}
          </div>
        </Card>
      )}

      {/* Expenses List: Date / Head / Paid From / Paid To / Amount
          (Cash amounts red) / Recorded By / Edit + Delete. The
          totals row at the bottom sums exactly the rows shown. */}
      <Card
        title="Expenses List"
        action={
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/12 px-3 py-1 text-xs font-semibold text-emerald-300">
            <span className="h-2 w-2 rounded-full bg-emerald-400" />
            Online
          </span>
        }
      >
        <div className="mb-3 flex flex-wrap items-end gap-3">
          <span className="text-xs text-muted">
            {totals.count} {totals.count === 1 ? "expense" : "expenses"} in this filter
            {query.trim() !== "" || method !== "all" ? ` · ${visible.length} shown` : ""}
          </span>
        </div>
        {effectiveRows.length === 0 ? (
          <EmptyNote>
            <span className="block text-[15px] font-semibold text-ink">
              No Expenses Found
            </span>
            <span className="block">
              No expenses in this filter yet.
            </span>
            <button
              type="button"
              onClick={() => setAddOpen(true)}
              className={`${btnCls} mt-2 inline-flex items-center gap-1.5`}
            >
              + Add Expense
            </button>
          </EmptyNote>
        ) : visible.length === 0 ? (
          <EmptyNote>No expenses match this search.</EmptyNote>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px] text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs font-semibold uppercase tracking-wider text-faint">
                  <th className="py-2 pr-3">Date</th>
                  <th className="py-2 pr-3">Category</th>
                  <th className="py-2 pr-3">Paid From</th>
                  <th className="py-2 pr-3">Paid To</th>
                  <th className="py-2 pr-3 text-right">Amount</th>
                  <th className="py-2 pr-3">Recorded By</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {rowsPaging.paged.map((e) => {
                  const badge = paidFromBadge(e);
                  const voided = e.status === "voided";
                  return (
                    <tr key={e.id} className="border-t border-line align-top">
                      <td className="whitespace-nowrap py-3 pr-3 text-ink2">
                        {e.expense_date}
                      </td>
                      <td className="py-3 pr-3">
                        <span className="inline-flex items-center rounded-full bg-emerald-500/12 px-2.5 py-0.5 text-xs font-bold text-emerald-600">
                          {e.account_name}
                        </span>
                        {voided && (
                          <span className="ml-1.5 inline-flex items-center rounded-full bg-line px-2.5 py-0.5 text-xs font-bold text-muted">
                            Voided
                          </span>
                        )}
                        {e.note?.trim() && (
                          <span className="block max-w-[220px] truncate pt-1 text-xs text-muted" title={e.note}>
                            {e.note}
                          </span>
                        )}
                      </td>
                      <td className="py-3 pr-3">
                        <span
                          className={`inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-bold ${badge.cls}`}
                        >
                          {badge.label}
                        </span>
                      </td>
                      <td className="py-3 pr-3 text-ink2">
                        {e.paid_to?.trim() ? e.paid_to : "—"}
                      </td>
                      <td
                        className={`whitespace-nowrap py-3 pr-3 text-right text-[15px] font-bold tabular-nums ${
                          e.paid_from === "cash" ? "text-red-500" : "text-ink"
                        }`}
                      >
                        {formatPaisa(e.amount_paisa)}
                      </td>
                      <td className="py-3 pr-3 text-ink2">
                        {e.created_by_name ?? "—"}
                      </td>
                      <td className="whitespace-nowrap py-3 text-right">
                        {voided ? (
                          <span className="text-xs text-faint">Voided</span>
                        ) : !data?.is_owner ? (
                          <span className="text-xs text-faint">—</span>
                        ) : (
                          <span className="inline-flex gap-1.5">
                            <button
                              type="button"
                              onClick={() => setEditing(e)}
                              className={`${btnGhostCls} px-2.5 py-1 text-xs`}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => void voidExpense(e)}
                              disabled={deletingId === e.id}
                              className={`rounded-xl border px-2.5 py-1 text-xs font-medium transition active:scale-[0.98] min-h-8 ${
                                deleteArmed === e.id
                                  ? "border-red-500/50 bg-red-500/15 font-bold text-red-400"
                                  : "border-red-500/30 bg-red-500/[0.04] text-red-300 hover:bg-red-500/10"
                              }`}
                            >
                              {deletingId === e.id
                                ? "Deleting…"
                                : deleteArmed === e.id
                                  ? "Confirm delete?"
                                  : "Delete"}
                            </button>
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-line font-bold">
                  <td colSpan={4} className="py-3 pr-3 text-ink">
                    Total — {shownTotals.count} {shownTotals.count === 1 ? "expense" : "expenses"} shown
                  </td>
                  <td className="whitespace-nowrap py-3 pr-3 text-right text-[15px] tabular-nums text-ink">
                    {formatPaisa(shownTotals.total)}
                  </td>
                  <td colSpan={2} />
                </tr>
                <tr className="text-xs text-muted">
                  <td colSpan={7} className="pb-1 pt-0">
                    Cash {formatPaisa(shownTotals.cash)} · Bank Transfer {formatPaisa(shownTotals.bank)} · Card {formatPaisa(shownTotals.card)} · Head Office {formatPaisa(shownTotals.h_office)}
                    {shownTotals.other > 0 ? ` · Other ${formatPaisa(shownTotals.other)}` : ""}
                  </td>
                </tr>
              </tfoot>
            </table>
          {rowsPaging.pager}
          </div>
        )}
      </Card>

      {/* Footer: the CURRENT filter's total + the PDF export for
          exactly that filter (manual-only, so the file's total
          matches this footer). */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-panel px-6 py-4 shadow-lg">
        <p className="text-sm">
          <span className="font-semibold uppercase tracking-wider text-faint">
            {customRange ? "Custom range" : EXPENSE_FILTER_FOOTER_LABELS[filter]}
          </span>{" "}
          <span className="ml-2 text-[15px] font-bold text-ink">
            {formatPaisa(totals.total)}
          </span>
        </p>
        {exportUrl && (
          <SafeDownloadButton
            url={exportUrl}
            className={`${btnGhostCls} inline-flex items-center gap-1.5`}
          >
            PDF Generate {customRange ? "Custom range" : EXPENSE_FILTER_LABELS[filter]} Shop Accounting Transaction / Expense Report (A-06) →
          </SafeDownloadButton>
        )}
      </div>
      </div>
      {catOpen && data?.is_owner && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={() => setCatOpen(false)}>
          <div
            className="w-full max-w-md rounded-2xl border border-line bg-panel p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-lg font-extrabold text-ink">Add Expense Category</h3>
            <p className="mt-1 text-sm text-muted">
              The new category will appear in the expense list at once.
            </p>
            <label className="mt-4 block text-xs font-bold uppercase tracking-wider text-muted">
              Category name
            </label>
            <input
              autoFocus
              value={catName}
              onChange={(e) => setCatName(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") void saveCategory(); if (e.key === "Escape") setCatOpen(false); }}
              placeholder="e.g. Generator Diesel"
              className={`${inputCls} mt-1 w-full`}
            />
            {catError && <p className="mt-2 text-sm font-semibold text-red-500">{catError}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" className={btnGhostCls} onClick={() => setCatOpen(false)}>
                Cancel
              </button>
              <button type="button" className={btnCls} disabled={catSaving} onClick={() => void saveCategory()}>
                {catSaving ? "Saving…" : "Save Category"}
              </button>
            </div>
          </div>
        </div>
      )}
      {addOpen && (
        <AddExpenseModal
          canCreateCategory={data?.can_create_head === true}
          heads={data?.expense_heads ?? []}
          banks={data?.banks ?? []}
          branches={data?.branches ?? []}
          onClose={() => setAddOpen(false)}
          onSaved={() => void load(customRange ? "all" : filter)}
        />
      )}
      {editing && (
        <EditExpenseModal
          expense={editing}
          heads={data?.expense_heads ?? []}
          onClose={() => setEditing(null)}
          onSaved={() => void load(customRange ? "all" : filter)}
        />
      )}
    </div>
  );
}
