"use client";

// Till Expense / Receiving (owner Dec 10, 2026 ~01:22-01:24):
// "Expense m try kia tha add kr k but to effect ni krta" +
// "Counter sy jo mn pasy nikalu ya lu to uska record to hr jga
// hit hona chahye na report b bny my today acc today is trha".
//
// Both entries live ON the counter so the cashier never leaves
// the till:
//   Expense   — the same premium Add Expense popup as the
//               Expenses page (head + Cash/Card/Bank Transfer),
//               branch fixed to this counter's branch. A Cash
//               expense reduces the drawer's expected cash the
//               same day; Card/Bank deducts that bank instead.
//   Receiving — cash in without a bill or khata (owner cash in,
//               misc receiving). Raises expected cash, journals
//               Dr Cash / Cr Other Income, and shows in My
//               Today, ACC Day Close, the A-06 report, Account
//               Transactions and Account Heads — same value.
import { useEffect, useState } from "react";
import { apiGet, apiPost } from "@/lib/client";
import { formatPaisa, rupeesToPaisa } from "@/lib/money";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import {
  DialogCloseButton,
  ErrorBox,
  Field,
  btnCls,
  btnGhostCls,
  inputCls,
  useEscapeClose,
} from "../../components/ui";
import AddExpenseModal, {
  type ExpenseBankOption,
  type ExpenseHeadOption,
} from "../expenses/AddExpenseModal";

function todayKarachi(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export type TillMoneyMode = "expense" | "receiving" | "owner_out";

export default function TillMoneyPopup({
  mode,
  branchId,
  branchName,
  counterNo,
  onClose,
  onSaved,
}: {
  mode: TillMoneyMode;
  branchId: string;
  branchName: string;
  counterNo: number;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  if (mode === "expense") {
    return (
      <TillExpensePopup
        branchId={branchId}
        branchName={branchName}
        onClose={onClose}
        onSaved={onSaved}
      />
    );
  }
  return (
    <ReceivingPopup
      direction={mode}
      branchId={branchId}
      branchName={branchName}
      counterNo={counterNo}
      onClose={onClose}
      onSaved={onSaved}
    />
  );
}

function TillExpensePopup({
  branchId,
  branchName,
  onClose,
  onSaved,
}: {
  branchId: string;
  branchName: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [options, setOptions] = useState<{
    expense_heads: ExpenseHeadOption[];
    banks: ExpenseBankOption[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEscapeClose(true, onClose);

  useEffect(() => {
    let live = true;
    apiGet<{ expense_heads: ExpenseHeadOption[]; banks: ExpenseBankOption[] }>(
      "/api/retail/expenses?options=1",
    )
      .then((d) => {
        if (live) setOptions(d);
      })
      .catch((e) => {
        if (live) setError((e as Error).message);
      });
    return () => {
      live = false;
    };
  }, []);

  if (!options) {
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        role="dialog"
        aria-modal="true"
        aria-label="Add Expense"
        onClick={onClose}
      >
        <div
          className="w-full max-w-[560px] rounded-2xl border border-line bg-panel p-6 shadow-2xl"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="mb-1 flex items-center justify-between">
            <h2 className="text-xl font-bold text-ink">Add Expense</h2>
            <DialogCloseButton onClose={onClose} />
          </div>
          <ErrorBox error={error} onDismiss={() => setError(null)} />
          {!error && <p className="text-sm text-muted">Loading expense heads…</p>}
        </div>
      </div>
    );
  }

  return (
    <AddExpenseModal
      heads={options.expense_heads ?? []}
      banks={options.banks ?? []}
      branches={[{ id: branchId, name: branchName }]}
      onClose={onClose}
      onSaved={() =>
        onSaved(
          "Expense saved — a Cash expense reduces today's expected cash in My Today and Day Close.",
        )
      }
    />
  );
}

function ReceivingPopup({
  direction,
  branchId,
  branchName,
  counterNo,
  onClose,
  onSaved,
}: {
  direction: "receiving" | "owner_out";
  branchId: string;
  branchName: string;
  counterNo: number;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const isOut = direction === "owner_out";
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [party, setParty] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // (225, owner Dec 10 ~03:45) Receiving type — kis cheez ki
  // receiving hai, select karna lazmi hai (Expense head jaisi
  // sense). Capital Account pehle, phir income heads; naya type
  // yahin se banta hai aur agli dafa dropdown mein khud aata hai.
  const [heads, setHeads] = useState<
    { id: string; code: string; name: string; label: string }[]
  >([]);
  const [headId, setHeadId] = useState("");
  const [newHead, setNewHead] = useState("");
  useEscapeClose(true, onClose);

  useEffect(() => {
    if (isOut) return;
    let live = true;
    apiGet<{ receiving_heads: { id: string; code: string; name: string; label: string }[] }>(
      "/api/retail/cash/movements?options=receiving",
    )
      .then((d) => {
        if (!live) return;
        const list = d.receiving_heads ?? [];
        setHeads(list);
        const other = list.find((h) => h.code === "4040");
        setHeadId((prev) => prev || other?.id || list[0]?.id || "");
      })
      .catch((e) => {
        if (live) setError((e as Error).message);
      });
    return () => {
      live = false;
    };
  }, [isOut]);

  const amountPaisa = rupeesToPaisa(amount);
  const typeName =
    newHead.trim() ||
    heads.find((h) => h.id === headId)?.label ||
    "Other Income";
  const isCapital =
    !isOut && heads.find((h) => h.id === headId)?.code === "3000";
  const complete =
    amountPaisa !== null &&
    amountPaisa > 0 &&
    (isOut
      ? party.trim() !== ""
      : (headId !== "" || newHead.trim() !== "") &&
        (!isCapital || party.trim() !== ""));

  const save = async () => {
    if (!complete || busy || amountPaisa === null) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiPost<{ expectedDrawerPaisa: number }>(
        "/api/retail/cash/movements",
        {
          kind: isOut ? "owner_cash_out" : "receiving",
          businessDate: todayKarachi(),
          counterNo,
          branchId,
          amountPaisa,
          note: note.trim() || undefined,
          partyName: party.trim() || undefined,
          ...(isOut
            ? {}
            : newHead.trim()
              ? { newHeadName: newHead.trim() }
              : { accountHeadId: headId }),
        },
      );
      onSaved(
        isOut
          ? `Cash Withdrawal saved — ${formatPaisa(amountPaisa)} taken by ${party.trim()} from the drawer. Expected cash is now ${formatPaisa(res.expectedDrawerPaisa)} (see My Today).`
          : `Receiving saved — ${typeName}${party.trim() ? ` from ${party.trim()}` : ""} ${formatPaisa(amountPaisa)} added to the drawer. Expected cash is now ${formatPaisa(res.expectedDrawerPaisa)} (see My Today).`,
      );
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
      aria-label={isOut ? "Cash Withdrawal" : "Add Receiving"}
      onClick={onClose}
    >
      <div
        className="max-h-[92vh] w-full max-w-[520px] overflow-y-auto rounded-2xl border border-line bg-panel p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-1 flex items-center justify-between">
          <h2 className="text-xl font-bold text-ink">{isOut ? "Cash Withdrawal" : "Add Receiving"}</h2>
          <DialogCloseButton onClose={onClose} />
        </div>
        <p className="mb-5 text-sm text-muted">
          {isOut
            ? "Cash Withdrawal — owner takes cash from this counter into his own pocket. It reduces today's expected cash in My Today, Day Close and ACC Day Close, and the owner account (Owner's Equity) shows the taking in Account Transactions."
            : "Cash received at this counter without a bill or khata — for example owner cash in or a misc receiving. It increases today's expected cash in My Today, Day Close and ACC Day Close, and is recorded in Account Transactions and the Expense / Receiving report (A-06)."}{" "}
          Branch: {branchName} · Counter {counterNo}.
        </p>
        <ErrorBox error={error} onDismiss={() => setError(null)} />
        <form
          onKeyDown={handleEnterToNextField}
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {!isOut && (
            <>
              <Field label="Receiving type *">
                <select
                  className={inputCls}
                  value={newHead.trim() ? "" : headId}
                  onChange={(e) => {
                    setHeadId(e.target.value);
                    setNewHead("");
                  }}
                  aria-label="Receiving type"
                  autoFocus
                >
                  {heads.length === 0 && <option value="">Loading types…</option>}
                  {heads.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Or make a new type">
                <input
                  className={inputCls}
                  value={newHead}
                  onChange={(e) => setNewHead(e.target.value)}
                  placeholder="New type — e.g. Scrap Sale, Rent Received"
                  maxLength={80}
                  aria-label="New receiving type"
                />
              </Field>
            </>
          )}
          <Field label={isOut ? "Taken by *" : isCapital ? "Received from * (Capital Account — who gave the money)" : "Received from"}>
            <input
              className={inputCls}
              value={party}
              onChange={(e) => setParty(e.target.value)}
              placeholder={isOut ? "Who took the cash" : "Who gave the cash (optional)"}
              maxLength={120}
              autoFocus={isOut}
              aria-label={isOut ? "Taken by" : "Received from"}
            />
          </Field>
          <Field label="Note (optional)">
            <input
              className={inputCls}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Any detail (optional)"
              maxLength={300}
              aria-label="Note"
            />
          </Field>
          <Field label="Amount (Rs) *">
            <input
              className={inputCls}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0"
              inputMode="decimal"
              aria-label="Receiving amount in rupees"
            />
          </Field>
          <div className="flex gap-2 pt-1">
            <button
              type="submit"
              className={`${btnCls} min-h-[44px] flex-1`}
              disabled={!complete || busy}
            >
              {busy ? "Saving…" : isOut ? "Save Cash Withdrawal" : "Save Receiving"}
            </button>
            <button
              type="button"
              className={`${btnGhostCls} min-h-[44px]`}
              onClick={onClose}
            >
              Cancel
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
