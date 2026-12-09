"use client";

// Add Expense — /retail/expenses/add. Owner Dec 9, 2026: the
// expense head is created in Account Heads (Transport, Diesel,
// Rent…) and SELECTED here, so it is always clear what the
// expense was for; a new head appears in this dropdown on its
// own. Fields: Expense Head (required, dynamic), Detail
// (optional), Amount, Date (defaults today). Save stays
// DISABLED while a required field is empty.
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { apiGet, apiPost } from "@/lib/client";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import {
  EXPENSE_NAME_MAX,
  isExpenseFormComplete,
  validateExpenseForm,
} from "@/lib/retail-expenses";
import {
  Card,
  ErrorBox,
  Field,
  PageHeader,
  btnCls,
  btnGhostCls,
  inputCls,
  selectCls,
} from "../../../components/ui";
import { IconBanknote } from "../../../components/icons";

function todayKarachi(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

const CHECKLIST = [
  "Expense Management",
  "Track Spending",
  "Accurate Records",
];

export default function AddExpenseApp() {
  const router = useRouter();
  const today = useMemo(() => todayKarachi(), []);
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(today);
  const [heads, setHeads] = useState<{ id: string; code: string; name: string }[]>([]);
  const [headId, setHeadId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiGet<{ expense_heads: { id: string; code: string; name: string }[] }>(
      "/api/retail/expenses?filter=today",
    )
      .then((d) => setHeads(d.expense_heads ?? []))
      .catch(() => setHeads([]));
  }, []);

  const input = { name: name.trim() ? name : headId ? "Expense" : "", amount, date };
  const errors = validateExpenseForm(input, today);
  const complete = headId !== "" && isExpenseFormComplete(input, today);

  const save = async () => {
    if (!complete || busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiPost("/api/retail/expenses", {
        name: name.trim(),
        amount: Number(amount),
        expenseDate: date,
        accountHeadId: headId,
      });
      router.push("/retail/expenses");
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="retail-neat retail-fit mx-auto w-full max-w-[1210px] space-y-4">
      <PageHeader
        title="Add Expense"
        subtitle="Record a new manual expense for this shop"
        back={{ href: "/retail/expenses", label: "Expenses", iconOnly: true }}
        tone="light"
      />

      <div className="retail-scroll grid gap-4 lg:grid-cols-[430px_minmax(0,1fr)]">
        {/* Left info card ~430px. */}
        <Card title="Expenses">
          <div className="flex flex-col items-start gap-4">
            <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-violet-500/15 text-violet-300 ring-1 ring-inset ring-white/10">
              <IconBanknote className="h-7 w-7" />
            </span>
            <ul className="space-y-2.5 text-sm text-ink2">
              {CHECKLIST.map((item) => (
                <li key={item} className="flex items-center gap-2.5">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-xs font-bold text-emerald-300">
                    ✓
                  </span>
                  {item}
                </li>
              ))}
            </ul>
            <p className="text-[13px] leading-relaxed text-muted">
              Select the expense head — for example Transport, Diesel
              or Rent — so it is always clear what the expense was
              for. Need a new head? Create it in{" "}
              <Link href="/retail/accounts/heads" className="font-bold underline">
                Account Heads
              </Link>{" "}
              and it will appear in this dropdown on its own. The
              expense is paid from cash and appears in the Expenses
              list, head-wise totals and the dashboard immediately.
            </p>
          </div>
        </Card>

        {/* Right form ~850px. */}
        <Card
          title={
            <span className="flex items-center gap-2.5">
              New Expense
              <span className="rounded-full bg-violet-500/15 px-2.5 py-0.5 text-[11px] font-extrabold uppercase tracking-wider text-violet-300 ring-1 ring-inset ring-violet-400/20">
                New
              </span>
            </span>
          }
        >
          <form onKeyDown={handleEnterToNextField}
            className="space-y-5"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <Field label="Expense Head *">
              <select
                className={selectCls}
                value={headId}
                onChange={(e) => setHeadId(e.target.value)}
                autoFocus
                aria-label="Expense head"
              >
                <option value="">Select expense head…</option>
                {heads.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name}
                  </option>
                ))}
              </select>
              <span className="mt-1 block text-xs text-muted">
                Head not in the list?{" "}
                <Link href="/retail/accounts/heads" className="font-bold underline">
                  Create it in Account Heads
                </Link>{" "}
                — it will appear here on its own.
              </span>
            </Field>

            <Field label="Detail (optional)">
              <input
                className={inputCls}
                type="text"
                value={name}
                maxLength={EXPENSE_NAME_MAX}
                placeholder="e.g. Diesel for generator"
                onChange={(e) => setName(e.target.value)}
              />
              <span className="mt-1 block text-right text-xs text-faint">
                {name.length}/{EXPENSE_NAME_MAX}
              </span>
            </Field>

            <Field label="Expense Amount *">
              <input
                className={inputCls}
                type="number"
                min={0}
                step="any"
                inputMode="decimal"
                value={amount}
                placeholder="e.g. 5000"
                onChange={(e) => setAmount(e.target.value)}
              />
              {errors.amount && (
                <span className="mt-1 block text-xs text-red-300">
                  {errors.amount}
                </span>
              )}
            </Field>

            <Field label="Expense Date *">
              <input
                className={inputCls}
                type="date"
                value={date}
                max={today}
                onChange={(e) => setDate(e.target.value)}
              />
              {errors.date && (
                <span className="mt-1 block text-xs text-red-300">
                  {errors.date}
                </span>
              )}
            </Field>

            <ErrorBox error={error} onDismiss={() => setError(null)} />

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="submit"
                className={btnCls}
                disabled={!complete || busy}
              >
                {busy ? "Saving…" : "Save Expense"}
              </button>
              <Link href="/retail/expenses" className={btnGhostCls}>
                Cancel
              </Link>
            </div>
          </form>
        </Card>
      </div>
    </div>
  );
}
