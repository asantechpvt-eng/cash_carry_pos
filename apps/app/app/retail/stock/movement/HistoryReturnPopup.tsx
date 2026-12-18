"use client";

// Item History — Return to supplier popup (owner Dec 8, 2026:
// manage an item from its history view). One click from the
// history card opens this popup — no page change. Fields, per
// the action's sense:
//   Batch — which pile goes back (only batches on hand; each
//     option shows its vendor and how much is still returnable);
//   Supplier — read from the batch's receipt, not typed again;
//   Quantity — never more than the batch has on hand, and never
//     more than its GRN line still has returnable (received −
//     already returned; the server caps it too);
//   Reason — required, 1–200 characters (stored on the return
//     since migration 198; older servers simply ignore the field).
// The return is created AND sent at once, so the stock drops and
// the return movement shows immediately. If sending fails after
// the draft was created, the message says so plainly instead of
// hiding a half-saved return. Esc / × closes.

import { useState } from "react";
import { apiPost } from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import {
  findReceiptForBatch,
  returnedQtyByBatch,
  type HistoryBatch,
  type HistoryMovementLike,
  type HistoryReceipt,
} from "@/lib/retail-stock";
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

export interface ReturnableBatch {
  batch: HistoryBatch;
  /** Units of this batch's GRN line still returnable. */
  remaining: number;
  supplierName: string | null;
}

export function returnableBatches(
  batches: HistoryBatch[],
  receipts: HistoryReceipt[],
  movements: HistoryMovementLike[],
): ReturnableBatch[] {
  const returned = returnedQtyByBatch(movements);
  return batches.map((batch) => {
    const receipt = findReceiptForBatch(batch.batch_no, receipts);
    const already = returned.get(batch.batch_no) ?? 0;
    const remaining = receipt
      ? Math.max(0, receipt.qty - already)
      : batch.qty_on_hand;
    return { batch, remaining, supplierName: receipt?.supplier_name ?? null };
  });
}

export default function HistoryReturnPopup({
  productId,
  productName,
  baseUnit,
  batches,
  receipts,
  movements,
  initialBatchId,
  onClose,
  onSaved,
}: {
  productId: string;
  productName: string;
  baseUnit: string;
  batches: HistoryBatch[];
  receipts: HistoryReceipt[];
  movements: HistoryMovementLike[];
  initialBatchId?: string | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  useEscapeClose(true, onClose);
  const options = returnableBatches(batches, receipts, movements);
  const [batchId, setBatchId] = useState(
    initialBatchId ?? options[0]?.batch.id ?? "",
  );
  const picked = options.find((o) => o.batch.id === batchId) ?? null;
  const receipt = picked
    ? findReceiptForBatch(picked.batch.batch_no, receipts)
    : null;
  const maxQty = picked
    ? Math.min(picked.batch.qty_on_hand, picked.remaining)
    : 0;
  const [qtyStr, setQtyStr] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [savedNote, setSavedNote] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!picked) {
      setError("Choose a batch first.");
      return;
    }
    const qty = Number(qtyStr);
    if (!Number.isFinite(qty) || qty <= 0 || Math.abs(qty * 1000 - Math.round(qty * 1000)) > 1e-6) {
      setError("Quantity must be above 0 (up to 3 decimals).");
      return;
    }
    if (qty > maxQty) {
      setError(
        `Only ${maxQty} ${baseUnit} can go back from batch ${picked.batch.batch_no} — ${picked.batch.qty_on_hand} on hand, ${picked.remaining} still returnable from its receipt.`,
      );
      return;
    }
    if (reason.trim().length === 0) {
      setError("Reason is required — why is this stock going back?");
      return;
    }
    if (reason.trim().length > 200) {
      setError("Reason must be 200 characters or less.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = (await apiPost("/api/retail/purchase-returns", {
        supplierName: picked.supplierName ?? "Supplier",
        supplierId: receipt?.supplier_id ?? null,
        reason: reason.trim(),
        grnId: receipt?.grn_id ?? null,
        items: [
          {
            productId,
            batchId: picked.batch.id,
            qty,
            costPaisa: picked.batch.cost_paisa,
            grnItemId: receipt?.grn_item_id ?? null,
          },
        ],
      })) as { purchaseReturn?: { id: string; return_no?: string; returnNo?: string } };
      const ret = created.purchaseReturn;
      if (!ret?.id) throw new Error("The return could not be created.");
      const returnNo = ret.return_no ?? ret.returnNo ?? "return";
      try {
        await apiPost(`/api/retail/purchase-returns/${ret.id}/send`, {});
      } catch (sendErr) {
        setSavedNote(
          `Return ${returnNo} was created as a draft but could not be sent: ${sendErr instanceof Error ? sendErr.message : "send failed"} — send it from Stock → Purchase Returns. No stock moved yet.`,
        );
        return;
      }
      setSavedNote(
        `Returned ${qty} ${baseUnit} of ${productName} to ${picked.supplierName ?? "the supplier"} (batch ${picked.batch.batch_no}, ${returnNo}) — stock dropped and the return movement shows in history.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "The return could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-3 sm:p-4 am-overlay" role="dialog" aria-modal="true" aria-label={`Return ${productName} to supplier`}>
      <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-xl bg-panel p-5 shadow-xl sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-semibold tracking-tight text-ink">Return to Supplier — {productName}</h3>
            <p className="mt-0.5 text-sm text-muted">
              Goods go back to the supplier they came from; the stock drops at once.
            </p>
          </div>
          <DialogCloseButton onClose={onClose} label="Close return to supplier" />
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
                {options.map((o) => (
                  <option key={o.batch.id} value={o.batch.id}>
                    Batch {o.batch.batch_no} — {o.batch.qty_on_hand} {baseUnit} on hand · {o.remaining} returnable{o.supplierName ? ` · ${o.supplierName}` : ""}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Supplier">
              <input className={inputCls} value={picked?.supplierName ?? "—"} readOnly aria-label="Supplier" />
            </Field>
            <Field label={`Quantity (${baseUnit})`} hint={picked ? `At most ${maxQty} ${baseUnit} — on hand ${picked.batch.qty_on_hand}, still returnable ${picked.remaining}.` : undefined}>
              <input className={inputCls} inputMode="decimal" value={qtyStr} onChange={(e) => setQtyStr(e.target.value)} placeholder={`Up to ${maxQty}`} aria-label="Return quantity" />
            </Field>
            {picked && (
              <p className="text-sm text-muted" aria-label="Claim preview">
                Claim: {formatPaisa(Math.round(Number(qtyStr || 0) * picked.batch.cost_paisa))} at {formatPaisa(picked.batch.cost_paisa)} / {baseUnit}
              </p>
            )}
            <Field label="Reason (required)">
              <input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. damaged in transit" maxLength={200} aria-label="Reason for return" />
            </Field>
            <div className="flex gap-2 pt-1">
              <button type="submit" disabled={busy} className={`${btnCls} min-h-11 flex-1`}>
                {busy ? "Saving…" : "Return & send"}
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
