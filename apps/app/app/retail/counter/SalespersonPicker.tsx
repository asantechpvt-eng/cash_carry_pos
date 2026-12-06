// Salesperson picker (Candela C5, 173; SP Code 188) — the
// salesperson master (retail_salespersons) as a dropdown + "+ New"
// popup, shared by the Classic header strip and the checkout modal
// (one CounterApp state: salespersonId + salespersonName). The
// picker never talks to the API itself: the parent owns the list
// and the create call (POST /api/retail/salespersons), so the two
// pickers can never disagree about who exists.
"use client";

import { useRef, useState } from "react";

export interface SalespersonOption {
  id: string;
  name: string;
  /** (188, Candela D3/I3) The SP Code — shown beside the name and
   *  on the printed slip's lines. Null = no code set. */
  code: string | null;
  phone: string | null;
  is_active: boolean;
}

/** (188) "SP1 — Bilal" when a code is set, else the plain name. */
export function salespersonLabel(s: SalespersonOption): string {
  return s.code ? `${s.code} — ${s.name}` : s.name;
}

export function SalespersonPicker(props: {
  salespersons: SalespersonOption[];
  /** Selected salesperson id, null = none on the bill. */
  value: string | null;
  onChange: (id: string | null) => void;
  /** Create a salesperson; resolves to the created row (selected
   *  immediately) or null when creation failed (the parent shows
   *  the error). */
  onCreate: (name: string, phone: string, code: string) => Promise<SalespersonOption | null>;
  /** Compact header-strip styling vs the modal's full-width label. */
  compact?: boolean;
  disabled?: boolean;
}) {
  const [adding, setAdding] = useState(false);
  // (Dec 6) Enter walks name -> code -> phone; Enter on the
  // phone field adds the salesperson, as before.
  const codeRef = useRef<HTMLInputElement>(null);
  const phoneRef = useRef<HTMLInputElement>(null);
  const [newName, setNewName] = useState("");
  const [newCode, setNewCode] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submitAdd = async () => {
    if (newName.trim() === "") return;
    setBusy(true);
    setError(null);
    const created = await props.onCreate(newName.trim(), newPhone.trim(), newCode.trim());
    setBusy(false);
    if (!created) {
      setError("Could not add the salesperson. Try again.");
      return;
    }
    setAdding(false);
    setNewName("");
    setNewCode("");
    setNewPhone("");
    props.onChange(created.id);
  };

  return (
    <span className="relative inline-flex min-w-0 items-center gap-1.5">
      <select
        className={
          props.compact
            ? "h-6 max-w-[100px] truncate rounded-lg border border-line bg-panel px-1 text-xs font-semibold text-ink outline-none"
            : "mt-1 w-full rounded-xl border border-line bg-inset px-2 py-1.5 text-xs text-ink outline-none"
        }
        value={props.value ?? ""}
        disabled={props.disabled}
        onChange={(e) => props.onChange(e.target.value === "" ? null : e.target.value)}
        aria-label="Salesperson"
        title="Salesperson serving this customer"
      >
        <option value="">—</option>
        {props.salespersons
          .filter((s) => s.is_active)
          .map((s) => (
            <option key={s.id} value={s.id}>
              {salespersonLabel(s)}
            </option>
          ))}
      </select>
      <button
        type="button"
        className="shrink-0 font-semibold text-muted underline-offset-2 hover:text-ink hover:underline"
        onClick={() => {
          setAdding((v) => !v);
          setError(null);
        }}
        title="Add a new salesperson"
      >
        + New
      </button>
      {adding && (
        <span className="absolute left-0 top-full z-30 mt-1 w-[240px] rounded-xl border border-line bg-panel p-3 shadow-xl">
          <span className="block text-xs font-bold text-ink">New salesperson</span>
          <input
            className="mt-2 w-full rounded-lg border border-line bg-inset px-2 py-1 text-xs text-ink outline-none"
            type="text"
            placeholder="Name"
            maxLength={120}
            autoFocus
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                codeRef.current?.focus();
                codeRef.current?.select();
              }
            }}
            aria-label="New salesperson name"
          />
          <input
            ref={codeRef}
            className="mt-2 w-full rounded-lg border border-line bg-inset px-2 py-1 text-xs text-ink outline-none"
            type="text"
            placeholder="SP Code (optional) — e.g. SP1"
            maxLength={20}
            value={newCode}
            onChange={(e) => setNewCode(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                phoneRef.current?.focus();
                phoneRef.current?.select();
              }
            }}
            aria-label="New salesperson code"
          />
          <input
            ref={phoneRef}
            className="mt-2 w-full rounded-lg border border-line bg-inset px-2 py-1 text-xs text-ink outline-none"
            type="tel"
            placeholder="Phone (optional)"
            maxLength={30}
            value={newPhone}
            onChange={(e) => setNewPhone(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void submitAdd();
              }
            }}
            aria-label="New salesperson phone"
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
