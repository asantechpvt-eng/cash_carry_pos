"use client";

// Edit Expense popup (owner Dec 12, 2026): the premium Expenses
// page lets the owner fix a wrong expense — amount, date, head,
// note, paid-to. Paid From NEVER changes here: changing the
// method would need a different credit account (Cash / Card
// Clearing / Bank / Owner's Equity), so the honest fix is void +
// record again, and the popup says so. Saving reverses the
// original journal entry and posts a fresh one (shared
// updateExpense); a note-only change touches no journal rows.
import { useMemo, useState, type ReactNode } from "react";
import { apiPut } from "@/lib/client";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import { EXPENSE_NAME_MAX } from "@/lib/retail-expenses";
import {
  DialogCloseButton,
  ErrorBox,
  btnCls,
  btnGhostCls,
  useEscapeClose,
} from "../../components/ui";
import { currentShiftDate } from "@/lib/retail-shift-time";
import type { RetailExpenseRow } from "@/lib/retail-expenses-store";
import type { ExpenseHeadOption } from "./AddExpenseModal";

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

function paidFromLabel(e: RetailExpenseRow): string {
  if (e.paid_from === "card")
    return `Card${e.bank_name ? ` · ${e.bank_name}` : ""}`;
  if (e.paid_from === "bank")
    return `Bank Transfer${e.bank_name ? ` · ${e.bank_name}` : ""}`;
  if (e.paid_from === "owner_pocket") return "ACC Account";
  if (e.paid_from === "h_office")
    return `Head Office — ${e.h_office_account_name ?? ""}`;
  return "Cash";
}

export default function EditExpenseModal({
  expense,
  heads,
  onClose,
  onSaved,
}: {
  expense: RetailExpenseRow;
  heads: ExpenseHeadOption[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const today = useMemo(() => currentShiftDate(), []);
  // The list row carries the head NAME, not its id — match by
  // name (heads are unique per tenant). A head that no longer
  // exists forces a fresh pick rather than a silent wrong head.
  const initialHeadId =
    heads.find((h) => h.name === expense.account_name)?.id ?? "";
  const [headId, setHeadId] = useState(initialHeadId);
  const [amount, setAmount] = useState(String(expense.amount_paisa / 100));
  const [date, setDate] = useState(expense.expense_date);
  const [note, setNote] = useState(expense.note ?? "");
  const [paidTo, setPaidTo] = useState(expense.paid_to ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEscapeClose(true, onClose);

  const amountOk = Number(amount) > 0;
  const complete =
    headId !== "" && amountOk && date !== "" && date <= today;

  const save = async () => {
    if (!complete || busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiPut(`/api/retail/expenses/${expense.id}`, {
        amount: Number(amount),
        expenseDate: date,
        accountHeadId: headId,
        note: note.trim(),
        paidTo: paidTo.trim() || null,
      });
      onSaved();
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Edit Expense"
      onClick={onClose}
    >
      <div
        className="max-h-[94vh] w-full max-w-[720px] overflow-y-auto rounded-2xl border border-line bg-panel p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-0.5 flex items-center justify-between">
          <h2 className="text-lg font-bold text-ink">Edit Expense</h2>
          <DialogCloseButton onClose={onClose} />
        </div>
        <p className="mb-3 text-xs text-muted">
          Paid from <strong className="text-ink">{paidFromLabel(expense)}</strong> —
          the payment method cannot be changed here. To pay from a
          different method, delete this expense and record it again.
          Saving reverses the old entry and posts a corrected one.
        </p>

        <form
          onKeyDown={handleEnterToNextField}
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="grid grid-cols-3 gap-3">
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
            <CompactField label="Amount (Rs) *">
              <input
                className={compactInputCls}
                type="number"
                min={0}
                step="any"
                inputMode="decimal"
                value={amount}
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
          </div>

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
              {busy ? "Saving…" : "Save Changes"}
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
