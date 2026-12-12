"use client";

// Retail Expenses (Xona full-parity, Nov 2026) — /retail/expenses:
// the shop's MANUAL expenses over the shared expenses table.
// Layout follows Xona's live /expenses page (9 Nov 2026): light
// header with a hard-link back arrow, 3 KPI cards, the full-width
// "+ Add New Expense" row, the Expense Overview filter chips, the
// Expenses List, and the footer total + PDF export. Colours stay
// AsanTech dark/green; Xona's purple/blue accents are not copied.
//
// One definition everywhere: the list, the KPI total and the
// footer total all come from GET /api/retail/expenses for the
// CURRENT filter (manual expenses only — AUTO categories
// excluded), so the This Month total equals the dashboard TOTAL
// EXPENSE KPI for the same month. The row layout is ours —
// Xona's row layout was not verifiable with its empty data, so
// rows show date + name + amount, newest first.
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { apiGet } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import { filterExpenses } from "@/lib/retail-list-search";
import { formatPaisa } from "@/lib/money";
import {
  EXPENSE_FILTERS,
  EXPENSE_FILTER_FOOTER_LABELS,
  EXPENSE_FILTER_LABELS,
  type ExpenseFilter,
} from "@/lib/retail-expenses";
import type { RetailExpenseRow } from "@/lib/retail-expenses-store";
import {
  Card,
  EmptyNote,
  ErrorBox,
  PageHeader,
  StatCard,
  btnCls,
  btnGhostCls,
  inputCls,
} from "../../components/ui";
import AddExpenseModal from "./AddExpenseModal";
import {
  FilterDateRange,
  FilterSelect,
  PremiumFilterBar,
  karachiMonthRange,
} from "../components/PremiumFilterBar";

interface ExpensesResponse {
  filter: ExpenseFilter;
  from: string;
  to: string;
  expenses: RetailExpenseRow[];
  expense_heads?: { id: string; code: string; name: string }[];
  banks?: { id: string; name: string; is_card_bank: boolean }[];
  branches?: { id: string; name: string }[];
  can_create_head?: boolean;
  total_paisa: number;
  count: number;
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
  const [addOpen, setAddOpen] = useState(autoOpenAdd);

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
  // Expense heads (owner Dec 9, 2026): created in Account Heads,
  // selected when recording — the filter and the head-wise totals
  // below read the same head name off every row, dynamic.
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
  // Rows after the effective date/head filter (the search box
  // narrows further, below). Without a custom range the server's
  // preset already filtered the dates.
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
  const visible = useMemo(
    () => filterExpenses(effectiveRows, query),
    [effectiveRows, query],
  );
  const narrowed = customRange !== null || category !== "all";
  const totalPaisa = narrowed
    ? effectiveRows.reduce((s, e) => s + e.amount_paisa, 0)
    : (data?.total_paisa ?? 0);
  const count = narrowed ? effectiveRows.length : (data?.count ?? expenses.length);
  // Head-wise totals for the current filter — click a head to
  // filter the list to it.
  const headTotals = useMemo(() => {
    const by = new Map<string, { total: number; count: number }>();
    for (const e of expenses) {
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
  const exportHref = data
    ? `/api/retail/exports/expenses?format=pdf&manual=1&from=${customRange ? customRange.from : data.from}&to=${customRange ? customRange.to : data.to}`
    : undefined;

  return (
    <div className="retail-neat retail-fit mx-auto w-full max-w-[1210px] space-y-4">
      <PageHeader
        title="Expense Management"
        subtitle="Manage and track your business expenses"
        back="sidebar"
        tone="light"
        actions={
          <button
            type="button"
            className={`${btnGhostCls} inline-flex min-h-12 items-center gap-1.5`}
            onClick={() => void load(customRange ? "all" : filter)}
            disabled={loading}
          >
            ↻ {loading ? "Refreshing…" : "Refresh"}
          </button>
        }
      />

      <div className="retail-scroll space-y-4">
      <ErrorBox error={error} onDismiss={() => setError(null)} />

      {/* KPI cards ~390×130px: total for the CURRENT filter,
          record count, and the filter itself. */}
      <div className="grid gap-[15px] sm:grid-cols-3">
        <StatCard
          label="Total Expenses"
          value={formatPaisa(totalPaisa)}
          sub={`Manual expenses · ${EXPENSE_FILTER_LABELS[filter]}`}
          tone="text-blue-300 bg-blue-500/15"
          icon={<span className="text-base font-extrabold">$</span>}
        />
        <StatCard
          label="Expense Records"
          value={String(count)}
          sub="Manual expense records in this filter"
          tone="text-violet-300 bg-violet-500/15"
          icon={<span className="text-base font-extrabold">#</span>}
        />
        <StatCard
          label="Current Filter"
          value={customRange ? `${customRange.from} to ${customRange.to}` : EXPENSE_FILTER_LABELS[filter]}
          sub="Date filter in effect"
          tone="text-emerald-300 bg-emerald-500/15"
          icon={<span className="text-base font-extrabold">✓</span>}
        />
      </div>

      {/* Add row: full-width white row ~80px to the add form. */}
      <button
        type="button"
        onClick={() => setAddOpen(true)}
        className="flex min-h-[80px] w-full items-center gap-4 rounded-2xl border border-line bg-panel px-6 text-left shadow-lg transition hover:border-line2"
      >
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-violet-500/15 text-xl font-extrabold text-violet-300 ring-1 ring-inset ring-white/10">
          +
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-bold text-ink">
            Add New Expense
          </span>
          <span className="block text-[13px] text-muted">
            Create a new expense record
          </span>
        </span>
        <span aria-hidden="true" className="shrink-0 text-lg text-faint">
          →
        </span>
      </button>

      {/* Expense Overview: the 8 date-filter chips, plus a custom
          From/To range and a category filter on the same premium
          bar. Clicking a chip changes the KPI card, the list and
          the footer; picking a custom range clears the chip. */}
      <PremiumFilterBar
        title="Filter expenses"
        hasActiveFilters={customRange !== null || category !== "all" || query.trim() !== ""}
        onClear={() => {
          setCustomRange(null);
          setCategory("all");
          setQuery("");
          setFilter("all");
        }}
        resultText={`${count} ${count === 1 ? "expense" : "expenses"}`}
        activeChips={[
          ...(customRange ? [{ key: "range", label: `Range: ${customRange.from} to ${customRange.to}`, onRemove: () => setCustomRange(null) }] : []),
          ...(category !== "all" ? [{ key: "category", label: `Expense Head: ${category}`, onRemove: () => setCategory("all") }] : []),
        ]}
      >
        <div
          className="flex flex-nowrap gap-2 overflow-x-auto pb-1"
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
        <FilterDateRange
          range={customRange ?? karachiMonthRange()}
          onChange={(r) => setCustomRange(r)}
        />
        {categories.length > 0 && (
          <FilterSelect
            label="Expense Head"
            value={category}
            onChange={setCategory}
            options={[{ value: "all", label: "All expense heads" }, ...categories.map((c) => ({ value: c, label: c }))]}
          />
        )}
        <label className="text-sm text-muted">
          Search
          <input
            type="text"
            className={inputCls}
            value={query}
            placeholder="Search by detail or expense head"
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search expenses"
          />
        </label>
      </PremiumFilterBar>

      {/* Head-wise totals: what each expense head cost in this
          filter. Click a head to filter the list to it. */}
      {headTotals.length > 0 && (
        <Card title="Expense Heads — totals for this filter">
          <div className="flex flex-wrap gap-2">
            {headTotals.map((h) => (
              <button
                key={h.name}
                type="button"
                onClick={() =>
                  setCategory(category === h.name ? "all" : h.name)
                }
                aria-pressed={category === h.name}
                className={`rounded-xl px-4 py-2.5 text-left transition active:scale-[0.98] ${
                  category === h.name
                    ? "bg-grad-primary text-white shadow"
                    : "border border-line bg-inset hover:text-ink"
                }`}
              >
                <span className="block text-sm font-bold">{h.name}</span>
                <span className="block text-xs opacity-80">
                  {formatPaisa(h.total)} · {h.count}{" "}
                  {h.count === 1 ? "expense" : "expenses"}
                </span>
              </button>
            ))}
          </div>
          <p className="mt-3 text-xs text-muted">
            Need a new head — Transport, Diesel, Rent? Create it in{" "}
            <Link href="/retail/accounts/heads" className="font-bold underline">
              Account Heads
            </Link>{" "}
            and it will appear here and in the Add Expense dropdown.
          </p>
        </Card>
      )}

      {/* Expenses List: head + detail + date + amount, newest first. */}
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
            {count} {count === 1 ? "expense" : "expenses"} found
            {query.trim() !== "" && ` · ${visible.length} shown`}
          </span>
        </div>
        {effectiveRows.length === 0 ? (
          <EmptyNote>
            <span className="block text-[15px] font-semibold text-ink">
              No Expenses Found
            </span>
            <span className="block">
              No manual expenses in this filter yet.
            </span>
            <button
              type="button"
              onClick={() => setAddOpen(true)}
              className={`${btnCls} mt-2 inline-flex items-center gap-1.5`}
            >
              Add New Expense
            </button>
          </EmptyNote>
        ) : visible.length === 0 ? (
          <EmptyNote>No expenses match this search.</EmptyNote>
        ) : (
          <ul className="divide-y divide-line">
            {visible.map((e) => (
              <li
                key={e.id}
                className="flex items-center justify-between gap-4 py-3"
              >
                <span className="min-w-0">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center rounded-full bg-emerald-500/12 px-2.5 py-0.5 text-xs font-bold text-emerald-600">
                      {e.account_name}
                    </span>
                    <span className="truncate text-[15px] font-semibold text-ink">
                      {e.note?.trim() ? e.note : e.account_name}
                    </span>
                    <span
                      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-bold ${
                        e.paid_from === "card"
                          ? "bg-blue-500/12 text-blue-600"
                          : e.paid_from === "bank"
                            ? "bg-violet-500/12 text-violet-600"
                            : e.paid_from === "owner_pocket"
                              ? "bg-rose-500/12 text-rose-600"
                              : e.paid_from === "h_office"
                                ? "bg-teal-500/12 text-teal-600"
                                : "bg-amber-500/12 text-amber-600"
                      }`}
                    >
                      {e.paid_from === "card"
                        ? `Card${e.bank_name ? ` · ${e.bank_name}` : ""}`
                        : e.paid_from === "bank"
                          ? `Bank Transfer${e.bank_name ? ` · ${e.bank_name}` : ""}`
                          : e.paid_from === "owner_pocket"
                            ? "ACC Account"
                            : e.paid_from === "h_office"
                              ? `H-Office — ${e.h_office_account_name ?? ""}`
                              : "Cash"}
                    </span>
                  </span>
                  <span className="block text-xs text-faint">
                    {e.expense_date}
                    {e.status === "voided" ? " · Voided" : ""}
                  </span>
                </span>
                <span className="shrink-0 text-[15px] font-bold tabular-nums text-ink">
                  {formatPaisa(e.amount_paisa)}
                </span>
              </li>
            ))}
          </ul>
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
            {formatPaisa(totalPaisa)}
          </span>
        </p>
        {exportHref && (
          <a
            href={exportHref}
            className={`${btnGhostCls} inline-flex items-center gap-1.5`}
          >
            PDF Generate {customRange ? "Custom range" : EXPENSE_FILTER_LABELS[filter]} Shop Accounting Transaction / Expense Report (A-06) →
          </a>
        )}
      </div>
      </div>
      {addOpen && (
        <AddExpenseModal
          heads={data?.expense_heads ?? []}
          banks={data?.banks ?? []}
          branches={data?.branches ?? []}
          canCreateHead={data?.can_create_head ?? true}
          onClose={() => setAddOpen(false)}
          onSaved={() => void load(customRange ? "all" : filter)}
        />
      )}
    </div>
  );
}
