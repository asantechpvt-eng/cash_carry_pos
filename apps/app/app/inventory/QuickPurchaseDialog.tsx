"use client";

// Quick Purchase (Ease Pack, Oct 21, 2026) — the "+ Purchase" action
// on every Ingredients row: stock in, in ONE step, without leaving
// the list the owner is already looking at. The dialog is only a
// front end: saving goes to POST /api/inventory/quick-purchase,
// which writes a born-received purchase order through the ONE
// existing GRN writer (receivePurchaseOrder) — the purchase lands in
// the PO store, the supplier history and the stock-in figures like
// any other purchase.
//
// Unit choice (owner rule, Oct 21, 2026): wherever a quantity or a
// rate is typed, the UNIT is the typist's choice — grams or kg,
// ml or L, packs where the ingredient has one — and the value is
// free (800 g and 0.8 kg are the same keystrokes' worth of truth).
// The toggles below convert the typed number between units without
// changing what it means; storage stays base units + milli-paisa,
// exactly as everywhere else.
import { useEffect, useMemo, useState } from "react";
import Modal from "../components/Modal";
import { NewSupplierPanel } from "../components/NewSupplierPanel";
import { DialogCloseButton, Field, btnCls, btnGhostCls, inputCls } from "../components/ui";
import { apiPost, type IngredientRow, type SupplierRow } from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import { formatStockQtyText } from "@/lib/stock-format";
import {
  baseMilliPaisaToRateRupees,
  humanRateLabel,
  humanRateUnit,
  milliPaisaToBasePaisa,
  rateToBaseMilliPaisa,
} from "@/lib/inventory-custom";

/** Small segmented unit picker shared by the quantity and rate
 *  fields (and kept reusable: the demand/receive forms adopt the
 *  same control when their unit pass comes). */
export function UnitChoiceToggle<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
}) {
  if (options.length < 2) return null;
  return (
    <span
      className="inline-flex rounded-lg border border-line bg-inset/60 p-0.5"
      role="group"
      aria-label={label}
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={`min-h-10 rounded-md px-2.5 py-1 text-xs font-semibold transition max-[1100px]:min-h-11 ${
            value === o.value
              ? "bg-grad-primary text-white shadow"
              : "text-ink2 hover:text-ink"
          }`}
        >
          {o.label}
        </button>
      ))}
    </span>
  );
}

function factorOf(unit: string): number {
  return unit === "kg" || unit === "l" ? 1000 : 1;
}
function baseOf(unit: string): string {
  if (unit === "kg" || unit === "g") return "g";
  if (unit === "l" || unit === "ml") return "ml";
  return "pcs";
}
/** Same quantity words as the Ingredients list's fmtQty (kept local
 *  so this file never imports the page it is launched from). */
function fmtQty(qty: number, unit: string): string {
  const f = factorOf(unit);
  const v = f === 1 ? qty : qty / f;
  const s = Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000);
  return `${s} ${f === 1 ? baseOf(unit) : unit}`;
}
/** Typed-number → display string without float dust. */
function trimNum(n: number, dp: number): string {
  const f = 10 ** dp;
  return String(Math.round(n * f) / f);
}

type QtyUnit = "pack" | "human" | "base";
type RateUnit = "human" | "base";

export default function QuickPurchaseDialog({
  ingredient,
  branchId,
  suppliers,
  stockQty,
  onClose,
  onSaved,
  onError,
}: {
  ingredient: IngredientRow;
  branchId: string;
  suppliers: SupplierRow[];
  /** On-hand in the page's selected branch (base units) — the
   *  figure the Stock tab shows for the same branch. */
  stockQty: number;
  onClose: () => void;
  onSaved: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const human = humanRateUnit(ingredient.base_unit);
  const packQty = Number(ingredient.purchase_unit_qty ?? 0);
  const hasPack = !!ingredient.purchase_unit_label && packQty > 0;

  const [qtyStr, setQtyStr] = useState("");
  const [qtyUnit, setQtyUnit] = useState<QtyUnit>(hasPack ? "pack" : "human");
  const [rateStr, setRateStr] = useState(() =>
    trimNum(baseMilliPaisaToRateRupees(ingredient.cost_rate_milli_paisa, human.baseUnits), 3),
  );
  const [rateUnit, setRateUnit] = useState<RateUnit>("human");
  const [supplierId, setSupplierId] = useState(
    () => ingredient.supplier_id ?? suppliers[0]?.id ?? "",
  );
  /* Inline supplier create (owner order, Oct 22, 2026 — the same
   * "+ New supplier…" the Direct Purchase form carries). The
   * rendered list MERGES the prop with anything created here: the
   * prop loads through its own slow fetch and can arrive after this
   * dialog mounts, so seeding state from it once would freeze an
   * empty list on screen. */
  const [createdSuppliers, setCreatedSuppliers] = useState<
    { id: string; name: string }[]
  >([]);
  const supplierList = useMemo(() => {
    const byId = new Map<string, { id: string; name: string }>();
    for (const s of suppliers) byId.set(s.id, { id: s.id, name: s.name });
    for (const s of createdSuppliers) byId.set(s.id, s);
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [suppliers, createdSuppliers]);
  /* If the vendor list lands after the dialog opened, adopt the
   * default supplier then (ingredient's own vendor, else the first). */
  useEffect(() => {
    if (!supplierId && supplierList.length > 0) {
      setSupplierId(ingredient.supplier_id ?? supplierList[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supplierList]);
  const [newSupOpen, setNewSupOpen] = useState(false);

  /* The shared panel POSTs to /api/inventory/suppliers; the new
   * supplier joins this dialog's merged list and is selected. */
  function handleSupplierCreated(s: SupplierRow) {
    setCreatedSuppliers((prev) => [...prev, { id: s.id, name: s.name }]);
    setSupplierId(s.id);
    setNewSupOpen(false);
  }
  const [billNo, setBillNo] = useState("");
  const [updateRate, setUpdateRate] = useState(true);
  const [busy, setBusy] = useState(false);

  const qtyFactor =
    qtyUnit === "pack" ? packQty : qtyUnit === "human" ? human.baseUnits : 1;
  const qtyBase = useMemo(() => {
    const q = Number(qtyStr);
    if (!Number.isFinite(q) || q <= 0) return 0;
    return Math.round(q * qtyFactor * 1000) / 1000;
  }, [qtyStr, qtyFactor]);

  const rateBaseUnits = rateUnit === "human" ? human.baseUnits : 1;
  const rateMilli = useMemo(() => {
    const rs = Number(rateStr);
    if (!Number.isFinite(rs) || rs < 0) return -1;
    return rateToBaseMilliPaisa(rs, rateBaseUnits);
  }, [rateStr, rateBaseUnits]);
  // The ledger figure the receive will post: the PO line carries the
  // integer-paisa shadow, so the total shown is the total booked.
  const totalPaisa =
    qtyBase > 0 && rateMilli >= 0
      ? Math.round(qtyBase * milliPaisaToBasePaisa(rateMilli))
      : 0;
  const rateDiffers = rateMilli >= 0 && rateMilli !== ingredient.cost_rate_milli_paisa;

  function switchQtyUnit(next: QtyUnit) {
    const nextFactor =
      next === "pack" ? packQty : next === "human" ? human.baseUnits : 1;
    const q = Number(qtyStr);
    if (Number.isFinite(q) && qtyStr !== "") {
      setQtyStr(trimNum((q * qtyFactor) / nextFactor, 3));
    }
    setQtyUnit(next);
  }
  function switchRateUnit(next: RateUnit) {
    const nextUnits = next === "human" ? human.baseUnits : 1;
    const rs = Number(rateStr);
    if (Number.isFinite(rs) && rateStr !== "") {
      setRateStr(trimNum((rs * nextUnits) / rateBaseUnits, 6));
    }
    setRateUnit(next);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (qtyBase <= 0) return onError(`Enter how much ${ingredient.name} arrived`);
    if (rateMilli < 0) return onError(`Enter the rate you paid for ${ingredient.name}`);
    if (!supplierId) {
      return onError("Pick a supplier — a purchase is recorded against one. If it is not in the list, add it with “+ New supplier…” in the dropdown");
    }
    setBusy(true);
    try {
      const res = await apiPost<{
        stock_qty: number;
        standing_rate_updated: boolean;
      }>("/api/inventory/quick-purchase", {
        ingredientId: ingredient.id,
        branchId,
        qtyBase,
        costRateMilliPaisa: rateMilli,
        updateStandingRate: rateDiffers && updateRate,
        supplierId,
        billNo: billNo.trim() === "" ? undefined : billNo.trim(),
      });
      onSaved(
        `Added ${fmtQty(qtyBase, ingredient.unit)} ${ingredient.name} — stock now ${formatStockQtyText(res.stock_qty, ingredient.base_unit)}.` +
          (res.standing_rate_updated
            ? ` Rate updated to ${humanRateLabel(rateMilli, ingredient.base_unit)}.`
            : ""),
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : "Purchase failed");
    } finally {
      setBusy(false);
    }
  }

  const qtyOptions: { value: QtyUnit; label: string }[] = [
    ...(hasPack
      ? [{ value: "pack" as QtyUnit, label: ingredient.purchase_unit_label as string }]
      : []),
    { value: "human" as QtyUnit, label: human.label },
    ...(ingredient.base_unit !== "pcs"
      ? [{ value: "base" as QtyUnit, label: ingredient.base_unit }]
      : []),
  ];
  const rateOptions: { value: RateUnit; label: string }[] =
    ingredient.base_unit === "pcs"
      ? []
      : [
          { value: "human" as RateUnit, label: `per ${human.label}` },
          { value: "base" as RateUnit, label: `per ${ingredient.base_unit}` },
        ];

  return (
    <Modal>
      <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-3 sm:p-4">
        <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-xl bg-panel p-5 shadow-xl sm:p-6">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-lg font-semibold tracking-tight text-ink">
                + Purchase — {ingredient.name}
              </h3>
              <p className="mt-0.5 text-sm text-muted">
                In stock now: {formatStockQtyText(stockQty, ingredient.base_unit)}. What arrived
                goes straight into stock — no separate receiving step.
              </p>
            </div>
            <DialogCloseButton onClose={onClose} label="Close purchase" />
          </div>

          <form onSubmit={save} className="mt-4 space-y-3">
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Quantity — how much arrived">
                <input
                  className={inputCls}
                  inputMode="decimal"
                  value={qtyStr}
                  onChange={(e) => setQtyStr(e.target.value)}
                  placeholder="e.g. 5"
                  autoFocus
                />
              </Field>
              <UnitChoiceToggle
                options={qtyOptions}
                value={qtyUnit}
                onChange={switchQtyUnit}
                label="Quantity unit"
              />
            </div>
            {qtyBase > 0 && qtyUnit !== "base" && (
              <p className="-mt-1 text-xs text-faint">
                = {fmtQty(qtyBase, ingredient.base_unit)} in stock terms
              </p>
            )}

            <div className="flex flex-wrap items-end gap-2">
              <Field label={`Rate — Rs ${rateUnit === "human" ? `per ${human.label}` : `per ${ingredient.base_unit}`}`}>
                <input
                  className={inputCls}
                  inputMode="decimal"
                  value={rateStr}
                  onChange={(e) => setRateStr(e.target.value)}
                  placeholder="e.g. 490"
                />
              </Field>
              <UnitChoiceToggle
                options={rateOptions}
                value={rateUnit}
                onChange={switchRateUnit}
                label="Rate unit"
              />
            </div>
            {rateDiffers && (
              <label className="flex cursor-pointer items-start gap-2 text-sm text-ink2">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 accent-emerald-500"
                  checked={updateRate}
                  onChange={(e) => setUpdateRate(e.target.checked)}
                />
                <span>
                  Update {ingredient.name}&apos;s rate to{" "}
                  {humanRateLabel(rateMilli, ingredient.base_unit)} — every recipe
                  using it recalculates. Untick to keep the old rate and use this
                  price for this purchase only.
                </span>
              </label>
            )}

            <Field label="Supplier">
              <select
                className={inputCls}
                value={supplierId}
                onChange={(e) => {
                  if (e.target.value === "__new_supplier") {
                    setNewSupOpen(true);
                    return;
                  }
                  setSupplierId(e.target.value);
                }}
              >
                {supplierList.length === 0 && <option value="">No suppliers yet</option>}
                {supplierList.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
                <option value="__new_supplier">+ New supplier…</option>
              </select>
            </Field>
            {newSupOpen && (
              <NewSupplierPanel
                onCreated={handleSupplierCreated}
                onCancel={() => setNewSupOpen(false)}
              />
            )}
            <Field label="Bill no. (optional)">
              <input
                className={inputCls}
                value={billNo}
                onChange={(e) => setBillNo(e.target.value)}
                placeholder="e.g. 1234"
              />
            </Field>

            {totalPaisa > 0 && (
              <p className="tnum rounded-lg bg-inset/60 px-3 py-2 text-sm font-semibold text-ink">
                Total: {formatPaisa(totalPaisa)}
              </p>
            )}

            <div className="flex gap-2 pt-1">
              <button type="submit" disabled={busy} className={`${btnCls} min-h-11 flex-1`}>
                {busy ? "Saving…" : "Add to stock"}
              </button>
              <button type="button" onClick={onClose} className={`${btnGhostCls} min-h-11`}>
                Cancel
              </button>
            </div>
          </form>
        </div>
      </div>
    </Modal>
  );
}
