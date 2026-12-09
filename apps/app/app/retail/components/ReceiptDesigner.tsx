"use client";

// Receipt slip designer (owner Dec 10, 2026 ~03:24: "supplier
// ki slip owner ko design krny ka option do wo apny hisb sy
// fields tick kr sky"). Tick which fields show on the Supplier
// Payment Receipt / Customer Receipt, live preview on the
// right, Save keeps the design server-side for every print.
// Paid before starts OFF (owner: "phly wali skip kro").
import { useEffect, useMemo, useState } from "react";
import { apiGet, apiPut } from "@/lib/client";
import {
  RECEIPT_FIELDS,
  parseReceiptDesign,
  retailPaymentSlipHtml,
  sampleReceiptInput,
  type ReceiptDesign,
  type ReceiptKind,
} from "@/lib/retail-payment-slip";
import Modal from "../../components/Modal";
import { DialogCloseButton, btnCls, btnGhostCls } from "../../components/ui";

export function useReceiptDesign(kind: ReceiptKind) {
  const [design, setDesign] = useState<ReceiptDesign>(() =>
    parseReceiptDesign(null),
  );
  useEffect(() => {
    let live = true;
    apiGet<{ designs: Record<ReceiptKind, unknown> }>("/api/retail/receipt-designs")
      .then((d) => {
        if (live) setDesign(parseReceiptDesign(d.designs?.[kind]));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [kind]);
  return [design, setDesign] as const;
}

export function ReceiptDesignerModal({
  kind,
  shopName,
  initialDesign,
  onClose,
  onSaved,
}: {
  kind: ReceiptKind;
  shopName: string;
  initialDesign: ReceiptDesign;
  onClose: () => void;
  onSaved: (design: ReceiptDesign) => void;
}) {
  const [design, setDesign] = useState<ReceiptDesign>(initialDesign);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const title =
    kind === "supplier_payment"
      ? "Design Supplier Payment Receipt"
      : "Design Customer Receipt";
  const previewHtml = useMemo(
    () =>
      retailPaymentSlipHtml({
        ...sampleReceiptInput(kind, shopName),
        design,
      }),
    [kind, shopName, design],
  );
  const onCount = RECEIPT_FIELDS.filter((f) => design[f.key]).length;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiPut<{ design: unknown }>("/api/retail/receipt-designs", {
        kind,
        design,
      });
      onSaved(parseReceiptDesign(res.design));
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The design could not be saved.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay">
        <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-3xl border border-line bg-panel shadow-2xl">
          <div className="flex items-start justify-between gap-3 border-b border-line px-6 py-4">
            <div>
              <h2 className="text-lg font-extrabold text-ink">{title}</h2>
              <p className="mt-0.5 text-sm text-muted">
                Tick the fields you want on the receipt — {onCount} of{" "}
                {RECEIPT_FIELDS.length} showing. The preview updates as you tick.
              </p>
            </div>
            <DialogCloseButton onClose={onClose} label="Close receipt designer" />
          </div>
          <div className="grid min-h-0 flex-1 gap-0 md:grid-cols-[1fr_320px]">
            <div className="min-h-0 overflow-y-auto px-6 py-4">
              <div className="grid gap-2 sm:grid-cols-2">
                {RECEIPT_FIELDS.map((f) => {
                  const on = design[f.key];
                  return (
                    <label
                      key={f.key}
                      className={`flex cursor-pointer items-center gap-3 rounded-2xl border px-3.5 py-3 text-sm font-semibold transition ${
                        on
                          ? "border-emerald-500/50 bg-emerald-500/[0.08] text-ink"
                          : "border-line bg-raised/40 text-muted hover:border-line"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={(e) =>
                          setDesign((d) => ({ ...d, [f.key]: e.target.checked }))
                        }
                        className="h-5 w-5 shrink-0 accent-emerald-600"
                      />
                      <span className="min-w-0">{f.label}</span>
                    </label>
                  );
                })}
              </div>
              {error && (
                <p className="mt-3 rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-300">
                  {error}
                </p>
              )}
            </div>
            <div className="hidden min-h-0 overflow-y-auto border-l border-line bg-white p-4 md:block">
              <p className="mb-2 text-center text-[11px] font-bold uppercase tracking-[0.18em] text-neutral-400">
                Live preview
              </p>
              <iframe
                title="Receipt preview"
                srcDoc={previewHtml}
                className="h-[560px] w-full border-0"
              />
            </div>
          </div>
          <div className="flex items-center justify-between gap-3 border-t border-line px-6 py-4">
            <button
              type="button"
              className={btnGhostCls}
              onClick={() => setDesign(parseReceiptDesign(null))}
            >
              Reset to default
            </button>
            <div className="flex gap-2">
              <button type="button" className={btnGhostCls} onClick={onClose}>
                Cancel
              </button>
              <button
                type="button"
                className={btnCls}
                disabled={busy}
                onClick={() => void save()}
              >
                {busy ? "Saving…" : "Save Design"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}
