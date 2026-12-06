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
  formatPKR,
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

interface ExpensesResponse {
  filter: ExpenseFilter;
  from: string;
  to: string;
  expenses: RetailExpenseRow[];
  total_paisa: number;
  count: number;
}

export default function ExpensesApp() {
  const [filter, setFilter] = useState<ExpenseFilter>("all");
  const [data, setData] = useState<ExpensesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");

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
    void load(filter);
  }, [filter, load]);

  // Header refresh button: re-fetch expenses for the current filter.
  useRetailRefresh(() => load(filter));

  const expenses = data?.expenses ?? [];
  const visible = useMemo(
    () => filterExpenses(expenses, query),
    [expenses, query],
  );
  const totalPaisa = data?.total_paisa ?? 0;
  const count = data?.count ?? expenses.length;
  const exportHref = data
    ? `/api/retail/exports/expenses?format=pdf&manual=1&from=${data.from}&to=${data.to}`
    : undefined;

  return (
    <div className="retail-neat retail-fit mx-auto w-full max-w-[1210px] space-y-4">
      <PageHeader
        title="Expense Management"
        subtitle="Manage and track your business expenses"
        back={{ href: "/retail/dashboard", label: "Dashboard" }}
        tone="light"
        actions={
          <button
            type="button"
            className={`${btnGhostCls} inline-flex min-h-12 items-center gap-1.5`}
            onClick={() => void load(filter)}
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
          value={formatPKR(totalPaisa)}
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
          value={EXPENSE_FILTER_LABELS[filter]}
          sub="Date filter in effect"
          tone="text-emerald-300 bg-emerald-500/15"
          icon={<span className="text-base font-extrabold">✓</span>}
        />
      </div>

      {/* Add row: full-width white row ~80px to the add form. */}
      <Link
        href="/retail/expenses/add"
        className="flex min-h-[80px] items-center gap-4 rounded-2xl border border-line bg-panel px-6 shadow-lg transition hover:border-line2"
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
      </Link>

      {/* Expense Overview: the 8 date-filter chips. Clicking a
          chip changes the KPI card, the list and the footer. */}
      <Card title="Expense Overview">
        <div
          className="flex flex-wrap gap-2"
          role="group"
          aria-label="Date filter"
        >
          {EXPENSE_FILTERS.map((f) => {
            const active = f === filter;
            return (
              <button
                key={f}
                type="button"
                onClick={() => setFilter(f)}
                aria-pressed={active}
                className={`min-h-[38px] rounded-full px-4 text-sm font-semibold transition active:scale-[0.97] ${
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
      </Card>

      {/* Expenses List: date + name + amount, newest first. */}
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
          <label className="text-sm text-muted">
            Search
            <input
              type="text"
              className={inputCls}
              value={query}
              placeholder="Search by expense name or category"
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search expenses"
            />
          </label>
          <span className="text-xs text-muted">
            {count} {count === 1 ? "expense" : "expenses"} found
            {query.trim() !== "" && ` · ${visible.length} shown`}
          </span>
        </div>
        {expenses.length === 0 ? (
          <EmptyNote>
            <span className="block text-[15px] font-semibold text-ink">
              No Expenses Found
            </span>
            <span className="block">
              No manual expenses in this filter yet.
            </span>
            <Link
              href="/retail/expenses/add"
              className={`${btnCls} mt-2 inline-flex items-center gap-1.5`}
            >
              Add New Expense
            </Link>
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
                  <span className="block truncate text-[15px] font-semibold text-ink">
                    {e.note?.trim() ? e.note : e.category_name}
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
            {EXPENSE_FILTER_FOOTER_LABELS[filter]}
          </span>{" "}
          <span className="ml-2 text-[15px] font-bold text-ink">
            {formatPKR(totalPaisa)}
          </span>
        </p>
        {exportHref && (
          <a
            href={exportHref}
            className={`${btnGhostCls} inline-flex items-center gap-1.5`}
          >
            PDF Generate {EXPENSE_FILTER_LABELS[filter]} Shop Accounting Transaction / Expense Report (A-06) →
          </a>
        )}
      </div>
      </div>
    </div>
  );
}
