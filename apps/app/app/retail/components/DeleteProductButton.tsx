"use client";

// Permanent product delete (owner order Dec 8, 2026 ~19:37 PKT:
// "products delete ka option add kro product permanent b del kr
// skyn or stock sy b" + "inactive ka option h but ham ny delete ka
// b option add krna h"). One shared button + two-step confirm for
// the Products list, the product detail panel and the Stock rows:
// the confirm shows the product, the stock quantity and value
// being removed (per branch) and a plain permanent warning.
// Cancel / Esc / × never delete. Owner/supervisor only — the
// button hides for other roles and the server 403s regardless.
import { useState } from "react";
import { apiDelete, apiGet } from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import {
  DialogCloseButton,
  btnDangerCls,
  btnGhostCls,
  useEscapeClose,
} from "../../components/ui";
import { useBranchLock } from "./useBranchLock";

interface DeletePreview {
  id: string;
  name: string;
  sku: string;
  barcode: string | null;
  base_unit: string;
  is_active: boolean;
  stock_qty: number;
  stock_value_paisa: number;
  batch_count: number;
  branches: { branch_name: string; qty: number; value_paisa: number }[];
  sale_lines: number;
  grn_lines: number;
  schemes: number;
  bakery_blockers: number;
}

function fmtQty(qty: number, unit: string): string {
  const text = Number.isInteger(qty) ? String(qty) : qty.toFixed(3).replace(/\.?0+$/, "");
  return `${text} ${unit}`;
}

export function DeleteProductButton({
  productId,
  productName,
  onDeleted,
  className,
}: {
  productId: string;
  productName: string;
  onDeleted: (productId: string, name: string) => void;
  className?: string;
}) {
  const lock = useBranchLock();
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<DeletePreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canDelete = lock.role === "owner" || lock.role === "supervisor";
  useEscapeClose(open && !busy, () => setOpen(false));
  if (!canDelete) return null;

  async function openConfirm() {
    setOpen(true);
    setPreview(null);
    setError(null);
    try {
      const data = await apiGet<{ preview: DeletePreview }>(
        `/api/retail/products/${productId}/delete-preview`,
      );
      setPreview(data.preview);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the product.");
    }
  }

  async function confirmDelete() {
    setBusy(true);
    setError(null);
    try {
      await apiDelete(`/api/retail/products/${productId}?permanent=1`);
      setOpen(false);
      onDeleted(productId, productName);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Delete failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className={className ?? btnDangerCls}
        onClick={() => void openConfirm()}
      >
        Delete
      </button>
      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay"
          role="dialog"
          aria-modal="true"
          aria-label={`Delete product ${productName}`}
        >
          <div className="w-full max-w-md rounded-2xl border border-line bg-panel p-5 shadow-xl">
            <div className="flex items-center justify-between gap-2">
              <p className="text-base font-semibold text-ink">Delete product</p>
              <DialogCloseButton
                onClose={() => {
                  if (!busy) setOpen(false);
                }}
                label="Close delete product"
              />
            </div>
            {preview === null && !error && (
              <p className="mt-4 text-sm text-muted">Loading product…</p>
            )}
            {preview && (
              <div className="mt-4 space-y-3 text-sm text-ink2">
                <p>
                  <span className="font-semibold text-ink">{preview.name}</span>
                  <span className="text-muted">
                    {" "}
                    · Code {preview.sku}
                    {preview.barcode ? ` · Barcode ${preview.barcode}` : ""}
                  </span>
                </p>
                {preview.stock_qty > 0 ? (
                  <div className="rounded-xl border border-red-500/30 bg-red-500/[0.04] p-3">
                    <p className="font-medium text-red-300">
                      Stock being removed: {fmtQty(preview.stock_qty, preview.base_unit)} (
                      {formatPaisa(preview.stock_value_paisa)} at cost, {preview.batch_count}{" "}
                      {preview.batch_count === 1 ? "batch" : "batches"})
                    </p>
                    {preview.branches.length > 1 && (
                      <ul className="mt-1 space-y-0.5 text-red-200/90">
                        {preview.branches.map((b) => (
                          <li key={b.branch_name}>
                            {b.branch_name}: {fmtQty(b.qty, preview.base_unit)} (
                            {formatPaisa(b.value_paisa)})
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ) : (
                  <p className="text-muted">This product has no stock.</p>
                )}
                {(preview.sale_lines > 0 || preview.grn_lines > 0) && (
                  <p className="text-muted">
                    Old bills and purchases stay exactly as they are — only the
                    product and its stock are removed.
                  </p>
                )}
                {preview.bakery_blockers > 0 ? (
                  <p className="font-medium text-red-300">
                    This product is used in bakery production and cannot be
                    deleted permanently. Use Inactive instead.
                  </p>
                ) : (
                  <p className="font-medium text-ink">
                    This is permanent. The product and its stock will be
                    deleted from every branch. This cannot be undone.
                  </p>
                )}
              </div>
            )}
            {error && <p className="mt-3 text-sm font-medium text-red-300">{error}</p>}
            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                className={btnGhostCls}
                disabled={busy}
                onClick={() => setOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className={btnDangerCls}
                disabled={busy || preview === null || preview.bakery_blockers > 0}
                onClick={() => void confirmDelete()}
              >
                {busy ? "Deleting…" : "Delete permanently"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
