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
import { costChangeSummary } from "@/lib/retail-price-confirm";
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
  /** Manufacturing date (owner Dec 12, 2026 sticker MFG) —
   *  optional: older callers may pass a batch without it. */
  mfg_date?: string | null;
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
  const oldQty = Number(batch.qty_on_hand);
  const [qtyStr, setQtyStr] = useState(String(Number.isInteger(oldQty) ? oldQty : Math.round(oldQty * 1000) / 1000));
  const [costRs, setCostRs] = useState(paisaToRupeesInput(batch.cost_paisa));
  const [expiryDate, setExpiryDate] = useState(batch.expiry_date ?? "");
  // MFG (owner Dec 12, 2026): slice(0, 10) in case an older caller
  // hands over a full ISO timestamp instead of a YYYY-MM-DD date.
  const [mfgDate, setMfgDate] = useState(String(batch.mfg_date ?? "").slice(0, 10));
  const [bin, setBin] = useState(batch.bin_code ?? "");
  const [reasonCode, setReasonCode] = useState<string>("correction");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [savedNote, setSavedNote] = useState<string | null>(null);
  // (owner Dec 7) A cost change reprices the whole pile on hand,
  // so it never saves silently: when the cost differs, the form
  // first shows a confirmation (old cost → new cost, difference
  // per unit and on the stock on hand) and only saves once the
  // user confirms. Esc / Back returns to the form, nothing saved.
  const [confirmCost, setConfirmCost] = useState<{ oldCost: number; newCost: number } | null>(null);
  useEscapeClose(true, () => {
    if (confirmCost) setConfirmCost(null);
    else onClose();
  });

  async function save(e: React.FormEvent | null, confirmed = false) {
    if (e) e.preventDefault();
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
    if (mfgDate !== "" && mfgDate > today) {
      setError("MFG Date must be today or earlier — a future manufacturing date cannot be set.");
      return;
    }
    if (mfgDate !== "" && expiryDate !== "" && mfgDate > expiryDate) {
      setError("MFG Date must be on or before the Expiry Date.");
      return;
    }
    const qtyDelta = roundQty3(newQty - oldQty);
    // A cost change never saves silently (owner Dec 7): show the
    // confirmation first — old cost → new cost, difference per
    // unit and on the stock on hand — and save only on confirm.
    if (newCost !== batch.cost_paisa && !confirmed) {
      setConfirmCost({ oldCost: batch.cost_paisa, newCost });
      return;
    }
    // Only changed fields travel to the API, so the audit log
    // records real changes and nothing else.
    const patchBody: Record<string, unknown> = { batchId: batch.id };
    if (newCost !== batch.cost_paisa) patchBody.costPaisa = newCost;
    if (expiryDate !== (batch.expiry_date ?? "")) patchBody.expiryDate = expiryDate === "" ? null : expiryDate;
    if (mfgDate !== String(batch.mfg_date ?? "").slice(0, 10)) patchBody.mfgDate = mfgDate === "" ? null : mfgDate;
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
              ? `Cost / expiry / MFG / bin saved, but the quantity could not be adjusted: ${err instanceof Error ? err.message : "adjustment failed"}`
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
          <DialogCloseButton
            onClose={() => {
              if (confirmCost) setConfirmCost(null);
              else onClose();
            }}
            label="Close batch edit"
          />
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
        ) : confirmCost ? (
          <ConfirmCostChange
            batchNo={batch.batch_no}
            productName={productName}
            baseUnit={baseUnit}
            oldCost={confirmCost.oldCost}
            newCost={confirmCost.newCost}
            qtyOnHand={oldQty}
            qtyDelta={roundQty3(Number(qtyStr) - oldQty)}
            busy={busy}
            onConfirm={() => void save(null, true)}
            onBack={() => setConfirmCost(null)}
          />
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
              <Field label="MFG date" hint="Blank clears the MFG — the sticker then shows no MFG.">
                <input className={inputCls} type="date" value={mfgDate} onChange={(e) => setMfgDate(e.target.value)} aria-label="MFG date" />
              </Field>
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

// (owner Dec 7) Cost-change confirmation: the old cost and the new
// cost side by side, the difference per unit, and what the change
// does to the value of the stock on hand — nothing saves until
// "Confirm cost change" is pressed. Qty/bin/expiry changes do not
// get this step; they save straight from the form as before.
function ConfirmCostChange({
  batchNo,
  productName,
  baseUnit,
  oldCost,
  newCost,
  qtyOnHand,
  qtyDelta,
  busy,
  onConfirm,
  onBack,
}: {
  batchNo: string;
  productName: string;
  baseUnit: string;
  oldCost: number;
  newCost: number;
  qtyOnHand: number;
  qtyDelta: number;
  busy: boolean;
  onConfirm: () => void;
  onBack: () => void;
}) {
  const { deltaPaisa: delta, valueDeltaPaisa: valueDelta, direction } = costChangeSummary(oldCost, newCost, qtyOnHand);
  const signed = (paisa: number) =>
    `${paisa > 0 ? "+" : paisa < 0 ? "−" : ""}${formatPaisa(Math.abs(paisa))}`;
  const up = direction === "up";
  return (
    <div className="mt-4 space-y-4">
      <p className="text-sm">
        The cost price of <strong>{productName}</strong> · batch {batchNo} is{" "}
        {up ? "going up" : delta < 0 ? "going down" : "not changing"} — please
        confirm before it changes.
      </p>
      <dl className="space-y-2 rounded-lg border border-line bg-inset/50 p-3 text-sm">
        <div className="flex items-center justify-between gap-2">
          <dt className="text-muted">Cost per unit</dt>
          <dd className="tnum">
            {formatPaisa(oldCost)} → <strong>{formatPaisa(newCost)}</strong>
          </dd>
        </div>
        <div className="flex items-center justify-between gap-2">
          <dt className="text-muted">Change per unit</dt>
          <dd className={`tnum font-semibold ${up ? "text-rose-600" : "text-emerald-600"}`}>
            {signed(delta)} / {baseUnit}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-2">
          <dt className="text-muted">On hand</dt>
          <dd className="tnum">
            {qtyOnHand} {baseUnit}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-2">
          <dt className="text-muted">Stock value change</dt>
          <dd className={`tnum font-semibold ${valueDelta > 0 ? "text-rose-600" : valueDelta < 0 ? "text-emerald-600" : ""}`}>
            {signed(valueDelta)}
          </dd>
        </div>
        {qtyDelta !== 0 && (
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted">Quantity also changes</dt>
            <dd className="tnum">
              {qtyOnHand} → {qtyOnHand + qtyDelta} {baseUnit} (recorded as an adjustment)
            </dd>
          </div>
        )}
      </dl>
      <p className="text-sm text-muted">
        Repricing revalues the whole pile on hand at the new cost.
      </p>
      <div className="flex gap-2">
        <button type="button" autoFocus disabled={busy} onClick={onConfirm} className={`${btnCls} min-h-11 flex-1`}>
          {busy ? "Saving…" : "Confirm cost change"}
        </button>
        <button type="button" onClick={onBack} className={`${btnGhostCls} min-h-11`}>
          Back
        </button>
      </div>
    </div>
  );
}
