"use client";

// Accounting (Phase 9, M13) — the books of the business, posted FROM
// the same figures the reports show (one engine, Guarantee #2):
//   * Post day: one branch + trading day → one balanced journal entry
//     (sales, discounts, tax, delivery, payment buckets, COGS, rider
//     fees). Reposting is refused; corrections reverse, never edit.
//   * P&L: read from the journal for a month — its "Gross sales" line
//     must equal Daily Sales for the same scope, by construction.
//   * Expenses: recorded money-out, journaled the moment it is saved.
//   * Journal: the immutable register (reverse with supervisor password).
//   * Close month: refused while blockers stand (open drawers,
//     unposted days, unsettled riders, open stock counts) — each
//     blocker names its own fix.

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, apiGet, type BranchRow } from "@/lib/client";
import type {
  AccountingPeriodRow,
  DayPostingFigures,
  ExpenseCategoryRow,
  ExpenseRow,
  JournalEntryRow,
  PeriodBlockerRow,
  PlReportRow,
} from "@/lib/client-accounting";
import { formatPaisa } from "@/lib/money";
import {
  Card,
  EmptyNote,
  ErrorBox,
  Field,
  PageHeader,
  btnCls,
  btnDangerCls,
  btnGhostCls,
  inputCls,
  tableWrapCls,
  theadCls,
  thCls,
  thNumCls,
  tdCls,
  tdNumCls,
  trCls,
} from "../components/ui";

type Tab = "pl" | "post" | "expenses" | "journal" | "periods";

const TABS: { key: Tab; label: string }[] = [
  { key: "pl", label: "P&L" },
  { key: "post", label: "Post Day" },
  { key: "expenses", label: "Expenses" },
  { key: "journal", label: "Journal" },
  { key: "periods", label: "Close Month" },
];

function todayPkt(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(new Date());
}
function monthOf(d: string): string {
  return d.slice(0, 7);
}

export default function AccountingApp() {
  const [tab, setTab] = useState<Tab>("pl");
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [branchId, setBranchId] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const b = await apiGet<{ branches: BranchRow[] }>("/api/branches");
        const list = b.branches.filter((x) => x.is_active);
        setBranches(list);
        if (list.length > 0) setBranchId(list[0].id);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load branches");
      }
    })();
  }, []);

  return (
    <main className="mx-auto w-full max-w-6xl p-4">
      <PageHeader
        back={{ href: "/", label: "Home" }}
        title="Accounting"
        actions={
          <select
            className="rounded-xl border border-line bg-inset px-3 py-2 text-sm text-ink shadow-sm outline-none transition duration-200 hover:border-line2 field-focus focus:ring-2"
            value={branchId}
            onChange={(e) => setBranchId(e.target.value)}
          >
            {branches.map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </select>
        }
      />
      <ErrorBox error={error} />
      <div className="mt-4 flex flex-wrap gap-2">
        {TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`rounded-xl px-3.5 py-2 text-sm font-medium transition duration-200 active:scale-[0.98] ${
              tab === t.key
                ? "bg-grad-primary text-white shadow-lg brand-sel-shadow ring-1 ring-inset ring-white/15"
                : "border border-line bg-gradient-to-b from-raised/80 to-panel text-ink2 shadow-sm brand-ghost-hover hover:bg-raised hover:text-ink"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tab === "pl" && <PlPanel branchId={branchId} onError={setError} />}
      {tab === "post" && <PostDayPanel branchId={branchId} onError={setError} />}
      {tab === "expenses" && <ExpensesPanel branchId={branchId} branches={branches} onError={setError} />}
      {tab === "journal" && <JournalPanel branchId={branchId} onError={setError} />}
      {tab === "periods" && <PeriodsPanel branchId={branchId} onError={setError} />}
    </main>
  );
}

// ---------------------------------------------------------------------------

function PlPanel({ branchId, onError }: { branchId: string; onError: (e: string | null) => void }) {
  const [month, setMonth] = useState(monthOf(todayPkt()));
  const [pl, setPl] = useState<PlReportRow | null>(null);
  const [scope, setScope] = useState<"branch" | "all">("branch");

  const load = useCallback(async () => {
    try {
      const q = scope === "branch" && branchId ? `&branchId=${branchId}` : "";
      const data = await apiGet<{ pl: PlReportRow }>(`/api/accounting/pl?month=${month}${q}`);
      setPl(data.pl);
    } catch (e) {
      onError(e instanceof Error ? e.message : "Failed to load P&L");
    }
  }, [month, branchId, scope, onError]);
  useEffect(() => { void load(); }, [load]);

  const Row = ({ label, value, bold, muted }: { label: string; value: number; bold?: boolean; muted?: boolean }) => (
    <div className={`flex justify-between py-1 ${bold ? "border-t pt-2 text-base font-semibold" : "text-sm"} ${muted ? "text-muted" : ""}`}>
      <span>{label}</span>
      <span className="tnum">{formatPaisa(value)}</span>
    </div>
  );

  return (
    <Card title="Profit & Loss — from the journal">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Month">
          <input type="month" className={inputCls} value={month} onChange={(e) => setMonth(e.target.value)} />
        </Field>
        <Field label="Scope">
          <select className={inputCls} value={scope} onChange={(e) => setScope(e.target.value as "branch" | "all")}>
            <option value="branch">This branch</option>
            <option value="all">All branches</option>
          </select>
        </Field>
        <a className={btnGhostCls} href={`/api/accounting/pl/export?month=${month}${scope === "branch" && branchId ? `&branchId=${branchId}` : ""}`}>
          Export CSV
        </a>
      </div>
      {pl && (
        <div className="mt-4 max-w-xl">
          <Row label="Sales revenue" value={pl.sales_revenue_paisa} />
          <Row label="Service charge income" value={pl.service_income_paisa} />
          <Row label="Delivery income" value={pl.delivery_income_paisa} />
          <Row label="Discounts given" value={-pl.discounts_paisa} />
          <Row label="Net sales" value={pl.net_sales_paisa} bold />
          <Row label="Tax collected (owed to FBR — not income)" value={pl.tax_collected_paisa} muted />
          <Row label="Gross sales (= Daily Sales gross)" value={pl.gross_sales_paisa} muted />
          <Row label="COGS" value={-pl.cogs_paisa} />
          <Row label="Gross profit" value={pl.gross_profit_paisa} bold />
          {pl.expenses.map((e) => (
            <Row key={e.code} label={`Expense — ${e.name}`} value={-e.amount_paisa} />
          ))}
          <Row label="Rider fees" value={-pl.rider_fees_paisa} />
          <Row label="Other income" value={pl.other_income_paisa} />
          <Row label="Net profit" value={pl.net_profit_paisa} bold />
          {pl.net_sales_paisa === 0 && pl.expenses_total_paisa === 0 && (
            <EmptyNote>Nothing posted for this month yet — post days from the Post Day tab.</EmptyNote>
          )}
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------

function PostDayPanel({ branchId, onError }: { branchId: string; onError: (e: string | null) => void }) {
  const [day, setDay] = useState(todayPkt());
  const [figures, setFigures] = useState<DayPostingFigures | null>(null);
  const [posted, setPosted] = useState(false);
  const [entryId, setEntryId] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!branchId) return;
    try {
      const data = await apiGet<{ figures: DayPostingFigures; posted: boolean; entry_id: string | null }>(
        `/api/accounting/post-day?branchId=${branchId}&tradingDay=${day}`,
      );
      setFigures(data.figures);
      setPosted(data.posted);
      setEntryId(data.entry_id);
    } catch (e) {
      onError(e instanceof Error ? e.message : "Failed to load day figures");
    }
  }, [branchId, day, onError]);
  useEffect(() => { void load(); }, [load]);

  async function post() {
    setBusy(true);
    onError(null);
    try {
      await api("/api/accounting/post-day", {
        method: "POST",
        body: JSON.stringify({ branchId, tradingDay: day }),
      });
      await load();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Posting failed");
    } finally {
      setBusy(false);
    }
  }

  async function reverse() {
    if (!entryId) return;
    if (!password) { onError("Enter the supervisor password to reverse a posting"); return; }
    setBusy(true);
    onError(null);
    try {
      await api(`/api/accounting/journal/${entryId}/reverse`, {
        method: "POST",
        body: JSON.stringify({ password }),
      });
      setPassword("");
      await load();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Reversal failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Post a trading day to the books">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Trading day">
          <input type="date" className={inputCls} value={day} onChange={(e) => setDay(e.target.value)} />
        </Field>
        {posted ? (
          <span className="rounded-full bg-emerald-500/15 px-3 py-1 text-sm font-bold text-emerald-300">POSTED to the books</span>
        ) : (
          <span className="rounded-full bg-amber-500/15 px-3 py-1 text-sm font-bold text-amber-300">Not posted</span>
        )}
      </div>
      {figures && (
        <dl className="mt-4 grid max-w-3xl grid-cols-2 gap-2 text-sm sm:grid-cols-3">
          {([
            ["Paid orders", String(figures.orders)],
            ["Subtotal", formatPaisa(figures.subtotal_paisa)],
            ["Discounts", `−${formatPaisa(figures.discount_paisa)}`],
            ["Service", formatPaisa(figures.service_paisa)],
            ["Delivery income", formatPaisa(figures.delivery_paisa)],
            ["Tax", formatPaisa(figures.tax_paisa)],
            ["Gross", formatPaisa(figures.gross_paisa)],
            ["Cash", formatPaisa(figures.cash_paisa)],
            ["Card", formatPaisa(figures.card_paisa)],
            ["Other methods", formatPaisa(figures.other_paisa)],
            ["On credit", formatPaisa(figures.credit_paisa)],
            ["COGS", formatPaisa(figures.cogs_paisa)],
            ["Rider fees (settled)", formatPaisa(figures.rider_fees_paisa)],
          ] as const).map(([k, v]) => (
            <div key={k} className="flex items-center justify-between gap-2 rounded-xl border border-line bg-gradient-to-b from-raised/50 to-panel px-3 py-2 shadow-sm">
              <dt className="text-muted">{k}</dt>
              <dd className="tnum font-medium">{v}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {!posted ? (
          <button className={btnCls} disabled={busy} onClick={() => void post()}>Post this day</button>
        ) : (
          <>
            <input
              type="password" placeholder="Supervisor password"
              className="w-44 rounded-xl border border-line bg-inset px-3 py-2 text-sm text-ink field-inset outline-none transition duration-200 placeholder:text-faint hover:border-line2 field-focus focus:ring-2"
              value={password} onChange={(e) => setPassword(e.target.value)}
            />
            <button className={btnDangerCls} disabled={busy} onClick={() => void reverse()}>
              Reverse posting
            </button>
            <span className="text-xs text-muted">
              Reversal writes a mirror entry — the original stays in the journal.
            </span>
          </>
        )}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------------------

function ExpensesPanel({
  branchId, branches, onError,
}: {
  branchId: string; branches: BranchRow[]; onError: (e: string | null) => void;
}) {
  const [expenses, setExpenses] = useState<ExpenseRow[]>([]);
  const [categories, setCategories] = useState<ExpenseCategoryRow[]>([]);
  const [form, setForm] = useState({ branchId: "", categoryId: "", amount: "", expenseDate: todayPkt(), note: "" });
  const [newCategory, setNewCategory] = useState("");
  const [busy, setBusy] = useState(false);
  void branches;

  const load = useCallback(async () => {
    try {
      const [e, c] = await Promise.all([
        apiGet<{ expenses: ExpenseRow[] }>("/api/accounting/expenses?limit=200"),
        apiGet<{ categories: ExpenseCategoryRow[] }>("/api/accounting/categories"),
      ]);
      setExpenses(e.expenses);
      setCategories(c.categories.filter((x) => x.is_active));
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to load expenses");
    }
  }, [onError]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    setForm((f) => ({ ...f, branchId: f.branchId || branchId }));
  }, [branchId]);

  async function submit(ev: FormEvent) {
    ev.preventDefault();
    setBusy(true);
    onError(null);
    try {
      await api("/api/accounting/expenses", {
        method: "POST",
        body: JSON.stringify({
          branchId: form.branchId || branchId,
          categoryId: form.categoryId,
          amount: form.amount,
          expenseDate: form.expenseDate,
          note: form.note || null,
        }),
      });
      setForm((f) => ({ ...f, amount: "", note: "" }));
      await load();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Expense failed");
    } finally {
      setBusy(false);
    }
  }

  async function voidOne(id: string) {
    setBusy(true);
    onError(null);
    try {
      await api(`/api/accounting/expenses/${id}`, { method: "DELETE" });
      await load();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Void failed");
    } finally {
      setBusy(false);
    }
  }

  async function addCategory() {
    if (!newCategory.trim()) return;
    setBusy(true);
    onError(null);
    try {
      const data = await api<{ category: ExpenseCategoryRow }>("/api/accounting/categories", {
        method: "POST",
        body: JSON.stringify({ name: newCategory.trim() }),
      });
      setNewCategory("");
      setForm((f) => ({ ...f, categoryId: data.category.id }));
      await load();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Category failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <Card title="Record an expense">
        <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
          <Field label="Category">
            <select required className={inputCls} value={form.categoryId} onChange={(e) => setForm({ ...form, categoryId: e.target.value })}>
              <option value="" disabled>Choose…</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </Field>
          <Field label="Amount (Rs)">
            <input required className={inputCls} value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} placeholder="1500.00" />
          </Field>
          <Field label="Date">
            <input type="date" required className={inputCls} value={form.expenseDate} onChange={(e) => setForm({ ...form, expenseDate: e.target.value })} />
          </Field>
          <Field label="Note">
            <input className={inputCls} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="Electricity bill…" />
          </Field>
          <button className={btnCls} disabled={busy}>Record expense</button>
          <a className={btnGhostCls} href="/api/accounting/expenses/export">Export CSV</a>
        </form>
        <div className="mt-3 flex items-center gap-2">
          <input
            className="w-56 rounded-xl border border-line bg-inset px-3 py-1.5 text-sm text-ink field-inset outline-none transition duration-200 placeholder:text-faint hover:border-line2 field-focus focus:ring-2"
            placeholder="New category name"
            value={newCategory} onChange={(e) => setNewCategory(e.target.value)}
          />
          <button className={btnGhostCls} disabled={busy} onClick={() => void addCategory()}>Add category</button>
          <span className="text-xs text-muted">A new category gets its own expense account automatically.</span>
        </div>
      </Card>
      <Card title="Expenses">
        {expenses.length === 0 ? (
          <EmptyNote>No expenses recorded yet.</EmptyNote>
        ) : (
          <div className={tableWrapCls}>
            <table className="w-full text-left text-sm">
              <thead className={theadCls}>
                <tr className="border-b border-line">
                  <th className={thCls}>Date</th><th className={thCls}>Branch</th>
                  <th className={thCls}>Category</th><th className={thCls}>Note</th>
                  <th className={thCls}>Status</th><th className={thNumCls}>Amount</th>
                  <th className={thCls} />
                </tr>
              </thead>
              <tbody>
                {expenses.map((e) => (
                  <tr key={e.id} className={`${trCls} border-b border-line`}>
                    <td className={tdCls}>{String(e.expense_date).slice(0, 10)}</td>
                    <td className={tdCls}>{e.branch_name}</td>
                    <td className={tdCls}>{e.category_name}</td>
                    <td className={tdCls}>{e.note ?? "—"}</td>
                    <td className={`${tdCls} capitalize`}>{e.status}</td>
                    <td className={`${tdNumCls} font-medium`}>{formatPaisa(e.amount_paisa)}</td>
                    <td className={`${tdCls} text-right`}>
                      {e.status === "active" && (
                        <button className="text-sm text-red-300 hover:underline" disabled={busy} onClick={() => void voidOne(e.id)}>
                          Void
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------

function JournalPanel({ branchId, onError }: { branchId: string; onError: (e: string | null) => void }) {
  const [entries, setEntries] = useState<JournalEntryRow[]>([]);
  const [pins, setPins] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const q = branchId ? `?branchId=${branchId}` : "";
      const data = await apiGet<{ entries: JournalEntryRow[] }>(`/api/accounting/journal${q}`);
      setEntries(data.entries);
    } catch (e) {
      onError(e instanceof Error ? e.message : "Failed to load journal");
    }
  }, [branchId, onError]);
  useEffect(() => { void load(); }, [load]);

  async function reverse(entry: JournalEntryRow) {
    const password = pins[entry.id] ?? "";
    if (!password) { onError("Enter the supervisor password to reverse an entry"); return; }
    setBusyId(entry.id);
    onError(null);
    try {
      await api(`/api/accounting/journal/${entry.id}/reverse`, {
        method: "POST",
        body: JSON.stringify({ password }),
      });
      await load();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Reversal failed");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Card title="Journal register — immutable; corrections are reversals">
      {entries.length === 0 ? (
        <EmptyNote>No journal entries yet — post a day to write the first one.</EmptyNote>
      ) : (
        <div className="space-y-3">
          {entries.map((e) => (
            <div key={e.id} className="panel-sheen rounded-2xl border border-line bg-gradient-to-b from-raised/40 via-panel/95 to-panel p-4 shadow-lg">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-semibold">{e.source.replace("_", " ")}</span>
                <span className="text-muted">{e.entry_date}{e.branch_name ? ` · ${e.branch_name}` : ""}</span>
                <span className="tnum font-medium">{formatPaisa(e.total_paisa)}</span>
                {e.is_reversed && (
                  <span className="rounded-full bg-line2 px-2 py-0.5 text-xs font-bold text-muted">REVERSED</span>
                )}
                {e.source === "reversal" && (
                  <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-bold text-amber-300">REVERSAL</span>
                )}
                <span className="ml-auto text-xs text-faint">by {e.posted_by_name ?? "—"}</span>
              </div>
              {e.memo && <p className="mt-1 text-xs text-muted">{e.memo}</p>}
              <table className="mt-2 w-full text-left text-xs">
                <tbody>
                  {e.lines.map((l) => (
                    <tr key={l.id} className={trCls}>
                      <td className="py-0.5 pr-3 text-muted">{l.account_code} · {l.account_name}</td>
                      <td className="tnum py-0.5 pr-3 text-right">{l.debit_paisa ? formatPaisa(l.debit_paisa) : ""}</td>
                      <td className="tnum py-0.5 text-right">{l.credit_paisa ? formatPaisa(l.credit_paisa) : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!e.is_reversed && e.source !== "reversal" && (
                <div className="mt-2 flex items-center gap-2">
                  <input
                    type="password" placeholder="Supervisor password"
                    className="w-40 rounded-lg border border-line bg-inset px-2 py-1 text-xs text-ink field-inset outline-none transition duration-200 placeholder:text-faint hover:border-line2 field-focus focus:ring-2"
                    value={pins[e.id] ?? ""}
                    onChange={(ev) => setPins((p) => ({ ...p, [e.id]: ev.target.value }))}
                  />
                  <button
                    className="text-xs font-medium text-red-300 hover:underline"
                    disabled={busyId === e.id}
                    onClick={() => void reverse(e)}
                  >
                    Reverse entry
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------

function PeriodsPanel({ branchId, onError }: { branchId: string; onError: (e: string | null) => void }) {
  const [month, setMonth] = useState(monthOf(todayPkt()));
  const [scope, setScope] = useState<"branch" | "all">("branch");
  const [blockers, setBlockers] = useState<PeriodBlockerRow[]>([]);
  const [closed, setClosed] = useState(false);
  const [periods, setPeriods] = useState<AccountingPeriodRow[]>([]);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  const effectiveBranch = scope === "branch" ? branchId : "";
  const load = useCallback(async () => {
    try {
      const q = effectiveBranch ? `&branchId=${effectiveBranch}` : "";
      const [b, p] = await Promise.all([
        apiGet<{ closed: boolean; blockers: PeriodBlockerRow[] }>(`/api/accounting/periods/blockers?month=${month}${q}`),
        apiGet<{ periods: AccountingPeriodRow[] }>("/api/accounting/periods"),
      ]);
      setClosed(b.closed);
      setBlockers(b.blockers);
      setPeriods(p.periods);
    } catch (e) {
      onError(e instanceof Error ? e.message : "Failed to load periods");
    }
  }, [month, effectiveBranch, onError]);
  useEffect(() => { void load(); }, [load]);

  async function close() {
    if (!password) { onError("Enter the supervisor password to close the month"); return; }
    setBusy(true);
    onError(null);
    try {
      await api("/api/accounting/periods/close", {
        method: "POST",
        body: JSON.stringify({ month, branchId: effectiveBranch || null, password }),
      });
      setPassword("");
      await load();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Close failed");
      void load();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <Card title="Close a month — blockers must clear first">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Month">
            <input type="month" className={inputCls} value={month} onChange={(e) => setMonth(e.target.value)} />
          </Field>
          <Field label="Scope">
            <select className={inputCls} value={scope} onChange={(e) => setScope(e.target.value as "branch" | "all")}>
              <option value="branch">This branch</option>
              <option value="all">Whole business</option>
            </select>
          </Field>
          {closed ? (
            <span className="rounded-full bg-emerald-500/15 px-3 py-1 text-sm font-bold text-emerald-300">CLOSED</span>
          ) : blockers.length > 0 ? (
            <span className="rounded-full bg-amber-500/15 px-3 py-1 text-sm font-bold text-amber-300">
              {blockers.length} blocker{blockers.length > 1 ? "s" : ""}
            </span>
          ) : (
            <span className="rounded-full bg-sky-500/15 px-3 py-1 text-sm font-bold text-sky-300">Ready to close</span>
          )}
        </div>
        {!closed && blockers.length > 0 && (
          <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-red-300">
            {blockers.map((b, i) => (
              <li key={i}>{b.message}</li>
            ))}
          </ul>
        )}
        {!closed && (
          <div className="mt-4 flex items-center gap-2">
            <input
              type="password" placeholder="Supervisor password"
              className="w-44 rounded-xl border border-line bg-inset px-3 py-2 text-sm text-ink field-inset outline-none transition duration-200 placeholder:text-faint hover:border-line2 field-focus focus:ring-2"
              value={password} onChange={(e) => setPassword(e.target.value)}
            />
            <button className={btnCls} disabled={busy || blockers.length > 0} onClick={() => void close()}>
              Close {month}
            </button>
            <span className="text-xs text-muted">
              Closing freezes the month: no expense, posting or reversal may be dated inside it afterwards.
            </span>
          </div>
        )}
      </Card>
      {periods.length > 0 && (
        <Card title="Closed periods">
          <h2 className="font-medium">Closed periods</h2>
          <ul className="mt-2 divide-y divide-line text-sm">
            {periods.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>
                  <strong>{p.period}</strong> · {p.branch_name ?? "Whole business"}
                </span>
                <span className="tnum text-muted">
                  Net profit {formatPaisa(p.snapshot?.net_profit_paisa ?? 0)} · closed by {p.closed_by_name ?? "—"}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
