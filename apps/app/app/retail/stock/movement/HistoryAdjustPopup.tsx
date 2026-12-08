"use client";

// Item History — Adjust popup (owner Dec 8, 2026: manage an item
// from its history view). One click from the history card opens
// this popup — no page change. Fields, per the action's sense:
//   Batch — which pile the change hits (only batches on hand);
//   Quantity change — SIGNED (+5 adds, −3 removes; the new on-hand
//     can never go below 0, checked here and by the server);
//   Reason — required, from the adjustment ledger's reasons;
//   Note — optional, rides the audit trail.
// POST /api/retail/stock/adjustments (owner/supervisor only on
// the server). Saving reloads the history, so the figures update
// at once. Esc / × closes (the shared popup rule).

import { useState } from "react";
import { apiPost } from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import { ADJUSTMENT_REASON_LABELS } from "@/lib/retail-stock-counts";
import type { HistoryBatch } from "@/lib/retail-stock";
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
} from "../../../components/ui";

const QTY_REASONS = [
  "correction",
  "damage",
  "expiry",
  "theft",
  "production_wastage",
  "other",
] as const;

export default function HistoryAdjustPopup({
  productId,
  productName,
  baseUnit,
  batches,
  initialBatchId,
  onClose,
  onSaved,
}: {
  productId: string;
  productName: string;
  baseUnit: string;
  batches: HistoryBatch[];
  initialBatchId?: string | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  useEscapeClose(true, onClose);
  const [batchId, setBatchId] = useState(
    initialBatchId ?? batches[0]?.id ?? "",
  );
  const batch = batches.find((b) => b.id === batchId) ?? null;
  const [deltaStr, setDeltaStr] = useState("");
  const [reasonCode, setReasonCode] = useState<string>("correction");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [savedNote, setSavedNote] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!batch) {
      setError("Choose a batch first.");
      return;
    }
    const delta = Number(deltaStr);
    if (!Number.isFinite(delta) || delta === 0 || Math.abs(delta * 1000 - Math.round(delta * 1000)) > 1e-6) {
      setError("Quantity change must be a non-zero number (up to 3 decimals) — +5 to add, −3 to remove.");
      return;
    }
    const newQty = Math.round((batch.qty_on_hand + delta) * 1000) / 1000;
    if (newQty < 0) {
      setError(
        `That would take batch ${batch.batch_no} below 0 — only ${batch.qty_on_hand} ${baseUnit} on hand.`,
      );
      return;
    }
    if (!reasonCode) {
      setError("Pick a reason for the adjustment.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiPost("/api/retail/stock/adjustments", {
        productId,
        batchId: batch.id,
        qtyDelta: delta,
        reasonCode,
        note: note.trim() || null,
      });
      setSavedNote(
        `Stock adjusted — batch ${batch.batch_no}: ${batch.qty_on_hand} → ${newQty} ${baseUnit} (${delta > 0 ? "+" : ""}${delta}, ${ADJUSTMENT_REASON_LABELS[reasonCode as keyof typeof ADJUSTMENT_REASON_LABELS]}).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "The adjustment could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-3 sm:p-4 am-overlay" role="dialog" aria-modal="true" aria-label={`Adjust stock of ${productName}`}>
      <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-xl bg-panel p-5 shadow-xl sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-semibold tracking-tight text-ink">Adjust Stock — {productName}</h3>
            <p className="mt-0.5 text-sm text-muted">
              A signed change, recorded in the adjustment ledger with a reason.
            </p>
          </div>
          <DialogCloseButton onClose={onClose} label="Close adjust stock" />
        </div>

        {savedNote ? (
          <div className="mt-4 space-y-4">
            <p className="text-sm">{savedNote}</p>
            <div className="flex gap-2">
              <button type="button" className={btnCls} onClick={() => { onSaved(); onClose(); }}>
                Back to history
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={save} onKeyDown={handleEnterToNextField} className="mt-4 space-y-3">
            <ErrorBox error={error} onDismiss={() => setError(null)} />
            <Field label="Batch">
              <select className={selectCls} value={batchId} onChange={(e) => setBatchId(e.target.value)} aria-label="Batch">
                {batches.map((b) => (
                  <option key={b.id} value={b.id}>
                    Batch {b.batch_no} — {b.qty_on_hand} {baseUnit} on hand · {formatPaisa(b.cost_paisa)} / {baseUnit}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={`Quantity change (${baseUnit})`} hint="Type +5 to add stock, −3 to remove it. The batch can never go below 0.">
              <input className={inputCls} inputMode="decimal" value={deltaStr} onChange={(e) => setDeltaStr(e.target.value)} placeholder="+5 or −3" aria-label="Quantity change" />
            </Field>
            {batch && deltaStr !== "" && Number.isFinite(Number(deltaStr)) && (
              <p className="text-sm text-muted" aria-label="New quantity preview">
                New on hand: {Math.round((batch.qty_on_hand + Number(deltaStr)) * 1000) / 1000} {baseUnit}
                {batch.qty_on_hand + Number(deltaStr) < 0 ? " — below 0, not allowed." : ""}
              </p>
            )}
            <Field label="Reason (required)">
              <select className={selectCls} value={reasonCode} onChange={(e) => setReasonCode(e.target.value)} aria-label="Reason for adjustment">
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
                {busy ? "Saving…" : "Save adjustment"}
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
