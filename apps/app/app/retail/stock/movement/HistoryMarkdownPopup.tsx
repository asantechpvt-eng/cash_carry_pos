"use client";

// Item History — Markdown popup (owner Dec 8, 2026: manage an
// item from its history view). One click from the history card
// opens this popup — no page change. Fields, per the action's
// sense:
//   Batch — which pile gets the markdown (current % shown);
//   Markdown % — a whole percent 0–100; 0 clears the markdown.
// POST /api/retail/stock/markdown. Saving reloads the history,
// so the batch row shows the new %. Esc / × closes.

import { useState } from "react";
import { apiPost } from "@/lib/client";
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

export default function HistoryMarkdownPopup({
  productName,
  baseUnit,
  batches,
  initialBatchId,
  onClose,
  onSaved,
}: {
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
  const [pctStr, setPctStr] = useState(
    batch?.markdown_percent != null ? String(batch.markdown_percent) : "",
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [savedNote, setSavedNote] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!batch) {
      setError("Choose a batch first.");
      return;
    }
    const pct = pctStr.trim() === "" ? 0 : Number(pctStr);
    if (!Number.isInteger(pct) || pct < 0 || pct > 100) {
      setError("Markdown must be a whole percent between 0 and 100 (0 clears it).");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiPost("/api/retail/stock/markdown", {
        batchId: batch.id,
        percent: pct === 0 ? null : pct,
      });
      setSavedNote(
        pct === 0
          ? `Markdown cleared on batch ${batch.batch_no} — it sells at full price again.`
          : `Markdown ${pct}% set on batch ${batch.batch_no} — it now sells ${pct}% below its marked price.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "The markdown could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-3 sm:p-4 am-overlay" role="dialog" aria-modal="true" aria-label={`Markdown ${productName}`}>
      <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-xl bg-panel p-5 shadow-xl sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-semibold tracking-tight text-ink">Markdown — {productName}</h3>
            <p className="mt-0.5 text-sm text-muted">
              Cut the price on a batch that needs to move — near expiry, slow stock.
            </p>
          </div>
          <DialogCloseButton onClose={onClose} label="Close markdown" />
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
              <select
                className={selectCls}
                value={batchId}
                onChange={(e) => {
                  setBatchId(e.target.value);
                  const b = batches.find((x) => x.id === e.target.value);
                  setPctStr(b?.markdown_percent != null ? String(b.markdown_percent) : "");
                }}
                aria-label="Batch"
              >
                {batches.map((b) => (
                  <option key={b.id} value={b.id}>
                    Batch {b.batch_no} — {b.qty_on_hand} {baseUnit} on hand · {b.markdown_percent != null ? `${b.markdown_percent}% off now` : "no markdown"}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Markdown %" hint="Whole percent, 0–100. Blank or 0 clears the markdown.">
              <input className={inputCls} inputMode="numeric" value={pctStr} onChange={(e) => setPctStr(e.target.value)} placeholder="e.g. 10" aria-label="Markdown percent" />
            </Field>
            <div className="flex gap-2 pt-1">
              <button type="submit" disabled={busy} className={`${btnCls} min-h-11 flex-1`}>
                {busy ? "Saving…" : "Save markdown"}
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
