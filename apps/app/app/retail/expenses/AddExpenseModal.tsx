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
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { apiGet, apiPost } from "@/lib/client";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import { EXPENSE_NAME_MAX } from "@/lib/retail-expenses";
import {
  DialogCloseButton,
  ErrorBox,
  Field,
  btnCls,
  btnGhostCls,
  inputCls,
  selectCls,
  useEscapeClose,
} from "../../components/ui";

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
      className={`min-h-[44px] flex-1 rounded-xl px-3 text-sm font-bold transition active:scale-[0.98] ${
        paidFrom === value
          ? "bg-grad-primary text-white shadow"
          : "border border-line bg-inset text-muted hover:text-ink"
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
        className="max-h-[92vh] w-full max-w-[560px] overflow-y-auto rounded-2xl border border-line bg-panel p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-1 flex items-center justify-between">
          <h2 className="text-xl font-bold text-ink">Add Expense</h2>
          <DialogCloseButton onClose={onClose} />
        </div>
        <p className="mb-5 text-sm text-muted">
          Select the expense head so it is always clear what the
          expense was for. Heads are created in{" "}
          <Link href="/retail/accounts/heads" className="font-bold underline">
            Account Heads
          </Link>{" "}
          — or create one right here. A <strong>Cash</strong> expense
          reduces today&apos;s expected cash in My Today and Day Close;
          Card / Bank Transfer deducts that bank instead.
        </p>

        <form
          onKeyDown={handleEnterToNextField}
          className="space-y-4"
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
          </Field>

          <div className="flex gap-2">
            <input
              className={inputCls}
              type="text"
              value={newHead}
              placeholder="New head — e.g. Transport, Diesel, Rent"
              onChange={(e) => setNewHead(e.target.value)}
              aria-label="New expense head name"
            />
            <button
              type="button"
              className={btnGhostCls}
              disabled={!newHead.trim() || creatingHead}
              onClick={() => void createHead()}
            >
              {creatingHead ? "Creating…" : "+ Create Head"}
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Amount (Rs) *">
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
            </Field>
            <Field label="Date *">
              <input
                className={inputCls}
                type="date"
                value={date}
                max={today}
                onChange={(e) => setDate(e.target.value)}
              />
            </Field>
          </div>

          <Field label="Paid From *">
            <div className="flex gap-2">
              {methodBtn("cash", "Cash")}
              {methodBtn("card", "Card")}
              {methodBtn("bank", "Bank Transfer")}
              {methodBtn("owner_pocket", "Capital Account")}
            </div>
            {paidFrom === "card" && (
              <span className="mt-1 block text-xs text-muted">
                Card money leaves the separate {cardBank?.name ?? "Card Bank"}.
              </span>
            )}
            {paidFrom === "cash" && (
              <span className="mt-1 block text-xs text-muted">
                Cash leaves the drawer — Day Close counts it.
              </span>
            )}
            {paidFrom === "owner_pocket" && (
              <span className="mt-1 block text-xs text-muted">
                Capital Account — owner paid from his own pocket; drawer and bank stay
                untouched; the owner account (Owner&apos;s Equity) is
                credited.
              </span>
            )}
          </Field>

          {paidFrom === "bank" && (
            <Field label="Bank *">
              <select
                className={selectCls}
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
            </Field>
          )}

          {branches.length > 1 && (
            <Field label="Branch">
              <select
                className={selectCls}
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
            </Field>
          )}

          {paidFrom === "owner_pocket" && (
            <Field label="Paid by * (Capital Account — who gave the money)">
              <input
                className={inputCls}
                type="text"
                value={paidBy}
                maxLength={120}
                placeholder="Name — owner 1 / owner 2 / …"
                onChange={(e) => setPaidBy(e.target.value)}
                aria-label="Paid by"
              />
            </Field>
          )}

          <Field label="Paid to">
            <input
              className={inputCls}
              type="text"
              value={paidTo}
              maxLength={120}
              placeholder="Who was paid (optional)"
              onChange={(e) => setPaidTo(e.target.value)}
              aria-label="Paid to"
            />
          </Field>

          <Field label="Note (optional)">
            <input
              className={inputCls}
              type="text"
              value={note}
              maxLength={EXPENSE_NAME_MAX}
              placeholder="e.g. Diesel for generator"
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>

          <ErrorBox error={error} onDismiss={() => setError(null)} />

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button type="submit" className={btnCls} disabled={!complete || busy}>
              {busy ? "Saving…" : "Save Expense"}
            </button>
            <button type="button" className={btnGhostCls} onClick={onClose}>
              Cancel
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
