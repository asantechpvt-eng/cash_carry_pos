"use client";

// Dead-stock discount action (owner Dec 8, dead-stock report) —
// set or clear ONE product's Default Discount from a report row,
// without opening the product form. The popup reuses the product
// form's own model (Rs flat off, or % off) and the same server
// write (POST /api/retail/products/[id]/default-discount), so the
// counter, the product list and the return refund all see the same
// standing discount at once. The net price preview uses the same
// saving maths as the counter, so the preview can never disagree
// with what the till charges for one piece.

import { useEffect, useState } from "react";
import { apiPost } from "@/lib/client";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import { formatPaisa, rupeesToPaisa } from "@/lib/money";
import {
  defaultDiscountUnitSavingPaisa,
  netUnitPriceAfterDefaultDiscount,
  type DefaultDiscountValue,
} from "@/lib/retail-schemes";
import { DialogCloseButton } from "../../components/ui";

const fieldCls =
  "w-full rounded-[5px] border border-line bg-inset px-2 text-xs text-ink placeholder:text-faint outline-none transition hover:border-line2 field-focus focus:ring-2";
const fieldStyle = { height: 28, minHeight: 28, paddingTop: 0, paddingBottom: 0 } as const;
const panelPrimaryBtn =
  "rounded-[5px] bg-grad-primary px-3 py-1.5 text-xs font-semibold text-white shadow ring-1 ring-inset ring-white/15 transition active:scale-[0.98] disabled:opacity-50";
const panelGhostBtn =
  "rounded-[5px] border border-line bg-panel px-3 py-1.5 text-xs font-semibold text-ink2 shadow-sm transition hover:bg-raised hover:text-ink active:scale-[0.98] disabled:opacity-40";

/** "−Rs 10 off" / "−15% off" — the same wording the product list uses. */
export function discountLabel(value: DefaultDiscountValue | null | undefined): string {
  if (!value) return "—";
  return value.type === "flat_off"
    ? `−${formatPaisa(value.amountPaisa)} off`
    : `−${value.percent}% off`;
}

export function DeadStockDiscountButton({
  productId,
  productName,
  retailPricePaisa,
  current,
  onSaved,
}: {
  productId: string;
  productName: string;
  retailPricePaisa: number;
  current: DefaultDiscountValue | null | undefined;
  onSaved: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="font-semibold text-emerald-400 hover:underline"
        onClick={() => setOpen(true)}
      >
        Discount
      </button>
      {open && (
        <DeadStockDiscountPopup
          productId={productId}
          productName={productName}
          retailPricePaisa={retailPricePaisa}
          current={current ?? null}
          onClose={() => setOpen(false)}
          onSaved={() => {
            setOpen(false);
            onSaved();
          }}
        />
      )}
    </>
  );
}

function DeadStockDiscountPopup({
  productId,
  productName,
  retailPricePaisa,
  current,
  onClose,
  onSaved,
}: {
  productId: string;
  productName: string;
  retailPricePaisa: number;
  current: DefaultDiscountValue | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [type, setType] = useState<"flat" | "percent">(
    current?.type === "percent_off" ? "percent" : "flat",
  );
  const [value, setValue] = useState(
    current?.type === "flat_off"
      ? String(current.amountPaisa / 100)
      : current?.type === "percent_off"
        ? String(current.percent)
        : "",
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const draft: DefaultDiscountValue | null = (() => {
    const trimmed = value.trim();
    if (trimmed === "") return null;
    if (type === "flat") {
      const paisa = rupeesToPaisa(trimmed);
      if (paisa === null || paisa <= 0) return null;
      return { type: "flat_off", amountPaisa: paisa };
    }
    const pct = Number(trimmed);
    if (!Number.isFinite(pct) || pct <= 0 || pct > 100) return null;
    return { type: "percent_off", percent: pct };
  })();
  const saving =
    draft === null ? 0 : defaultDiscountUnitSavingPaisa(retailPricePaisa, draft);
  const net =
    draft === null
      ? retailPricePaisa
      : netUnitPriceAfterDefaultDiscount(retailPricePaisa, draft);
  const overPrice =
    draft?.type === "flat_off" && draft.amountPaisa >= retailPricePaisa;

  const submit = async () => {
    const trimmed = value.trim();
    if (trimmed === "") {
      setError("Enter a discount value, or Clear to remove it.");
      return;
    }
    if (draft === null) {
      setError(
        type === "flat"
          ? "Enter a valid Rs amount above 0."
          : "Enter a percent between 0 and 100.",
      );
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await apiPost(`/api/retail/products/${productId}/default-discount`, {
        default_discount:
          draft.type === "flat_off"
            ? { type: "flat_off", amountPaisa: draft.amountPaisa }
            : { type: "percent_off", percent: draft.percent },
      });
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the discount.");
      setBusy(false);
    }
  };

  const clear = async () => {
    setError(null);
    setBusy(true);
    try {
      await apiPost(`/api/retail/products/${productId}/default-discount`, {
        default_discount: null,
      });
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not clear the discount.");
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/60 p-4 am-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`Default discount for ${productName}`}
    >
      <div
        className="my-6 w-[min(480px,94vw)] rounded-[5px] border border-line bg-panel p-4 shadow-2xl"
        onKeyDown={(e) => handleEnterToNextField(e, () => void submit())}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-ink">Default Discount</h2>
            <p className="mt-0.5 text-xs text-muted">
              {productName} · Retail {formatPaisa(retailPricePaisa)}
              {current ? ` · Now ${discountLabel(current)}` : " · No discount now"}
            </p>
          </div>
          <DialogCloseButton
            onClose={() => {
              if (!busy) onClose();
            }}
            label="Close default discount"
          />
        </div>

        {error && (
          <p className="mt-3 flex items-start justify-between gap-2 rounded-[5px] border border-red-500/30 bg-red-500/[0.06] px-2 py-1.5 text-xs text-red-200">
            <span className="min-w-0 flex-1">{error}</span>
            <button
              type="button"
              onClick={() => setError(null)}
              aria-label="Dismiss message"
              title="Dismiss"
              className="shrink-0 rounded-md px-1 text-sm leading-none text-red-200/70 transition hover:bg-red-500/10 hover:text-red-200"
            >
              ×
            </button>
          </p>
        )}

        <div className="mt-3 grid gap-3">
          <label className="text-xs text-muted">
            Discount type
            <span className="mt-1 flex gap-2">
              <button
                type="button"
                className={`${type === "flat" ? panelPrimaryBtn : panelGhostBtn}`}
                onClick={() => setType("flat")}
                disabled={busy}
              >
                Rs amount
              </button>
              <button
                type="button"
                className={`${type === "percent" ? panelPrimaryBtn : panelGhostBtn}`}
                onClick={() => setType("percent")}
                disabled={busy}
              >
                Percent %
              </button>
            </span>
          </label>
          <label className="text-xs text-muted">
            {type === "flat" ? "Discount (Rs)" : "Discount (%)"}
            <input
              type="text"
              inputMode="decimal"
              className={`${fieldCls} mt-1`}
              style={fieldStyle}
              value={value}
              placeholder={type === "flat" ? "e.g. 10" : "e.g. 15"}
              onChange={(e) => setValue(e.target.value)}
              autoFocus
              disabled={busy}
            />
          </label>
          <p className="text-xs text-muted">
            {draft === null
              ? "The customer pays the full retail price."
              : `Customer pays ${formatPaisa(net)} (saves ${formatPaisa(saving)}).`}
            {overPrice && " The amount is above the price — the till caps the saving at the price."}
          </p>
          <p className="text-xs text-muted">
            This is the product&apos;s standing Default Discount — the
            counter, the product list and return refunds all use it at
            once. Clear removes it.
          </p>
        </div>

        <div className="mt-4 flex flex-wrap justify-end gap-2">
          {current && (
            <button type="button" className={panelGhostBtn} onClick={() => void clear()} disabled={busy}>
              Clear discount
            </button>
          )}
          <button type="button" className={panelGhostBtn} onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className={panelPrimaryBtn} onClick={() => void submit()} disabled={busy}>
            {busy ? "Saving…" : "Save discount"}
          </button>
        </div>
      </div>
    </div>
  );
}
