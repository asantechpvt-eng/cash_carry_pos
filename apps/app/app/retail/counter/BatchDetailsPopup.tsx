"use client";

// Batch-details popup (190, Candela completion T7 — Candela
// J19): the selected line's product batches at this branch —
// batch no, expiry, qty on hand, and cost (the cost column
// renders only when the server sent it, owner/supervisor).
// Read-only; the data comes from
// GET /api/retail/products/[id]/batches.

import { useEffect, useState } from "react";
import { formatPaisa } from "@/lib/money";
import { DialogCloseButton, useEscapeClose } from "../../components/ui";

interface BatchRow {
  id: string;
  batch_no: string | null;
  expiry_date: string | null;
  qty_on_hand: number;
  cost_paisa: number | null;
  received_at: string | null;
}

interface BatchData {
  product: { id: string; name: string; base_unit: string };
  batches: BatchRow[];
}

export default function BatchDetailsPopup({
  productId,
  branchId,
  onClose,
}: {
  productId: string;
  branchId: string | null;
  onClose: () => void;
}) {
  const [data, setData] = useState<BatchData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const query = branchId ? `?branchId=${encodeURIComponent(branchId)}` : "";
        const res = await fetch(`/api/retail/products/${productId}/batches${query}`);
        const body = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) {
          setError(body.error ?? "The batches could not be loaded.");
          return;
        }
        setData(body as BatchData);
      } catch {
        if (!cancelled) setError("The batches could not be loaded.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [productId, branchId]);

  // Esc closes the popup (owner Dec 6) — global, not focus-bound.
  useEscapeClose(true, onClose);

  const showCost = (data?.batches ?? []).some((b) => b.cost_paisa !== null);
  const totalQty = (data?.batches ?? []).reduce((a, b) => a + b.qty_on_hand, 0);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Batch details"
      onClick={onClose}
    >
      <div
        className="flex max-h-[85vh] w-[min(560px,96vw)] flex-col rounded-[5px] border border-line bg-panel p-3 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-xs font-bold text-ink">
            Batch Details{data ? ` — ${data.product.name}` : ""}
          </h3>
          <DialogCloseButton onClose={onClose} label="Close batch details" />
        </div>

        {error ? (
          <p className="py-6 text-center text-xs font-semibold text-red-300">{error}</p>
        ) : !data ? (
          <p className="py-6 text-center text-xs text-muted">Loading batches…</p>
        ) : data.batches.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted">
            No batches on hand for this product at this branch.
          </p>
        ) : (
          <div className="min-h-0 overflow-y-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-line text-left text-faint">
                  <th className="py-1 pr-2 font-semibold">Batch</th>
                  <th className="py-1 pr-2 font-semibold">Expiry</th>
                  <th className="py-1 pr-2 text-right font-semibold">Qty</th>
                  {showCost && (
                    <th className="py-1 text-right font-semibold">Cost</th>
                  )}
                </tr>
              </thead>
              <tbody>
                {data.batches.map((b) => (
                  <tr key={b.id} className="border-b border-line/50">
                    <td className="py-1 pr-2 text-ink">{b.batch_no ?? "—"}</td>
                    <td className="py-1 pr-2 text-ink">{b.expiry_date ?? "—"}</td>
                    <td className="tnum py-1 pr-2 text-right font-semibold text-ink">
                      {b.qty_on_hand}
                    </td>
                    {showCost && (
                      <td className="tnum py-1 text-right text-ink">
                        {b.cost_paisa !== null ? formatPaisa(b.cost_paisa) : "—"}
                      </td>
                    )}
                  </tr>
                ))}
                <tr>
                  <td className="py-1 pr-2 font-bold text-ink" colSpan={2}>
                    Total on hand
                  </td>
                  <td className="tnum py-1 pr-2 text-right font-bold text-ink">
                    {totalQty} {data.product.base_unit}
                  </td>
                  {showCost && <td />}
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
