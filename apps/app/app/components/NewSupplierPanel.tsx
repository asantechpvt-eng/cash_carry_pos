"use client";

// Inline supplier create — the ONE "+ New supplier…" panel shared
// by every supplier dropdown (owner orders: Direct Purchase +
// Quick Purchase, Oct 22, 2026; the ingredient form's "Usual
// vendor", Oct 23, 2026). Picking "+ New supplier…" in a dropdown
// opens this panel right there: name (required) + phone
// (optional), POSTed to the existing POST /api/inventory/suppliers
// — create-only; no edit or delete rights ride along with it.
//
// The host form is never reset by this panel: on success the host
// appends the new supplier to its dropdown and selects it; on
// cancel nothing was created and the host's current selection
// stands. Errors render inside the panel, next to the fields that
// caused them — never as a side effect on the host form (creating
// a supplier does NOT save the ingredient / purchase behind it).
//
// The panel owns its field state and unmounts when closed, so a
// cancelled attempt leaves no half-typed values behind — the same
// behaviour the two original copies had.

import { useState } from "react";
import { Field, btnCls, btnGhostCls, inputCls } from "./ui";
import { apiPost, type SupplierRow } from "@/lib/client";

export function NewSupplierPanel({
  layout = "stacked",
  className = "",
  buttonCls = "min-h-11",
  onCreated,
  onCancel,
}: {
  /** "grid" = name / phone / buttons side by side on wide screens
   *  (Direct Purchase, the ingredient form); "stacked" = one
   *  column (the Quick Purchase dialog). */
  layout?: "grid" | "stacked";
  className?: string;
  /** Extra classes for the action buttons — hosts keep their own
   *  touch sizing (Direct Purchase passes its TOUCH helper). */
  buttonCls?: string;
  onCreated: (supplier: SupplierRow) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    const trimmed = name.trim();
    if (!trimmed) return setError("Supplier name is required");
    setBusy(true);
    setError(null);
    try {
      const d = await apiPost<{ supplier: SupplierRow }>(
        "/api/inventory/suppliers",
        { name: trimmed, phone: phone.trim() || undefined },
      );
      onCreated(d.supplier);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to add the supplier");
    } finally {
      setBusy(false);
    }
  }

  /* Enter inside the panel means "add the supplier" — hosts may
   * render the panel inside their own <form> (the ingredient form
   * does), where a bare Enter would otherwise submit the HOST form
   * and save an ingredient the user was not finished with. */
  const onEnter = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void create();
    }
  };

  const fields = (
    <>
      <Field label="Name (required)">
        <input
          className={inputCls}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={onEnter}
          placeholder="Supplier name"
        />
      </Field>
      <Field label="Phone (optional)">
        <input
          className={inputCls}
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          onKeyDown={onEnter}
          placeholder="Phone number"
        />
      </Field>
      <div className="flex gap-2">
        <button
          type="button"
          className={`${btnCls} ${buttonCls}`}
          disabled={busy}
          onClick={() => void create()}
        >
          {busy ? "Adding…" : "Add supplier"}
        </button>
        <button
          type="button"
          className={`${btnGhostCls} ${buttonCls}`}
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </>
  );

  return (
    <div className={`rounded-xl border border-line bg-inset/40 p-3 ${className}`}>
      <p className="text-sm font-semibold text-ink">New supplier</p>
      {layout === "grid" ? (
        <div className="mt-2 grid items-end gap-3 sm:grid-cols-3">{fields}</div>
      ) : (
        <div className="mt-2 space-y-2">{fields}</div>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm text-rose-300">
          {error}
        </p>
      )}
    </div>
  );
}
