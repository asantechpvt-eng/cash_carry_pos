// Bank picker (Candela C6, 175) — the bank master (retail_banks)
// as a dropdown + "+ New" popup, shared by the checkout modal
// (card / bank-transfer tender, and split legs) and the cash
// movements form (bank deposits). The picker never talks to the API
// itself: the parent owns the list and the create call
// (POST /api/retail/banks), so every picker agrees about which
// banks exist. Mirrors the C5 SalespersonPicker.
"use client";

import { useRef, useState } from "react";

export interface BankOption {
  id: string;
  name: string;
  account_no: string | null;
  is_active: boolean;
  /** (218) The separate Card Bank — card money lands here. */
  is_card_bank?: boolean;
}

export function BankPicker(props: {
  banks: BankOption[];
  /** Selected bank id, null = none picked (unassigned). */
  value: string | null;
  onChange: (id: string | null) => void;
  /** Create a bank; resolves to the created row (selected
   *  immediately) or null when creation failed (the parent shows
   *  the error). */
  onCreate: (name: string, accountNo: string) => Promise<BankOption | null>;
  disabled?: boolean;
}) {
  const [adding, setAdding] = useState(false);
  // (Dec 6) Enter in the name field moves to the account field;
  // Enter there adds the bank, as before.
  const accountRef = useRef<HTMLInputElement>(null);
  const [newName, setNewName] = useState("");
  const [newAccountNo, setNewAccountNo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submitAdd = async () => {
    if (newName.trim() === "") return;
    setBusy(true);
    setError(null);
    const created = await props.onCreate(newName.trim(), newAccountNo.trim());
    setBusy(false);
    if (!created) {
      setError("Could not add the bank. Try again.");
      return;
    }
    setAdding(false);
    setNewName("");
    setNewAccountNo("");
    props.onChange(created.id);
  };

  return (
    <span className="relative inline-flex min-w-0 items-center gap-1.5">
      <select
        className="mt-1 w-full rounded-xl border border-line bg-inset px-2 py-1.5 text-xs text-ink outline-none"
        value={props.value ?? ""}
        disabled={props.disabled}
        onChange={(e) => props.onChange(e.target.value === "" ? null : e.target.value)}
        aria-label="Bank"
        title="Bank this payment goes to"
      >
        <option value="">— No bank —</option>
        {props.banks
          .filter((b) => b.is_active)
          .map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
              {b.account_no ? ` (${b.account_no})` : ""}
            </option>
          ))}
      </select>
      <button
        type="button"
        className="mt-1 shrink-0 font-semibold text-muted underline-offset-2 hover:text-ink hover:underline"
        onClick={() => {
          setAdding((v) => !v);
          setError(null);
        }}
        title="Add a new bank"
      >
        + New
      </button>
      {adding && (
        <span className="absolute left-0 top-full z-30 mt-1 w-[240px] rounded-xl border border-line bg-panel p-3 shadow-xl">
          <span className="block text-xs font-bold text-ink">New bank</span>
          <input
            className="mt-2 w-full rounded-lg border border-line bg-inset px-2 py-1 text-xs text-ink outline-none"
            type="text"
            placeholder="Bank name (e.g. HBL)"
            maxLength={120}
            autoFocus
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                accountRef.current?.focus();
                accountRef.current?.select();
              }
            }}
            aria-label="New bank name"
          />
          <input
            ref={accountRef}
            className="mt-2 w-full rounded-lg border border-line bg-inset px-2 py-1 text-xs text-ink outline-none"
            type="text"
            placeholder="Account no. (optional)"
            maxLength={60}
            value={newAccountNo}
            onChange={(e) => setNewAccountNo(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void submitAdd();
              }
            }}
            aria-label="New bank account number"
          />
          {error && (
            <span className="mt-1 block text-xs font-semibold text-red-300">{error}</span>
          )}
          <span className="mt-2 flex gap-2">
            <button
              type="button"
              className="rounded-lg bg-grad-primary px-3 py-1.5 text-xs font-bold text-white"
              disabled={busy || newName.trim() === ""}
              onClick={() => void submitAdd()}
            >
              {busy ? "Adding…" : "Add"}
            </button>
            <button
              type="button"
              className="rounded-lg border border-line px-3 py-1.5 text-xs font-semibold text-ink"
              onClick={() => setAdding(false)}
            >
              Cancel
            </button>
          </span>
        </span>
      )}
    </span>
  );
}
