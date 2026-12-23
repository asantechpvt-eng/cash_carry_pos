"use client";

// Add Expense popup (owner Dec 9, 2026): no separate page, no
// side info panel — Add Expense opens this premium popup on the
// Expenses page. Owner Dec 13, 2026: head banane ki field
// kahin bhi nahi — expense categories fixed ready list hain
// (Operating, Rent, Utilities, Supplies, Marketing, Repairs,
// Gas, Transport, Diesel, Salary), sirf select karna hai. Payment by Cash / Card (Card Bank) / Bank Transfer
// (chosen bank) / Head Office (named ledger account — balance goes
// down, drawer untouched), branch, detail note — every expense
// journals and is mentioned in Account Transactions, A-21/A-27,
// Day Close (cash), A-01 and the dashboard.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { apiGet, apiPost } from "@/lib/client";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import { EXPENSE_NAME_MAX } from "@/lib/retail-expenses";
import { formatPaisa } from "@/lib/money";
import {
  DialogCloseButton,
  ErrorBox,
  btnCls,
  btnGhostCls,
  useEscapeClose,
} from "../../components/ui";
import { currentShiftDate } from "@/lib/retail-shift-time";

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
  /** Own-channel balance (fetchBankBalances) — shown in the
   *  popup so the owner sees the card/bank money being spent. */
  balance_paisa?: number;
}
export interface ExpenseBranchOption {
  id: string;
  name: string;
}


export default function AddExpenseModal({
  heads: initialHeads,
  banks,
  branches,
  onClose,
  onSaved,
  canCreateCategory = false,
}: {
  heads: ExpenseHeadOption[];
  banks: ExpenseBankOption[];
  branches: ExpenseBranchOption[];
  onClose: () => void;
  onSaved: () => void;
  /** Owner/admin only (Dec 15) — cashier select-only. */
  canCreateCategory?: boolean;
}) {
  const today = useMemo(() => currentShiftDate(), []);
  const [heads, setHeads] = useState(initialHeads);
  const [headId, setHeadId] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(today);
  const [note, setNote] = useState("");
  const [paidTo, setPaidTo] = useState("");
  const [paidFrom, setPaidFrom] = useState<"cash" | "card" | "bank" | "h_office">("cash");
  const [bankId, setBankId] = useState("");
  const [hAccounts, setHAccounts] = useState<{ id: string; name: string }[]>([]);
  const [hOfficeAccountId, setHOfficeAccountId] = useState("");
  const [branchId, setBranchId] = useState(branches[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [catOpen, setCatOpen] = useState(false);
  const [catName, setCatName] = useState("");
  const [catBusy, setCatBusy] = useState(false);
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
    // (Dec 11, owner ~11:07) Head Office accounts for Paid From —
    // from the till movements options (the same list the till
    // Head Office popup uses). /api/retail/h-office is
    // owner/supervisor-only, so a cashier gets 403 there — the
    // movements endpoint is open to cashiers with the Expenses &
    // Receiving permission, the same gate as saving the expense.
    apiGet<{ h_office_accounts: { id: string; name: string }[] }>(
      "/api/retail/cash/movements?options=receiving",
    )
      .then((d) => setHAccounts(d.h_office_accounts ?? []))
      .catch(() => undefined);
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
    (paidFrom !== "h_office" || hOfficeAccountId !== "");

  const saveCategory = async () => {
    const name = catName.trim();
    if (!name || catBusy) return;
    setCatBusy(true);
    setError(null);
    try {
      const d = await apiPost<{
        category: ExpenseHeadOption;
        expense_heads: ExpenseHeadOption[];
      }>("/api/retail/expenses/categories", { name });
      setHeads(d.expense_heads ?? [...heads, d.category]);
      setHeadId(d.category.id);
      setCatName("");
      setCatOpen(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCatBusy(false);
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
        amount: Number(amount),
        expenseDate: date,
        accountHeadId: headId,
        paidFrom,
        bankId: paidFrom === "bank" ? bankId : null,
        hOfficeAccountId: paidFrom === "h_office" ? hOfficeAccountId : null,
        branchId: branchId || null,
      });
      onSaved();
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const methodBtn = (value: "cash" | "card" | "bank" | "h_office", label: string) => (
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
        className="max-h-[94vh] w-full max-w-[920px] overflow-y-auto rounded-2xl border border-line bg-panel p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-0.5 flex items-center justify-between">
          <h2 className="text-lg font-bold text-ink">Add Expense</h2>
          <DialogCloseButton onClose={onClose} />
        </div>
        <p className="mb-3 text-xs text-muted">
          Cash (Cash-) reduces today&apos;s expected cash · Card / Bank Transfer
          deducts that bank · Head Office deducts the Head Office ledger,
          drawer untouched · Select a category from the ready list.
        </p>

        <form
          onKeyDown={handleEnterToNextField}
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className={branches.length > 1 ? "grid grid-cols-4 gap-3" : "grid grid-cols-3 gap-3"}>
            <CompactField label="Expense Category *">
              <select
                className={compactInputCls}
                value={headId}
                onChange={(e) => setHeadId(e.target.value)}
                autoFocus
                aria-label="Expense category"
              >
                <option value="">Select category…</option>
                {heads.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name}
                  </option>
                ))}
              </select>
              {canCreateCategory && !catOpen && (
                <button
                  type="button"
                  className="mt-1 text-[13px] font-semibold text-emerald-700 underline"
                  onClick={() => setCatOpen(true)}
                >
                  + Add Expense Category
                </button>
              )}
            </CompactField>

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
                aria-label="Amount in rupees"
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
          </div>
          {canCreateCategory && catOpen && (
            <div className="flex items-end gap-2 rounded-xl border border-line bg-inset p-3">
              <CompactField label="New expense category" className="min-w-0 flex-1">
                <input
                  className={compactInputCls}
                  value={catName}
                  onChange={(e) => setCatName(e.target.value)}
                  placeholder="e.g. Generator Diesel"
                  maxLength={120}
                  aria-label="New expense category name"
                  autoFocus
                />
              </CompactField>
              <button type="button" className={`${btnCls} h-10`} disabled={catBusy || !catName.trim()} onClick={() => void saveCategory()}>
                {catBusy ? "Saving…" : "Save Category"}
              </button>
              <button type="button" className={`${btnGhostCls} h-10`} onClick={() => setCatOpen(false)}>
                Cancel
              </button>
            </div>
          )}

          <CompactField label="Paid From *">
            <div className="mt-1 flex gap-1.5">
              {methodBtn("cash", "Cash")}
              {methodBtn("card", "Card")}
              {methodBtn("bank", "Bank Transfer")}
              {methodBtn("h_office", "Head Office")}
            </div>
            {paidFrom === "card" && (
              <span className="mt-1 block text-xs text-muted">
                Card money leaves the separate {cardBank?.name ?? "Card Bank"}
                {cardBank
                  ? ` — Card balance: ${formatPaisa(cardBank.balance_paisa ?? 0)}`
                  : ""}
                .
              </span>
            )}
            {paidFrom === "cash" && (
              <span className="mt-1 block text-xs text-muted">
                Cash leaves the drawer — Shift Close counts it as <span className="font-bold text-red-500">Cash-</span>.
              </span>
            )}
            {paidFrom === "h_office" && (
              <span className="mt-1 block text-xs text-muted">
                Head Office balance goes down — the drawer and bank are untouched.
              </span>
            )}
          </CompactField>

          <div className={paidFrom === "bank" || paidFrom === "h_office" ? "grid grid-cols-3 gap-3" : "grid grid-cols-2 gap-3"}>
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
                      {b.name} — {formatPaisa(b.balance_paisa ?? 0)}
                    </option>
                  ))}
                </select>
              </CompactField>
            )}
            {paidFrom === "h_office" && (
              <CompactField label="Head Office account *">
                <select
                  className={compactInputCls}
                  value={hOfficeAccountId}
                  onChange={(e) => setHOfficeAccountId(e.target.value)}
                  aria-label="Head Office account"
                >
                  <option value="">Select Head Office account…</option>
                  {hAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      Head Office — {a.name}
                    </option>
                  ))}
                </select>
              </CompactField>
            )}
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
