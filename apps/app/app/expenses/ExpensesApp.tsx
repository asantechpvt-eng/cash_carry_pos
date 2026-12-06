"use client";

// Expenses (Train 36B) — the restaurant's complete money-out home,
// lifted out of Accounting into its own screen:
//
//   * Recorded expenses (the one expense store, written through the
//     existing POST /api/accounting/expenses — journaled on save).
//   * Two AUTO lines computed for the period, shown separately and
//     never blended into the recorded total: stock purchases (from
//     the stock ledger) and salaries (finalized salary sheets).
//   * Recurring templates (rent, bijli): once a template's day
//     arrives, a draft waits here — Confirm records it (through the
//     same expense path), Dismiss skips the month.
//   * The supervisor may look but not touch: the API refuses his
//     writes, and this screen hides the forms when can_write is off.

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { useSearchParams } from "next/navigation";
import { api, apiGet, type BranchRow } from "@/lib/client";
import type { ExpenseRow } from "@/lib/client-accounting";
import { formatPaisa } from "@/lib/money";
import { tradingDayOf } from "@/lib/notification-kinds";
import {
  IconBanknote,
  IconInventory,
  IconPayroll,
  IconReports,
} from "../components/icons";
import {
  Card,
  EmptyNote,
  ErrorBox,
  Field,
  PageHeader,
  Pill,
  StatCard,
  btnCls,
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
} from "../components/ui";

type Preset = "today" | "week" | "month" | "custom";

const PRESETS: { key: Preset; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "week", label: "This week" },
  { key: "month", label: "This month" },
  { key: "custom", label: "Custom" },
];

interface CategoryView {
  id: string;
  name: string;
  is_system: boolean;
  is_active: boolean;
  auto: boolean;
}

interface Draft {
  template_id: string;
  month: string;
  expense_date: string;
  branch_id: string;
  category_id: string;
  category_name: string | null;
  amount_paisa: number;
  note: string | null;
  paid_from: "cash" | "bank";
}

interface Overview {
  period: { preset: Preset; from: string; to: string };
  totals: {
    manual_paisa: number;
    stock_purchases_paisa: number;
    salaries_paisa: number;
    pnl_expenses_paisa: number;
  };
  expenses: (ExpenseRow & { auto_category?: boolean })[];
  by_category: { category_id: string; name: string; total_paisa: number; count: number }[];
  salary_sheets: { id: string; period: string; total_net_paisa: number }[];
  drafts: Draft[];
  categories: CategoryView[];
  can_write: boolean;
}

interface Template {
  id: string;
  branch_id: string;
  branch_name: string;
  category_id: string;
  category_name: string;
  amount_paisa: number;
  day_of_month: number;
  note: string | null;
  paid_from: "cash" | "bank";
  is_active: boolean;
}

function rupees(paisa: number): string {
  return (paisa / 100).toString();
}

export default function ExpensesApp() {
  const search = useSearchParams();
  const initialPreset = (search.get("preset") as Preset | null) ?? "month";
  const [preset, setPreset] = useState<Preset>(
    ["today", "week", "month", "custom"].includes(initialPreset)
      ? initialPreset
      : "month",
  );
  const [from, setFrom] = useState(search.get("from") ?? "");
  const [to, setTo] = useState(search.get("to") ?? "");
  const [categoryId, setCategoryId] = useState(search.get("categoryId") ?? "");
  const [data, setData] = useState<Overview | null>(null);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const today = tradingDayOf(new Date());
  const [form, setForm] = useState({
    branchId: "",
    categoryId: "",
    amount: "",
    expenseDate: today,
    note: "",
    paidFrom: "cash",
  });
  const [draftContext, setDraftContext] = useState<Draft | null>(null);
  const formRef = useRef<HTMLDivElement>(null);

  const [tplForm, setTplForm] = useState({
    branchId: "",
    categoryId: "",
    amount: "",
    dayOfMonth: "1",
    note: "",
    paidFrom: "cash",
  });

  /* Inline expense-category create (owner order, Oct 23, 2026):
   * both category dropdowns (expense + recurring template) carry
   * "+ New category…" — a name is all it takes; the server gives the
   * new category its own expense account automatically (the
   * existing POST /api/accounting/categories behaviour). The gate
   * is identical to expense recording itself — owner/accountant
   * with a PIN-verified session — so the shortcut widens nothing;
   * a refusal (e.g. PIN not verified) shows inside the panel. */
  const [newCatFor, setNewCatFor] = useState<"expense" | "template" | null>(null);
  const [newCatName, setNewCatName] = useState("");
  const [newCatBusy, setNewCatBusy] = useState(false);
  const [newCatError, setNewCatError] = useState<string | null>(null);

  async function createCategoryInline() {
    if (!newCatName.trim()) return setNewCatError("Give the category a name first");
    setNewCatBusy(true);
    setNewCatError(null);
    try {
      const d = await api<{ category: CategoryView & { id: string } }>(
        "/api/accounting/categories",
        { method: "POST", body: JSON.stringify({ name: newCatName.trim() }) },
      );
      if (newCatFor === "template") {
        setTplForm((f) => ({ ...f, categoryId: d.category.id }));
      } else {
        setForm((f) => ({ ...f, categoryId: d.category.id }));
      }
      setNewCatFor(null);
      setNewCatName("");
      await load();
    } catch (e) {
      setNewCatError(e instanceof Error ? e.message : "Failed to add the category");
    } finally {
      setNewCatBusy(false);
    }
  }

  function newCategoryPanel() {
    if (!newCatFor) return null;
    return (
      <div className="mt-3 rounded-xl border border-line bg-inset/40 p-3">
        <p className="text-sm font-semibold text-ink">New category</p>
        <p className="mt-0.5 text-xs text-muted">
          It gets its own expense account automatically — you can rename or
          re-map it any time in Accounting.
        </p>
        <div className="mt-2 flex flex-wrap items-end gap-3">
          <Field label="Name (required)">
            <input
              className={inputCls}
              value={newCatName}
              onChange={(e) => setNewCatName(e.target.value)}
              placeholder="e.g. Generator fuel"
            />
          </Field>
          <div className="flex gap-2">
            <button type="button" className={`${btnCls} min-h-11`} disabled={newCatBusy} onClick={() => void createCategoryInline()}>
              {newCatBusy ? "Adding…" : "Add category"}
            </button>
            <button
              type="button"
              className={`${btnGhostCls} min-h-11`}
              onClick={() => { setNewCatFor(null); setNewCatName(""); setNewCatError(null); }}
            >
              Cancel
            </button>
          </div>
        </div>
        {newCatError && (
          <p role="alert" className="mt-2 text-sm text-red-300">{newCatError}</p>
        )}
      </div>
    );
  }

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      qs.set("preset", preset);
      if (preset === "custom") {
        if (!from || !to) return;
        qs.set("from", from);
        qs.set("to", to);
      }
      if (categoryId) qs.set("categoryId", categoryId);
      const [ov, tpl, br] = await Promise.all([
        apiGet<Overview>(`/api/expenses/overview?${qs.toString()}`),
        apiGet<{ templates: Template[] }>("/api/expenses/templates"),
        apiGet<{ branches: BranchRow[] }>("/api/branches"),
      ]);
      setData(ov);
      setTemplates(tpl.templates);
      setBranches(br.branches.filter((b) => b.is_active));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load expenses");
    }
  }, [preset, from, to, categoryId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (branches.length === 0) return;
    setForm((f) => ({ ...f, branchId: f.branchId || branches[0].id }));
    setTplForm((f) => ({ ...f, branchId: f.branchId || branches[0].id }));
  }, [branches]);

  const manualCategories = (data?.categories ?? []).filter(
    (c) => c.is_active && !c.auto,
  );

  async function submitExpense(ev: FormEvent) {
    ev.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ expense: ExpenseRow }>("/api/accounting/expenses", {
        method: "POST",
        body: JSON.stringify({
          branchId: form.branchId,
          categoryId: form.categoryId,
          amount: form.amount,
          expenseDate: form.expenseDate,
          note: form.note || null,
          paidFrom: form.paidFrom,
        }),
      });
      if (draftContext) {
        await api("/api/expenses/drafts", {
          method: "POST",
          body: JSON.stringify({
            templateId: draftContext.template_id,
            month: draftContext.month,
            action: "confirm",
            expenseId: res.expense.id,
          }),
        });
        setDraftContext(null);
      }
      setForm((f) => ({ ...f, amount: "", note: "" }));
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Expense failed");
    } finally {
      setBusy(false);
    }
  }

  async function confirmDraft(d: Draft) {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ expense: ExpenseRow }>("/api/accounting/expenses", {
        method: "POST",
        body: JSON.stringify({
          branchId: d.branch_id,
          categoryId: d.category_id,
          amount: rupees(d.amount_paisa),
          expenseDate: d.expense_date,
          note: d.note,
          paidFrom: d.paid_from,
        }),
      });
      await api("/api/expenses/drafts", {
        method: "POST",
        body: JSON.stringify({
          templateId: d.template_id,
          month: d.month,
          action: "confirm",
          expenseId: res.expense.id,
        }),
      });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not confirm the draft");
    } finally {
      setBusy(false);
    }
  }

  async function dismissDraft(d: Draft) {
    setBusy(true);
    setError(null);
    try {
      await api("/api/expenses/drafts", {
        method: "POST",
        body: JSON.stringify({
          templateId: d.template_id,
          month: d.month,
          action: "dismiss",
        }),
      });
      if (draftContext?.template_id === d.template_id) setDraftContext(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not dismiss the draft");
    } finally {
      setBusy(false);
    }
  }

  function editDraft(d: Draft) {
    setDraftContext(d);
    setForm({
      branchId: d.branch_id,
      categoryId: d.category_id,
      amount: rupees(d.amount_paisa),
      expenseDate: d.expense_date,
      note: d.note ?? "",
      paidFrom: d.paid_from,
    });
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function voidExpense(id: string) {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/accounting/expenses/${id}`, { method: "DELETE" });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Void failed");
    } finally {
      setBusy(false);
    }
  }

  async function submitTemplate(ev: FormEvent) {
    ev.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/api/expenses/templates", {
        method: "POST",
        body: JSON.stringify({
          branchId: tplForm.branchId,
          categoryId: tplForm.categoryId,
          amount: tplForm.amount,
          dayOfMonth: Number(tplForm.dayOfMonth),
          note: tplForm.note || null,
          paidFrom: tplForm.paidFrom,
        }),
      });
      setTplForm((f) => ({ ...f, amount: "", note: "" }));
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Template failed");
    } finally {
      setBusy(false);
    }
  }

  async function toggleTemplate(t: Template) {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/expenses/templates/${t.id}`, {
        method: "PUT",
        body: JSON.stringify({ isActive: !t.is_active }),
      });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Template update failed");
    } finally {
      setBusy(false);
    }
  }

  const canWrite = data?.can_write ?? false;
  const totals = data?.totals;

  return (
    <main className="w-full">
      <PageHeader
        title="Expenses"
        subtitle="Every rupee the restaurant spends — rent, bills, salaries and stock — recorded in one place, with the period's profit picture on the Owner Dashboard."
        back={{ href: "/", label: "Home" }}
      />
      <ErrorBox error={error} />

      {/* period + category filters */}
      <div className="mb-5 flex flex-wrap items-center gap-2">
        {PRESETS.map((p) => (
          <button
            key={p.key}
            className={preset === p.key ? btnCls : btnGhostCls}
            onClick={() => setPreset(p.key)}
          >
            {p.label}
          </button>
        ))}
        {preset === "custom" && (
          <span className="flex flex-wrap items-center gap-2">
            <input
              type="date"
              className={`${inputCls} mt-0 w-auto`}
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              aria-label="From date"
            />
            <span className="text-sm text-muted">to</span>
            <input
              type="date"
              className={`${inputCls} mt-0 w-auto`}
              value={to}
              onChange={(e) => setTo(e.target.value)}
              aria-label="To date"
            />
          </span>
        )}
        <select
          className={`${selectCls} mt-0 w-auto`}
          value={categoryId}
          onChange={(e) => setCategoryId(e.target.value)}
          aria-label="Category filter"
        >
          <option value="">All categories</option>
          {(data?.categories ?? [])
            .filter((c) => c.is_active)
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
        </select>
        {data && (
          <span className="text-sm text-muted">
            {data.period.from} – {data.period.to}
          </span>
        )}
      </div>

      {/* three distinct totals — never one blended number */}
      {totals && (
        <div className="mb-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard
            label="Expenses recorded"
            value={formatPaisa(totals.manual_paisa)}
            sub="Bills and costs recorded by hand"
            icon={<IconBanknote className="h-5 w-5" />}
          />
          <StatCard
            label="Stock purchases (auto)"
            value={formatPaisa(totals.stock_purchases_paisa)}
            sub="Everything bought into stock this period"
            icon={<IconInventory className="h-5 w-5" />}
          />
          <StatCard
            label="Salaries (auto)"
            value={formatPaisa(totals.salaries_paisa)}
            sub={
              data.salary_sheets.length > 0
                ? `Finalized sheets: ${data.salary_sheets.map((s) => s.period).join(", ")}`
                : "No finalized salary sheet fully inside this period"
            }
            icon={<IconPayroll className="h-5 w-5" />}
          />
          <StatCard
            label="Counted in Profit & Loss"
            value={formatPaisa(totals.pnl_expenses_paisa)}
            sub="Recorded + salaries. Stock is counted through Food cost, never twice"
            icon={<IconReports className="h-5 w-5" />}
          />
        </div>
      )}

      {/* recurring drafts */}
      {data && data.drafts.length > 0 && (
        <div className="mb-5">
          <Card title="Recurring expenses due">
            <div className="divide-y divide-line">
              {data.drafts.map((d) => (
                <div
                  key={d.template_id}
                  className="flex flex-wrap items-center gap-3 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-ink">
                      {d.category_name ?? "Recurring expense"}{" "}
                      <span className="tnum">{formatPaisa(d.amount_paisa)}</span>
                    </p>
                    <p className="text-xs text-muted">
                      Draft for {d.expense_date}
                      {d.note ? ` · ${d.note}` : ""} · Paid from{" "}
                      {d.paid_from === "bank" ? "Bank" : "Cash"}
                    </p>
                  </div>
                  {canWrite ? (
                    <span className="flex gap-2">
                      <button className={btnCls} disabled={busy} onClick={() => void confirmDraft(d)}>
                        Confirm
                      </button>
                      <button className={btnGhostCls} disabled={busy} onClick={() => editDraft(d)}>
                        Edit &amp; confirm
                      </button>
                      <button className={btnGhostCls} disabled={busy} onClick={() => void dismissDraft(d)}>
                        Dismiss
                      </button>
                    </span>
                  ) : (
                    <Pill>Waiting for the owner</Pill>
                  )}
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}

      {/* record an expense */}
      {canWrite && (
        <div className="mb-5" ref={formRef}>
          <Card title={draftContext ? "Record expense & confirm the draft" : "Record an expense"}>
            {draftContext && (
              <p className="mb-3 text-sm text-muted">
                Editing the recurring draft for{" "}
                {draftContext.category_name ?? "this expense"} (
                {draftContext.month}). Recording below confirms it for this
                month.{" "}
                <button
                  className="underline"
                  onClick={() => setDraftContext(null)}
                >
                  Cancel
                </button>
              </p>
            )}
            <form onSubmit={submitExpense} className="flex flex-wrap items-end gap-3">
              <Field label="Branch">
                <select
                  required
                  className={selectCls}
                  value={form.branchId}
                  onChange={(e) => setForm({ ...form, branchId: e.target.value })}
                >
                  <option value="" disabled>Choose…</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </Field>
              <Field label="Category">
                <select
                  required
                  className={selectCls}
                  value={form.categoryId}
                  onChange={(e) => {
                    if (e.target.value === "__new_category") {
                      setNewCatFor("expense");
                      return;
                    }
                    setForm({ ...form, categoryId: e.target.value });
                  }}
                >
                  <option value="" disabled>Choose…</option>
                  {manualCategories.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                  <option value="__new_category">+ New category…</option>
                </select>
              </Field>
              <Field label="Amount (Rs)">
                <input
                  required
                  className={inputCls}
                  value={form.amount}
                  onChange={(e) => setForm({ ...form, amount: e.target.value })}
                  placeholder="45000.00"
                  inputMode="decimal"
                />
              </Field>
              <Field label="Date">
                <input
                  type="date"
                  required
                  className={inputCls}
                  value={form.expenseDate}
                  onChange={(e) => setForm({ ...form, expenseDate: e.target.value })}
                />
              </Field>
              <Field label="Paid from">
                <select
                  className={selectCls}
                  value={form.paidFrom}
                  onChange={(e) => setForm({ ...form, paidFrom: e.target.value })}
                >
                  <option value="cash">Cash</option>
                  <option value="bank">Bank</option>
                </select>
              </Field>
              <Field label="Note">
                <input
                  className={inputCls}
                  value={form.note}
                  onChange={(e) => setForm({ ...form, note: e.target.value })}
                  placeholder="Electricity bill…"
                />
              </Field>
              <button className={btnCls} disabled={busy}>
                {draftContext ? "Record & confirm" : "Record expense"}
              </button>
            </form>
            {newCatFor === "expense" && newCategoryPanel()}
            <p className="mt-3 text-xs text-muted">
              Salaries and stock purchases are automatic — they appear below
              on their own and are not recorded here.
            </p>
          </Card>
        </div>
      )}
      {!canWrite && data && (
        <p className="mb-5 text-sm text-muted">
          You can view the restaurant&rsquo;s expenses here. Recording
          expenses and managing recurring bills is owner / accountant work.
        </p>
      )}

      {/* the list */}
      <div className="mb-5">
        <Card title="Expenses in this period">
          {!data ? (
            <EmptyNote>Loading…</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full text-left text-sm">
                <thead className={theadCls}>
                  <tr className="border-b border-line">
                    <th className={thCls}>Date</th>
                    <th className={thCls}>Category</th>
                    <th className={thCls}>Note</th>
                    <th className={thCls}>Paid from</th>
                    <th className={thCls}>Recorded by</th>
                    <th className={thCls}>Status</th>
                    <th className={thNumCls}>Amount</th>
                    <th className={thCls} />
                  </tr>
                </thead>
                <tbody>
                  {totals && totals.stock_purchases_paisa > 0 && (
                    <tr className={`${trCls} border-b border-line bg-inset/40`}>
                      <td className={tdCls}>{data.period.from} – {data.period.to}</td>
                      <td className={tdCls}>
                        Stock Purchases{" "}
                        <span className="ml-1 rounded-full bg-inset px-2 py-0.5 text-[11px] font-medium text-muted">AUTO</span>
                      </td>
                      <td className={tdCls}>Computed from stock purchases — corrected at the purchase record, not here</td>
                      <td className={tdCls}>—</td>
                      <td className={tdCls}>System</td>
                      <td className={tdCls}>—</td>
                      <td className={tdNumCls}>{formatPaisa(totals.stock_purchases_paisa)}</td>
                      <td className={tdCls} />
                    </tr>
                  )}
                  {totals && totals.salaries_paisa > 0 && (
                    <tr className={`${trCls} border-b border-line bg-inset/40`}>
                      <td className={tdCls}>
                        {data.salary_sheets.map((s) => s.period).join(", ")}
                      </td>
                      <td className={tdCls}>
                        Salaries{" "}
                        <span className="ml-1 rounded-full bg-inset px-2 py-0.5 text-[11px] font-medium text-muted">AUTO</span>
                      </td>
                      <td className={tdCls}>Finalized salary sheets for the month</td>
                      <td className={tdCls}>—</td>
                      <td className={tdCls}>System</td>
                      <td className={tdCls}>—</td>
                      <td className={tdNumCls}>{formatPaisa(totals.salaries_paisa)}</td>
                      <td className={tdCls} />
                    </tr>
                  )}
                  {data.expenses.map((e) => (
                    <tr key={e.id} className={`${trCls} border-b border-line`}>
                      <td className={tdCls}>{String(e.expense_date).slice(0, 10)}</td>
                      <td className={tdCls}>
                        {e.category_name}
                        {e.auto_category && (
                          <span className="ml-1 rounded-full bg-inset px-2 py-0.5 text-[11px] font-medium text-muted">
                            counts in the AUTO line
                          </span>
                        )}
                      </td>
                      <td className={tdCls}>{e.note ?? "—"}</td>
                      <td className={tdCls}>{e.paid_from === "bank" ? "Bank" : "Cash"}</td>
                      <td className={tdCls}>{e.created_by_name}</td>
                      <td className={`${tdCls} capitalize`}>{e.status}</td>
                      <td className={tdNumCls}>{formatPaisa(e.amount_paisa)}</td>
                      <td className={`${tdCls} text-right`}>
                        {canWrite && e.status === "active" && (
                          <button
                            className="text-sm text-red-300 hover:underline"
                            disabled={busy}
                            onClick={() => void voidExpense(e.id)}
                          >
                            Void
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                  {data.expenses.length === 0 &&
                    (!totals || (totals.stock_purchases_paisa === 0 && totals.salaries_paisa === 0)) && (
                      <tr>
                        <td className={tdCls} colSpan={8}>
                          No expenses in this period yet.
                        </td>
                      </tr>
                    )}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>

      {/* recurring templates */}
      <Card title="Recurring monthly expenses">
        {templates.length === 0 ? (
          <EmptyNote>
            No recurring expenses yet. Add the rent, the electricity bill —
            each month a draft will wait here for one tap.
          </EmptyNote>
        ) : (
          <div className="divide-y divide-line">
            {templates.map((t) => (
              <div key={t.id} className="flex flex-wrap items-center gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-ink">
                    {t.category_name}{" "}
                    <span className="tnum">{formatPaisa(t.amount_paisa)}</span>
                  </p>
                  <p className="text-xs text-muted">
                    Day {t.day_of_month} of every month · {t.branch_name} ·
                    Paid from {t.paid_from === "bank" ? "Bank" : "Cash"}
                    {t.note ? ` · ${t.note}` : ""}
                  </p>
                </div>
                <Pill>{t.is_active ? "Active" : "Paused"}</Pill>
                {canWrite && (
                  <button
                    className={btnGhostCls}
                    disabled={busy}
                    onClick={() => void toggleTemplate(t)}
                  >
                    {t.is_active ? "Pause" : "Resume"}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
        {canWrite && (
          <>
          <form onSubmit={submitTemplate} className="mt-4 flex flex-wrap items-end gap-3 border-t border-line pt-4">
            <Field label="Branch">
              <select
                required
                className={selectCls}
                value={tplForm.branchId}
                onChange={(e) => setTplForm({ ...tplForm, branchId: e.target.value })}
              >
                <option value="" disabled>Choose…</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Category">
              <select
                required
                className={selectCls}
                value={tplForm.categoryId}
                onChange={(e) => {
                  if (e.target.value === "__new_category") {
                    setNewCatFor("template");
                    return;
                  }
                  setTplForm({ ...tplForm, categoryId: e.target.value });
                }}
              >
                <option value="" disabled>Choose…</option>
                {manualCategories.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
                <option value="__new_category">+ New category…</option>
              </select>
            </Field>
            <Field label="Amount (Rs)">
              <input
                required
                className={inputCls}
                value={tplForm.amount}
                onChange={(e) => setTplForm({ ...tplForm, amount: e.target.value })}
                placeholder="45000.00"
                inputMode="decimal"
              />
            </Field>
            <Field label="Day of month">
              <input
                required
                type="number"
                min={1}
                max={31}
                className={inputCls}
                value={tplForm.dayOfMonth}
                onChange={(e) => setTplForm({ ...tplForm, dayOfMonth: e.target.value })}
              />
            </Field>
            <Field label="Paid from">
              <select
                className={selectCls}
                value={tplForm.paidFrom}
                onChange={(e) => setTplForm({ ...tplForm, paidFrom: e.target.value })}
              >
                <option value="cash">Cash</option>
                <option value="bank">Bank</option>
              </select>
            </Field>
            <Field label="Note">
              <input
                className={inputCls}
                value={tplForm.note}
                onChange={(e) => setTplForm({ ...tplForm, note: e.target.value })}
                placeholder="Flat rent…"
              />
            </Field>
            <button className={btnCls} disabled={busy}>Add recurring</button>
          </form>
          {newCatFor === "template" && newCategoryPanel()}
          </>
        )}
      </Card>
    </main>
  );
}
