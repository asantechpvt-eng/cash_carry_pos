"use client";

// Direct Purchase popup (owner Dec 7, 2026) — the "+ Purchase"
// action on the Stock screen, the KKR inventory QuickPurchase
// pattern mapped to retail: stock in, in ONE step, without
// leaving the list the owner is already looking at. The popup is
// only a front end: saving goes to POST
// /api/retail/stock/direct-purchase, which creates a GRN, receives
// it and posts it through the ONE existing GRN writer — the
// purchase lands in the GRN store, the supplier history and the
// stock batches like any other purchase, and the supplier payable
// moves at posting.
//
// Every field is editable — supplier (pick or add inline), bill
// no., and per line quantity, cost, batch no., expiry (optional —
// a blank line saves with no expiry) and bin. Nothing is
// hardcoded: cost defaults to the product's standing cost, expiry
// defaults to blank (the full receive wizard still defaults it a
// year ahead for its own flow). Landed costs, per-line discount
// and purchase tax stay in the full GRN wizard (Goods Receipt
// Note) — this popup is the quick path, like KKR's.

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { apiGet, apiPost } from "@/lib/client";
import { formatPaisa, paisaToRupeesInput, rupeesToPaisa } from "@/lib/money";
import { grnLineTotalPaisa, parseQty } from "@/lib/retail-stock";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import { fetchProductsByCodes } from "../components/usePagedProducts";
import {
  codeLookupCandidates,
  isExactRetailProductCode,
} from "@/lib/retail-product-search";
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

interface SupplierRow {
  id: string;
  name: string;
}
interface LocationRow {
  id: string;
  name: string;
  branch_name: string | null;
  is_active: boolean;
}
interface ProductRow {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  base_unit: string;
  cost_paisa: number;
  retail_price_paisa: number;
  is_active: boolean;
}
interface Line {
  product: ProductRow;
  qty: string;
  costRs: string;
  batchNo: string;
  expiryDate: string;
  /** Manufacturing date (owner Dec 12, 2026 — stickers must show
   *  MFG): defaults to today, editable per line. */
  mfgDate: string;
  bin: string;
}

export default function DirectPurchasePopup({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: () => void;
}) {
  useEscapeClose(true, onClose);
  const [suppliers, setSuppliers] = useState<SupplierRow[] | null>(null);
  const [supplierId, setSupplierId] = useState("");
  const [newSupplierOpen, setNewSupplierOpen] = useState(false);
  const [newSupplierName, setNewSupplierName] = useState("");
  const [branchScoped, setBranchScoped] = useState(false);
  const [locations, setLocations] = useState<LocationRow[]>([]);
  const [locationId, setLocationId] = useState("");
  // (speed round 3) Server search (active products, first 50) —
  // the whole catalog no longer downloads when the popup opens.
  const [matches, setMatches] = useState<ProductRow[]>([]);
  const [search, setSearch] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [billNo, setBillNo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ id: string; grn_no: string; total_cost_paisa: number; items: number } | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const s = await apiGet<{ suppliers: SupplierRow[] }>("/api/retail/suppliers");
        if (!live) return;
        const list = (s.suppliers ?? []).filter((x) => x.name);
        setSuppliers(list);
        if (list.length > 0) setSupplierId(list[0].id);
      } catch {
        if (live) setSuppliers([]);
      }
      try {
        const me = await apiGet<{ businessType?: string }>("/api/me");
        // Retail is branch-scoped too since Dec 8, 2026 (Branch
        // Switcher) — the server refuses a location-free post for
        // retail, so the picker must show there as well.
        const scoped =
          me.businessType === "bakery" ||
          me.businessType === "department_store" ||
          me.businessType === "retail";
        if (!live) return;
        setBranchScoped(scoped);
        if (scoped) {
          const locs = await apiGet<{ locations: LocationRow[] }>("/api/retail/locations");
          const active = (locs.locations ?? []).filter((l) => l.is_active);
          if (!live) return;
          setLocations(active);
          if (active.length > 0) setLocationId(active[0].id);
        }
      } catch {
        /* location picker stays hidden — the API enforces the rule */
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const q = search.trim();
    if (!q) {
      setMatches([]);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      const params = new URLSearchParams({
        light: "1",
        totals: "0",
        limit: "50",
        active: "1",
        q,
      });
      apiGet<{ products: ProductRow[] }>(`/api/retail/products?${params.toString()}`)
        .then((res) => {
          if (live) setMatches(res.products ?? []);
        })
        .catch(() => {
          if (live) setMatches([]);
        });
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [search]);
  const visibleProducts = matches;

  function addProduct(p: ProductRow) {
    setError(null);
    setLines((cur) => {
      if (cur.some((l) => l.product.id === p.id)) return cur;
      return [
        ...cur,
        {
          product: p,
          qty: "1",
          costRs: paisaToRupeesInput(p.cost_paisa),
          batchNo: "",
          // Expiry is optional (owner Dec 7, 2026) — blank stays
          // blank; the server saves the batch with no expiry.
          expiryDate: "",
          // MFG (owner Dec 12, 2026) starts at today — the pack
          // date is editable, the server defaults a blank the same way.
          mfgDate: new Date().toISOString().slice(0, 10),
          bin: "",
        },
      ];
    });
  }

  function updateLine(id: string, patch: Partial<Line>) {
    setLines((cur) => cur.map((l) => (l.product.id === id ? { ...l, ...patch } : l)));
  }

  const goodsTotal = lines.reduce((sum, l) => {
    const qty = parseQty(l.qty);
    const cost = rupeesToPaisa(l.costRs);
    if (qty === null || cost === null) return sum;
    return sum + grnLineTotalPaisa({ qty, cost_paisa: cost });
  }, 0);

  function validate(): string | null {
    const supplier = (suppliers ?? []).find((s) => s.id === supplierId);
    if (!supplier) return "Pick a supplier — a purchase is recorded against one. If it is not in the list, add it with “+ New supplier…”.";
    if (branchScoped && locations.length > 0 && !locationId) return "Pick the receiving location — stock lands there.";
    if (lines.length === 0) return "Add at least one product";
    const today = new Date().toISOString().slice(0, 10);
    for (const l of lines) {
      if (parseQty(l.qty) === null) return `Quantity for ${l.product.name} must be above 0 (up to 3 decimals, in ${l.product.base_unit})`;
      if (rupeesToPaisa(l.costRs) === null) return `Cost for ${l.product.name} must be a valid amount`;
      if (l.expiryDate !== "" && l.expiryDate < today) return `Expiry Date for ${l.product.name} must be today or later — expired stock cannot be received`;
      if (l.mfgDate !== "" && l.mfgDate > today) return `MFG Date for ${l.product.name} must be today or earlier — a future manufacturing date cannot be received`;
      if (l.mfgDate !== "" && l.expiryDate !== "" && l.mfgDate > l.expiryDate) return `MFG Date for ${l.product.name} must be on or before the Expiry Date`;
    }
    return null;
  }

  async function createSupplier() {
    const name = newSupplierName.trim();
    if (!name) {
      setError("Type the new supplier's name first.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await apiPost<{ supplier: { id: string; name: string } }>("/api/retail/suppliers", { name });
      const created = res.supplier;
      setSuppliers((cur) => [...(cur ?? []), created].sort((a, b) => a.name.localeCompare(b.name)));
      setSupplierId(created.id);
      setNewSupplierOpen(false);
      setNewSupplierName("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const problem = validate();
    if (problem) {
      setError(problem);
      return;
    }
    const supplier = (suppliers ?? []).find((s) => s.id === supplierId)!;
    setBusy(true);
    setError(null);
    try {
      const res = await apiPost<{ grn: { id: string; grn_no: string; total_cost_paisa: number } }>(
        "/api/retail/stock/direct-purchase",
        {
          supplierName: supplier.name,
          supplierId: supplier.id,
          billNo: billNo.trim() || null,
          locationId: branchScoped ? locationId || null : null,
          items: lines.map((l) => ({
            productId: l.product.id,
            qty: parseQty(l.qty),
            costPaisa: rupeesToPaisa(l.costRs) ?? 0,
            batchNo: l.batchNo.trim() || null,
            expiryDate: l.expiryDate || null,
            mfgDate: l.mfgDate || null,
          })),
        },
      );
      setDone({ id: res.grn.id, grn_no: res.grn.grn_no, total_cost_paisa: res.grn.total_cost_paisa, items: lines.length });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Purchase failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-3 sm:p-4 am-overlay" role="dialog" aria-modal="true" aria-label="Add purchase">
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl bg-panel p-5 shadow-xl sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-semibold tracking-tight text-ink">Add Purchase</h3>
            <p className="mt-0.5 text-sm text-muted">
              Stock in straight from here — the purchase is recorded as a posted GRN, so the stock
              is on hand at once. No separate receiving step.
            </p>
          </div>
          <DialogCloseButton onClose={onClose} label="Close purchase" />
        </div>

        {done ? (
          <div className="mt-4 space-y-4">
            <p className="text-sm">
              <strong className="text-ink">{done.grn_no}</strong> is posted — {done.items} item
              {done.items === 1 ? "" : "s"}, {formatPaisa(done.total_cost_paisa)}. The stock is now
              on hand and the supplier payable includes it.
            </p>
            <div className="flex flex-wrap gap-2">
              <Link href={`/retail/stock/label-templates?grn=${done.id}`} className={btnCls}>
                Print Labels
              </Link>
              <button type="button" className={btnGhostCls} onClick={() => { onSaved(); onClose(); }}>
                Back to Stock
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={save} onKeyDown={handleEnterToNextField} className="mt-4 space-y-4">
            <ErrorBox error={error} onDismiss={() => setError(null)} />
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Supplier">
                <select
                  className={selectCls}
                  value={supplierId}
                  onChange={(e) => {
                    if (e.target.value === "__new_supplier") {
                      setNewSupplierOpen(true);
                      return;
                    }
                    setSupplierId(e.target.value);
                  }}
                >
                  {(suppliers ?? []).length === 0 && <option value="">No suppliers yet</option>}
                  {(suppliers ?? []).map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                  <option value="__new_supplier">+ New supplier…</option>
                </select>
              </Field>
              <Field label="Bill no. (optional)">
                <input className={inputCls} value={billNo} onChange={(e) => setBillNo(e.target.value)} placeholder="e.g. 1234" />
              </Field>
            </div>
            {newSupplierOpen && (
              <div className="flex flex-wrap items-end gap-2 rounded-xl border border-line bg-inset/40 p-3">
                <div className="min-w-48 flex-1">
                  <Field label="New supplier name">
                    <input className={inputCls} value={newSupplierName} onChange={(e) => setNewSupplierName(e.target.value)} placeholder="Supplier name" autoFocus />
                  </Field>
                </div>
                <button type="button" className={btnCls} disabled={busy} onClick={() => void createSupplier()}>
                  Add supplier
                </button>
                <button type="button" className={btnGhostCls} onClick={() => { setNewSupplierOpen(false); setNewSupplierName(""); }}>
                  Cancel
                </button>
              </div>
            )}
            {branchScoped && locations.length > 0 && (
              <Field label="Receiving location" hint="Stock lands in this location only.">
                <select className={selectCls} value={locationId} onChange={(e) => setLocationId(e.target.value)} aria-label="Receiving location">
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}{l.branch_name ? ` · ${l.branch_name}` : ""}
                    </option>
                  ))}
                </select>
              </Field>
            )}

            <Field label="Add products">
              <input
                className={inputCls}
                placeholder="Scan barcode or search by name"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void (async () => {
                      const code = search.trim();
                      if (!code) return;
                      try {
                        // (owner Jan 2, 2027) The shared scan
                        // candidates: full code first, digits
                        // tail for a letter-prefixed box barcode
                        // (FN368463427505 -> 368463427505).
                        const candidates = codeLookupCandidates(code);
                        const exact = await fetchProductsByCodes<ProductRow>(candidates, {
                          active: "1",
                        });
                        const hit =
                          candidates
                            .map((c) =>
                              exact.find((x) => isExactRetailProductCode(x, c)),
                            )
                            .find((x) => x !== undefined) ??
                          exact.find((x) => x.barcode === code) ??
                          exact[0];
                        if (hit) {
                          addProduct(hit);
                          setSearch("");
                          return;
                        }
                      } catch {
                        /* fall through to the first match */
                      }
                      if (visibleProducts.length > 0) {
                        addProduct(visibleProducts[0]);
                        setSearch("");
                      }
                    })();
                  }
                }}
                aria-label="Search products"
                data-enter-next="off"
              />
            </Field>
            {search.trim() !== "" && visibleProducts.length > 0 && (
              <div className="max-h-44 overflow-y-auto rounded-xl border border-line">
                {visibleProducts.slice(0, 20).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="flex w-full items-center justify-between gap-2 border-b border-line/60 px-3 py-2 text-left text-sm last:border-b-0 hover:bg-inset/60"
                    onClick={() => { addProduct(p); setSearch(""); }}
                  >
                    <span className="font-medium text-ink">{p.name}</span>
                    <span className="text-xs text-muted">
                      {p.sku} · {formatPaisa(p.retail_price_paisa)} · {p.base_unit}
                    </span>
                  </button>
                ))}
              </div>
            )}
            {search.trim() !== "" && visibleProducts.length === 0 && (
              <p className="text-sm text-muted">No products match this search.</p>
            )}

            {lines.length > 0 && (
              <div className="overflow-x-auto rounded-xl border border-line shadow-sm">
                <table className="w-full text-sm">
                  <thead className="bg-inset/60">
                    <tr>
                      <th className="px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Product</th>
                      <th className="px-3 py-2 text-right text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Qty</th>
                      <th className="px-3 py-2 text-right text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Cost Rs</th>
                      <th className="px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Batch</th>
                      <th className="px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">MFG</th>
                      <th className="px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Expiry (optional)</th>
                      <th className="px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Bin</th>
                      <th className="px-3 py-2 text-right text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Total</th>
                      <th className="px-3 py-2" aria-label="Remove line" />
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((l) => {
                      const qty = parseQty(l.qty);
                      const cost = rupeesToPaisa(l.costRs);
                      const total = qty !== null && cost !== null ? grnLineTotalPaisa({ qty, cost_paisa: cost }) : 0;
                      return (
                        <tr key={l.product.id} className="border-t border-line align-top">
                          <td className="px-3 py-2">
                            <span className="font-medium text-ink">{l.product.name}</span>
                            <span className="block text-xs text-faint">{l.product.sku} · {l.product.base_unit}</span>
                          </td>
                          <td className="px-3 py-2 text-right">
                            <input className="w-20 rounded-lg border border-line bg-inset px-2 py-1 text-right text-sm text-ink" inputMode="decimal" value={l.qty} onChange={(e) => updateLine(l.product.id, { qty: e.target.value })} aria-label={`Quantity for ${l.product.name}`} />
                          </td>
                          <td className="px-3 py-2 text-right">
                            <input className="w-24 rounded-lg border border-line bg-inset px-2 py-1 text-right text-sm text-ink" inputMode="decimal" value={l.costRs} onChange={(e) => updateLine(l.product.id, { costRs: e.target.value })} aria-label={`Cost for ${l.product.name}`} />
                          </td>
                          <td className="px-3 py-2">
                            <input className="w-28 rounded-lg border border-line bg-inset px-2 py-1 text-sm text-ink" value={l.batchNo} onChange={(e) => updateLine(l.product.id, { batchNo: e.target.value })} placeholder="e.g. B-2026-10" aria-label={`Batch number for ${l.product.name}`} />
                          </td>
                          <td className="px-3 py-2">
                            <input className="w-36 rounded-lg border border-line bg-inset px-2 py-1 text-sm text-ink" type="date" value={l.mfgDate} onChange={(e) => updateLine(l.product.id, { mfgDate: e.target.value })} aria-label={`MFG date for ${l.product.name}`} />
                          </td>
                          <td className="px-3 py-2">
                            <input className="w-36 rounded-lg border border-line bg-inset px-2 py-1 text-sm text-ink" type="date" value={l.expiryDate} onChange={(e) => updateLine(l.product.id, { expiryDate: e.target.value })} aria-label={`Expiry date for ${l.product.name}`} />
                          </td>
                          <td className="px-3 py-2">
                            <input className="w-20 rounded-lg border border-line bg-inset px-2 py-1 text-sm text-ink" value={l.bin} onChange={(e) => updateLine(l.product.id, { bin: e.target.value })} placeholder="Bin" aria-label={`Bin for ${l.product.name}`} />
                          </td>
                          <td className="px-3 py-2 text-right font-medium text-ink">{formatPaisa(total)}</td>
                          <td className="px-3 py-2 text-right">
                            <button type="button" className={btnGhostCls} onClick={() => setLines((cur) => cur.filter((x) => x.product.id !== l.product.id))} aria-label={`Remove ${l.product.name}`}>
                              ×
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {lines.length > 0 && (
              <p className="tnum rounded-lg bg-inset/60 px-3 py-2 text-sm font-semibold text-ink">
                Total: {formatPaisa(goodsTotal)} · {lines.length} item{lines.length === 1 ? "" : "s"}
              </p>
            )}

            <div className="flex gap-2 pt-1">
              <button type="submit" disabled={busy} className={`${btnCls} min-h-11 flex-1`}>
                {busy ? "Saving…" : "Confirm & Receive — add to stock"}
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
