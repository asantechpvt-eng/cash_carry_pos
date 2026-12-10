"use client";

// Add Expense popup (owner Dec 9, 2026): no separate page, no
// side info panel — Add Expense opens this premium popup on the
// Expenses page. The expense head is created in Account Heads
// (Transport, Diesel, Rent…) and selected here; a new head can
// also be created right here and appears in the dropdown at
// once. Payment by Cash / Card (Card Bank) / Bank Transfer
// (chosen bank), branch, detail note — every expense journals
// and is mentioned in Account Transactions, A-21/A-27, Day
// Close (cash), A-01 and the dashboard.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { apiGet, apiPost } from "@/lib/client";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import { EXPENSE_NAME_MAX } from "@/lib/retail-expenses";
import {
  DialogCloseButton,
  ErrorBox,
  btnCls,
  btnGhostCls,
  useEscapeClose,
} from "../../components/ui";

// Owner Dec 10 ~13:56: popups compact professional, ek screen
// scroll nahi — wahi sense jo Receiving popup mein hai.
const compactInputCls =
  "mt-1 w-full rounded-lg border border-line bg-inset px-3 py-2 text-sm text-ink field-inset placeholder:text-faint outline-none transition duration-200 hover:border-line2 field-focus focus:ring-2";

function CompactField({
  label,
  children,
  className = "",
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label className={`block text-[13px] font-medium text-ink2 ${className}`}>
      {label}
      {children}
    </label>
  );
}

export interface ExpenseHeadOption {
  id: string;
  code: string;
  name: string;
}
export interface ExpenseBankOption {
  id: string;
  name: string;
  is_card_bank: boolean;
}
export interface ExpenseBranchOption {
  id: string;
  name: string;
}

function todayKarachi(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export default function AddExpenseModal({
  heads: initialHeads,
  banks,
  branches,
  onClose,
  onSaved,
}: {
  heads: ExpenseHeadOption[];
  banks: ExpenseBankOption[];
  branches: ExpenseBranchOption[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const today = useMemo(() => todayKarachi(), []);
  const [heads, setHeads] = useState(initialHeads);
  const [headId, setHeadId] = useState("");
  const [newHead, setNewHead] = useState("");
  const [creatingHead, setCreatingHead] = useState(false);
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(today);
  const [note, setNote] = useState("");
  const [paidTo, setPaidTo] = useState("");
  const [paidBy, setPaidBy] = useState("");
  const [paidFrom, setPaidFrom] = useState<"cash" | "card" | "bank" | "owner_pocket">("cash");
  const [bankId, setBankId] = useState("");
  const [branchId, setBranchId] = useState(branches[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEscapeClose(true, onClose);

  useEffect(() => {
    if (heads.length === 0) {
      apiGet<{ expense_heads: ExpenseHeadOption[] }>(
        "/api/retail/expenses?filter=today",
      )
        .then((d) => setHeads(d.expense_heads ?? []))
        .catch(() => undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const transferBanks = banks.filter((b) => !b.is_card_bank);
  const cardBank = banks.find((b) => b.is_card_bank);
  const amountOk = Number(amount) > 0;
  const complete =
    headId !== "" &&
    amountOk &&
    date !== "" &&
    date <= today &&
    (paidFrom !== "bank" || bankId !== "") &&
    (paidFrom !== "owner_pocket" || paidBy.trim() !== "");

  const createHead = async () => {
    const name = newHead.trim();
    if (!name || creatingHead) return;
    setCreatingHead(true);
    setError(null);
    try {
      const code = String(
        Math.max(
          6099,
          ...heads
            .map((h) => Number(h.code))
            .filter((n) => Number.isInteger(n) && n >= 6000 && n < 7000),
        ) + 1,
      );
      const res = await apiPost<{ head: ExpenseHeadOption }>(
        "/api/retail/accounts/heads",
        { code, name, type: "expense", opening: 0 },
      );
      setHeads((prev) =>
        [...prev, res.head].sort((a, b) => a.name.localeCompare(b.name)),
      );
      setHeadId(res.head.id);
      setNewHead("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCreatingHead(false);
    }
  };

  const save = async () => {
    if (!complete || busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiPost("/api/retail/expenses", {
        name: note.trim(),
        paidTo: paidTo.trim() || undefined,
        paidBy: paidFrom === "owner_pocket" ? paidBy.trim() : undefined,
        amount: Number(amount),
        expenseDate: date,
        accountHeadId: headId,
        paidFrom,
        bankId: paidFrom === "bank" ? bankId : null,
        branchId: branchId || null,
      });
      onSaved();
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const methodBtn = (value: "cash" | "card" | "bank" | "owner_pocket", label: string) => (
    <button
      type="button"
      onClick={() => setPaidFrom(value)}
      aria-pressed={paidFrom === value}
      className={`h-9 flex-1 rounded-lg px-2 text-[13px] font-semibold transition active:scale-[0.98] ${
        paidFrom === value
          ? "bg-grad-primary text-white shadow"
          : "border border-line bg-inset text-muted hover:border-emerald-500 hover:text-ink"
      }`}
    >
      {label}
    </button>
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Add Expense"
      onClick={onClose}
    >
      <div
        className="max-h-[94vh] w-full max-w-[540px] overflow-y-auto rounded-2xl border border-line bg-panel p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-0.5 flex items-center justify-between">
          <h2 className="text-lg font-bold text-ink">Add Expense</h2>
          <DialogCloseButton onClose={onClose} />
        </div>
        <p className="mb-3 text-xs text-muted">
          Cash reduces today&apos;s expected cash · Card / Bank Transfer
          deducts that bank · Heads in{" "}
          <Link href="/retail/accounts/heads" className="font-semibold underline">
            Account Heads
          </Link>
        </p>

        <form
          onKeyDown={handleEnterToNextField}
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <CompactField label="Expense Head *">
            <select
              className={compactInputCls}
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
          </CompactField>

          <div className="flex gap-2">
            <input
              className={`${compactInputCls} mt-0`}
              type="text"
              value={newHead}
              placeholder="New head — e.g. Transport, Diesel, Rent"
              onChange={(e) => setNewHead(e.target.value)}
              aria-label="New expense head name"
            />
            <button
              type="button"
              className={`${btnGhostCls} h-[38px] shrink-0`}
              disabled={!newHead.trim() || creatingHead}
              onClick={() => void createHead()}
            >
              {creatingHead ? "Creating…" : "+ Create Head"}
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <CompactField label="Amount (Rs) *">
              <input
                className={compactInputCls}
                type="number"
                min={0}
                step="any"
                inputMode="decimal"
                value={amount}
                placeholder="e.g. 5000"
                onChange={(e) => setAmount(e.target.value)}
              />
            </CompactField>
            <CompactField label="Date *">
              <input
                className={compactInputCls}
                type="date"
                value={date}
                max={today}
                onChange={(e) => setDate(e.target.value)}
              />
            </CompactField>
          </div>

          <CompactField label="Paid From *">
            <div className="mt-1 flex gap-1.5">
              {methodBtn("cash", "Cash")}
              {methodBtn("card", "Card")}
              {methodBtn("bank", "Bank Transfer")}
              {methodBtn("owner_pocket", "ACC Account")}
            </div>
            {paidFrom === "card" && (
              <span className="mt-1 block text-xs text-muted">
                Card money leaves the separate {cardBank?.name ?? "Card Bank"}.
              </span>
            )}
            {paidFrom === "cash" && (
              <span className="mt-1 block text-xs text-muted">
                Cash leaves the drawer — Shift Close counts it.
              </span>
            )}
            {paidFrom === "owner_pocket" && (
              <span className="mt-1 block text-xs text-muted">
                ACC Account — owner paid from his own pocket; drawer and bank stay
                untouched; the owner account (Owner&apos;s Equity) is
                credited.
              </span>
            )}
          </CompactField>

          {paidFrom === "bank" && (
            <CompactField label="Bank *">
              <select
                className={compactInputCls}
                value={bankId}
                onChange={(e) => setBankId(e.target.value)}
                aria-label="Bank"
              >
                <option value="">Select bank…</option>
                {transferBanks.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </CompactField>
          )}

          {branches.length > 1 && (
            <CompactField label="Branch">
              <select
                className={compactInputCls}
                value={branchId}
                onChange={(e) => setBranchId(e.target.value)}
                aria-label="Branch"
              >
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </CompactField>
          )}

          {paidFrom === "owner_pocket" && (
            <CompactField label="Paid by * (ACC Account — who gave the money)">
              <input
                className={compactInputCls}
                type="text"
                value={paidBy}
                maxLength={120}
                placeholder="Name — owner 1 / owner 2 / …"
                onChange={(e) => setPaidBy(e.target.value)}
                aria-label="Paid by"
              />
            </CompactField>
          )}

          <div className="grid grid-cols-2 gap-3">
          <CompactField label="Paid to">
            <input
              className={compactInputCls}
              type="text"
              value={paidTo}
              maxLength={120}
              placeholder="Who was paid (optional)"
              onChange={(e) => setPaidTo(e.target.value)}
              aria-label="Paid to"
            />
          </CompactField>

          <CompactField label="Note (optional)">
            <input
              className={compactInputCls}
              type="text"
              value={note}
              maxLength={EXPENSE_NAME_MAX}
              placeholder="e.g. Diesel for generator"
              onChange={(e) => setNote(e.target.value)}
            />
          </CompactField>
          </div>

          <ErrorBox error={error} onDismiss={() => setError(null)} />

          <div className="flex items-center gap-2 pt-0.5">
            <button type="submit" className={`${btnCls} h-10 flex-1`} disabled={!complete || busy}>
              {busy ? "Saving…" : "Save Expense"}
            </button>
            <button type="button" className={`${btnGhostCls} h-10`} onClick={onClose}>
              Cancel
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
