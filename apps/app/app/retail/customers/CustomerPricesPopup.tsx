"use client";

// Per-customer price overrides popup (Train C, Nov 2026) —
// /retail/customers, per-row "Prices" button. The API already
// exists (GET/PUT /api/retail/customers/[id]/prices); this is the
// UI it never had, built on the owner's customizability rule:
// everything via POPUP with a shortcut method — the per-row
// Prices button opens this popup on the same screen (no
// navigation), and add / inline edit / one-tap delete all happen
// inside it.
//
// The popup works on a LOCAL copy of the override list: Add,
// inline edit and one-tap delete only change the local list;
// nothing is written until Save PUTs the whole list (the API is
// a wholesale replace — an empty list clears the overrides).
// Closing without saving discards. Saving needs an owner or
// supervisor with Price Control (the API enforces it); the list
// still loads for viewing under a cashier account.
import { useEffect, useMemo, useState } from "react";
import { apiGet, apiPut } from "@/lib/client";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import { formatPaisa, paisaToRupeesInput, rupeesToPaisa } from "@/lib/money";
import {
  buildOverrideDisplayRows,
  catalogPriceFor,
  overridesPutBody,
  removeOverrideRow,
  unitOptionsFor,
  upsertOverrideRow,
  type CustomerPriceApiOverride,
  type OverrideDisplayRow,
  type OverrideProduct,
} from "@/lib/retail-customer-price-overrides-ui";
import Modal from "../../components/Modal";
import { fetchProductsByIds } from "../components/usePagedProducts";
import {
  DialogCloseButton,
  EmptyNote,
  ErrorBox,
  btnCls,
  btnDangerCls,
  btnGhostCls,
  inputCls,
  selectCls,
} from "../../components/ui";

interface CustomerPricesPopupProps {
  customer: { id: string; name: string; phone: string };
  onClose: () => void;
}

const VISIBLE_MATCHES = 8;

export default function CustomerPricesPopup({ customer, onClose }: CustomerPricesPopupProps) {
  // (speed round 3) No whole-catalog download: override rows
  // resolve their products by id, and the Add search queries the
  // server (first 50 matches).
  const [matches, setMatches] = useState<OverrideProduct[]>([]);
  const [matchTotal, setMatchTotal] = useState(0);
  const [selectedProduct, setSelectedProduct] = useState<OverrideProduct | null>(null);
  const [rows, setRows] = useState<OverrideDisplayRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  // Add form: search -> pick a product -> unit -> price.
  const [search, setSearch] = useState("");
  const [selectedUnitId, setSelectedUnitId] = useState("");
  const [addPrice, setAddPrice] = useState("");
  const [addError, setAddError] = useState<string | null>(null);

  // Inline edit: one row at a time, price input in place.
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editPrice, setEditPrice] = useState("");
  const [editError, setEditError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const d = await apiGet<{ overrides: CustomerPriceApiOverride[] }>(
          `/api/retail/customers/${customer.id}/prices`,
        );
        const ids = [...new Set((d.overrides ?? []).map((o) => o.productId))];
        const products = ids.length
          ? await fetchProductsByIds<OverrideProduct>(ids)
          : [];
        if (cancelled) return;
        setRows(buildOverrideDisplayRows(d.overrides ?? [], products));
        setError(null);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Load failed");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [customer.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Server search for the Add form (debounced). An empty query
  // lists the first page of the catalog, as the old whole-list
  // search did.
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      const params = new URLSearchParams({ light: "1", totals: "0", limit: "50" });
      if (search.trim()) params.set("q", search.trim());
      apiGet<{ products: OverrideProduct[]; total: number }>(
        `/api/retail/products?${params.toString()}`,
      )
        .then((res) => {
          if (!live) return;
          setMatches(res.products ?? []);
          setMatchTotal(res.total ?? 0);
        })
        .catch(() => {
          if (live) {
            setMatches([]);
            setMatchTotal(0);
          }
        });
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [search]);
  const selectedUnitOptions = useMemo(
    () => (selectedProduct ? unitOptionsFor(selectedProduct) : []),
    [selectedProduct],
  );
  const selectedUnitIdOrNull = selectedUnitId === "" ? null : selectedUnitId;
  const existingForSelection = selectedProduct
    ? rows.find(
        (r) => r.productId === selectedProduct.id && r.unitId === selectedUnitIdOrNull,
      ) ?? null
    : null;

  function markDirty() {
    setDirty(true);
    setNotice(null);
  }

  function addOverride() {
    setAddError(null);
    if (!selectedProduct) {
      setAddError("Pick a product from the list first.");
      return;
    }
    const paisa = rupeesToPaisa(addPrice);
    if (paisa === null) {
      setAddError("Enter a valid price in rupees (0 or more, up to 2 decimals).");
      return;
    }
    setRows((prev) => upsertOverrideRow(prev, selectedProduct, selectedUnitIdOrNull, paisa));
    markDirty();
    setNotice(
      existingForSelection
        ? `Updated the price for “${selectedProduct.name}”. Press Save to apply.`
        : `Added “${selectedProduct.name}” at ${formatPaisa(paisa)}. Press Save to apply.`,
    );
    setSearch("");
    setSelectedProduct(null);
    setSelectedUnitId("");
    setAddPrice("");
  }

  function saveEdit(key: string) {
    const paisa = rupeesToPaisa(editPrice);
    if (paisa === null) {
      setEditError("Enter a valid price in rupees (0 or more, up to 2 decimals).");
      return;
    }
    setRows((prev) =>
      prev.map((r) => (r.key === key ? { ...r, overridePricePaisa: paisa } : r)),
    );
    setEditingKey(null);
    setEditError(null);
    markDirty();
    setNotice("Price updated. Press Save to apply.");
  }

  async function save() {
    setError(null);
    setNotice(null);
    setSaving(true);
    try {
      await apiPut(`/api/retail/customers/${customer.id}/prices`, overridesPutBody(rows));
      setDirty(false);
      setNotice(
        rows.length === 0
          ? `All price overrides cleared for “${customer.name}” — the catalog price now applies to everything.`
          : `${rows.length} price override${rows.length === 1 ? "" : "s"} saved for “${customer.name}”.`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay">
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Special prices for ${customer.name}`}
          className="max-h-[calc(100dvh-3rem)] w-full max-w-2xl overflow-y-auto rounded-2xl border border-line bg-panel p-5 shadow-2xl"
          onKeyDown={handleEnterToNextField}
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-bold text-ink">Special prices — {customer.name}</h2>
              <p className="mt-1 text-sm text-muted">
                {customer.phone} · These prices replace the catalog price at the counter for
                this customer only. An override of Rs 0 means free for this customer.
              </p>
            </div>
            <DialogCloseButton onClose={onClose} />
          </div>

          <ErrorBox error={error} onDismiss={() => setError(null)} />
          {notice && (
            <p className="mt-3 rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300">
              {notice}
            </p>
          )}

          {loading ? (
            <p className="mt-4 text-sm text-muted">Loading prices…</p>
          ) : (
            <>
              {/* Current overrides */}
              <div className="mt-4">
                {rows.length === 0 ? (
                  <EmptyNote>
                    No special prices yet. Add the first one below — the customer pays the
                    catalog price for everything until then.
                  </EmptyNote>
                ) : (
                  <ul className="divide-y divide-line rounded-xl border border-line">
                    {rows.map((r) => (
                      <li key={r.key} className="flex flex-wrap items-center gap-2 px-3.5 py-3">
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium text-ink">
                            {r.productName}
                            <span className="ml-2 text-xs font-normal text-muted">{r.unitName}</span>
                          </p>
                          <p className="text-xs text-muted">
                            Catalog{" "}
                            {r.catalogPricePaisa === null
                              ? "— (product removed)"
                              : formatPaisa(r.catalogPricePaisa)}
                          </p>
                        </div>
                        {editingKey === r.key ? (
                          <span className="flex flex-wrap items-center gap-2">
                            <input
                              className={inputCls}
                              style={{ marginTop: 0, width: 120, textAlign: "right" }}
                              type="text"
                              inputMode="decimal"
                              autoFocus
                              value={editPrice}
                              onChange={(e) => {
                                setEditPrice(e.target.value);
                                setEditError(null);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  saveEdit(r.key);
                                }
                              }}
                              aria-label={`Special price for ${r.productName} (${r.unitName})`}
                            />
                            <button
                              type="button"
                              className={btnCls}
                              onClick={() => saveEdit(r.key)}
                            >
                              Done
                            </button>
                            <button
                              type="button"
                              className={btnGhostCls}
                              onClick={() => {
                                setEditingKey(null);
                                setEditError(null);
                              }}
                            >
                              Cancel
                            </button>
                          </span>
                        ) : (
                          <span className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-ink">
                              {formatPaisa(r.overridePricePaisa)}
                            </span>
                            <button
                              type="button"
                              className={btnGhostCls}
                              onClick={() => {
                                setEditingKey(r.key);
                                setEditPrice(paisaToRupeesInput(r.overridePricePaisa));
                                setEditError(null);
                              }}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              className={btnDangerCls}
                              onClick={() => {
                                setRows((prev) => removeOverrideRow(prev, r.key));
                                markDirty();
                                setNotice(
                                  `Removed “${r.productName}”. Press Save to apply — or close without saving to keep it.`,
                                );
                              }}
                            >
                              Delete
                            </button>
                          </span>
                        )}
                        {editingKey === r.key && editError && (
                          <p className="w-full text-xs text-red-300">{editError}</p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Add a new override */}
              <div className="mt-5 rounded-xl border border-line bg-inset/40 p-4">
                <p className="text-sm font-semibold text-ink">Add a special price</p>
                <label className="mt-3 block text-sm text-muted">
                  Find a product
                  <input
                    className={inputCls}
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      setSelectedProduct(null);
                      setAddError(null);
                    }}
                    placeholder="Search by name, SKU or barcode"
                    aria-label="Search products"
                  />
                </label>
                {matches.length > 0 && (
                  <ul className="mt-2 divide-y divide-line rounded-xl border border-line">
                    {matches.slice(0, VISIBLE_MATCHES).map((p) => (
                      <li key={p.id}>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedProduct(p);
                            setSelectedUnitId("");
                            setAddError(null);
                          }}
                          className={`block w-full px-3.5 py-2.5 text-left text-sm transition hover:bg-raised ${
                            p.id === selectedProduct?.id ? "bg-raised font-medium text-ink" : "text-ink2"
                          }`}
                        >
                          {p.name}
                          <span className="block text-xs text-muted">
                            Catalog {formatPaisa(catalogPriceFor(p, null))}
                            {p.units.length > 0 && ` · ${p.units.length} unit${p.units.length === 1 ? "" : "s"}`}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {matchTotal > VISIBLE_MATCHES && (
                  <p className="mt-1 text-xs text-muted">
                    {matchTotal - VISIBLE_MATCHES} more — keep typing to narrow down.
                  </p>
                )}
                {search.trim() !== "" && matches.length === 0 && (
                  <p className="mt-2 text-sm text-muted">
                    No products match “{search.trim()}”. Add the product in the catalog first.
                  </p>
                )}
                {selectedProduct && (
                  <div className="mt-3 grid gap-3 sm:grid-cols-3">
                    <label className="text-sm text-muted">
                      Unit
                      <select
                        className={selectCls}
                        value={selectedUnitId}
                        onChange={(e) => setSelectedUnitId(e.target.value)}
                      >
                        {selectedUnitOptions.map((o) => (
                          <option key={o.id ?? "base"} value={o.id ?? ""}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="text-sm text-muted">
                      Special price (Rs)
                      <input
                        className={inputCls}
                        type="text"
                        inputMode="decimal"
                        value={addPrice}
                        onChange={(e) => {
                          setAddPrice(e.target.value);
                          setAddError(null);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            addOverride();
                          }
                        }}
                        placeholder={
                          existingForSelection
                            ? paisaToRupeesInput(existingForSelection.overridePricePaisa)
                            : "e.g. 400"
                        }
                        aria-label={`Special price for ${selectedProduct.name}`}
                      />
                    </label>
                    <span className="flex items-end">
                      <button type="button" className={btnCls} onClick={addOverride}>
                        {existingForSelection ? "Update override" : "Add override"}
                      </button>
                    </span>
                  </div>
                )}
                <ErrorBox error={addError} onDismiss={() => setAddError(null)} />
              </div>

              <div className="mt-5 flex flex-wrap items-center gap-2">
                <button type="button" className={btnCls} disabled={saving || !dirty} onClick={() => void save()}>
                  {saving ? "Saving…" : "Save special prices"}
                </button>
                <button
                  type="button"
                  className={btnGhostCls}
                  disabled={saving || rows.length === 0}
                  onClick={() => {
                    if (!confirm(`Clear every special price for “${customer.name}”? The customer will pay the catalog price for everything.`)) return;
                    setRows([]);
                    markDirty();
                    setNotice("All overrides removed from the list. Press Save to apply.");
                  }}
                >
                  Clear all
                </button>
                <button type="button" className={btnGhostCls} onClick={onClose}>
                  Close
                </button>
                {dirty && <span className="text-sm text-muted">Unsaved changes.</span>}
              </div>
              <p className="mt-3 text-xs leading-relaxed text-muted">
                Changes apply only when you press Save — close without saving to discard them.
                Saving needs an owner or supervisor with Price Control; otherwise the save
                will say so and nothing changes.
              </p>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
