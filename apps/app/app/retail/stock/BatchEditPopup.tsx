"use client";

// Batch Edit popup (owner Dec 7, 2026) — the "Edit" action on a
// batch row of the Stock screen: every field of the batch is
// editable in the popup, nothing hardcoded.
//
// Cost, expiry and bin are metadata edits on the batch itself
// (PATCH /api/retail/stock/batches, audit-logged with before /
// after values). Repricing revalues the whole pile on hand at
// the new cost; a changed expiry moves the batch in the FEFO
// order; clearing the expiry leaves the batch with no expiry.
//
// Quantity is NOT edited the same way: changing the quantity on
// hand is a stock movement, so it goes through the adjustment
// ledger (POST /api/retail/stock/adjustments) with a reason and
// a note — the same audit trail as Adjust Stock. The popup runs
// the metadata edit first, then the adjustment; if the second
// fails after the first saved, the error says so plainly instead
// of hiding a half-saved edit.

import { useState } from "react";
import { apiPost } from "@/lib/client";
import { formatPaisa, paisaToRupeesInput, rupeesToPaisa } from "@/lib/money";
import { ADJUSTMENT_REASON_LABELS } from "@/lib/retail-stock-counts";
import { handleEnterToNextField } from "@/lib/enter-next-field";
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

export interface BatchEditBatch {
  id: string;
  batch_no: string;
  expiry_date: string | null;
  qty_on_hand: string | number;
  cost_paisa: number;
  bin_code?: string | null;
}

const QTY_REASONS = ["correction", "damage", "expiry", "theft", "production_wastage", "other"] as const;

function roundQty3(qty: number): number {
  return Math.round(qty * 1000) / 1000;
}

export default function BatchEditPopup({
  batch,
  productId,
  productName,
  baseUnit,
  onClose,
  onSaved,
}: {
  batch: BatchEditBatch;
  productId: string;
  productName: string;
  baseUnit: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  useEscapeClose(true, onClose);
  const oldQty = Number(batch.qty_on_hand);
  const [qtyStr, setQtyStr] = useState(String(Number.isInteger(oldQty) ? oldQty : Math.round(oldQty * 1000) / 1000));
  const [costRs, setCostRs] = useState(paisaToRupeesInput(batch.cost_paisa));
  const [expiryDate, setExpiryDate] = useState(batch.expiry_date ?? "");
  const [bin, setBin] = useState(batch.bin_code ?? "");
  const [reasonCode, setReasonCode] = useState<string>("correction");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [savedNote, setSavedNote] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const newQty = Number(qtyStr);
    if (!Number.isFinite(newQty) || newQty < 0 || Math.abs(newQty * 1000 - Math.round(newQty * 1000)) > 1e-6) {
      setError("Quantity must be 0 or above (up to 3 decimals).");
      return;
    }
    const newCost = rupeesToPaisa(costRs);
    if (newCost === null) {
      setError("Cost must be a valid amount.");
      return;
    }
    const today = new Date().toISOString().slice(0, 10);
    if (expiryDate !== "" && expiryDate < today) {
      setError("Expiry Date must be today or later — an expired batch cannot be set.");
      return;
    }
    const qtyDelta = roundQty3(newQty - oldQty);
    // Only changed fields travel to the API, so the audit log
    // records real changes and nothing else.
    const patchBody: Record<string, unknown> = { batchId: batch.id };
    if (newCost !== batch.cost_paisa) patchBody.costPaisa = newCost;
    if (expiryDate !== (batch.expiry_date ?? "")) patchBody.expiryDate = expiryDate === "" ? null : expiryDate;
    if (bin.trim() !== (batch.bin_code ?? "")) patchBody.binCode = bin.trim();
    const detailsChanged = Object.keys(patchBody).length > 1;
    if (qtyDelta === 0 && !detailsChanged) {
      setError("Nothing to change.");
      return;
    }
    if (qtyDelta !== 0 && !reasonCode) {
      setError("Pick a reason for the quantity change.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // Metadata first: if this fails, nothing has changed yet.
      if (detailsChanged) {
        const res = await fetch("/api/retail/stock/batches", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(patchBody),
        });
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) throw new Error(data.error ?? "The batch could not be updated.");
      }
      // Quantity is a stock movement: adjustment ledger, reasoned.
      if (qtyDelta !== 0) {
        try {
          await apiPost("/api/retail/stock/adjustments", {
            productId,
            batchId: batch.id,
            qtyDelta,
            reasonCode,
            note: note.trim() || null,
          });
        } catch (err) {
          throw new Error(
            detailsChanged
              ? `Cost / expiry / bin saved, but the quantity could not be adjusted: ${err instanceof Error ? err.message : "adjustment failed"}`
              : err instanceof Error ? err.message : "Quantity could not be adjusted.",
          );
        }
      }
      setSavedNote(
        `Batch ${batch.batch_no} updated` +
          (qtyDelta !== 0 ? ` — quantity ${oldQty} → ${newQty} ${baseUnit} (${qtyDelta > 0 ? "+" : ""}${qtyDelta}, ${ADJUSTMENT_REASON_LABELS[reasonCode as keyof typeof ADJUSTMENT_REASON_LABELS]})` : "") +
          ".",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "The batch could not be updated.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-3 sm:p-4 am-overlay" role="dialog" aria-modal="true" aria-label={`Edit batch ${batch.batch_no}`}>
      <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-xl bg-panel p-5 shadow-xl sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-semibold tracking-tight text-ink">Edit Batch — {batch.batch_no}</h3>
            <p className="mt-0.5 text-sm text-muted">
              {productName} · on hand {formatPaisa(batch.cost_paisa)} / {baseUnit} · received stock
              is corrected here, never silently rewritten.
            </p>
          </div>
          <DialogCloseButton onClose={onClose} label="Close batch edit" />
        </div>

        {savedNote ? (
          <div className="mt-4 space-y-4">
            <p className="text-sm">{savedNote}</p>
            <div className="flex gap-2">
              <button type="button" className={btnCls} onClick={() => { onSaved(); onClose(); }}>
                Back to Stock
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={save} onKeyDown={handleEnterToNextField} className="mt-4 space-y-3">
            <ErrorBox error={error} onDismiss={() => setError(null)} />
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={`Quantity on hand (${baseUnit})`} hint="A change is recorded as a stock adjustment with a reason.">
                <input className={inputCls} inputMode="decimal" value={qtyStr} onChange={(e) => setQtyStr(e.target.value)} aria-label="Quantity on hand" />
              </Field>
              <Field label="Cost Rs (per unit)">
                <input className={inputCls} inputMode="decimal" value={costRs} onChange={(e) => setCostRs(e.target.value)} aria-label="Cost per unit" />
              </Field>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Expiry date" hint="Blank clears the expiry — a batch with no expiry is fine.">
                <input className={inputCls} type="date" value={expiryDate} onChange={(e) => setExpiryDate(e.target.value)} aria-label="Expiry date" />
              </Field>
              <Field label="Bin">
                <input className={inputCls} value={bin} onChange={(e) => setBin(e.target.value)} placeholder="Bin" aria-label="Bin code" />
              </Field>
            </div>
            <Field label="Reason (for a quantity change)">
              <select className={selectCls} value={reasonCode} onChange={(e) => setReasonCode(e.target.value)} aria-label="Reason for quantity change">
                {QTY_REASONS.map((code) => (
                  <option key={code} value={code}>
                    {ADJUSTMENT_REASON_LABELS[code]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Note (optional)">
              <input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. recount found 2 extra" />
            </Field>
            <div className="flex gap-2 pt-1">
              <button type="submit" disabled={busy} className={`${btnCls} min-h-11 flex-1`}>
                {busy ? "Saving…" : "Save batch"}
              </button>
              <button type="button" onClick={onClose} className={`${btnGhostCls} min-h-11`}>
                Cancel
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
