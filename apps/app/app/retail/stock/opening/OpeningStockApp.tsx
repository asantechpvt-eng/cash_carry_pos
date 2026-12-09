"use client";

// Retail Opening Stock (171, Candela C3) — the dedicated opening
// entry, separate from GRN. One entry creates the record AND puts
// the stock on hand in one step (same batch merge as a GRN: same
// product + batch + expiry sums). Lines can be typed in one by one
// or imported from a CSV file (sku, qty, cost_rs, batch_no,
// expiry_date) — the import is previewed first and nothing is
// written until the user confirms.
import { useCallback, useEffect, useRef, useState } from "react";
import { apiGet, apiPost } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import { formatPaisa, rupeesToPaisa } from "@/lib/money";
import { parseOpeningCsv, type OpeningCsvLine } from "@/lib/retail-candela-c3";
import { FilterPicker, type PickerOption } from "../../components/PremiumFilterBar";
import { fetchProductsByCodes } from "../../components/usePagedProducts";
import {
  Card,
  EmptyNote,
  ErrorBox,
  PageHeader,
  btnCls,
  btnGhostCls,
  inputCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  thCls,
  thNumCls,
  theadCls,
  trCls,
} from "../../../components/ui";

interface OpeningRow {
  id: string;
  reference: string;
  note: string | null;
  created_by_name: string | null;
  created_at: string;
  line_count: number;
  total_qty: number;
  total_cost_paisa: number;
}

interface CatalogProduct {
  id: string;
  name: string;
  sku: string;
  barcode: string | null;
  base_unit: string;
  alt_barcodes?: { barcode: string }[];
}

interface LocationRow {
  id: string;
  name: string;
  branch_name: string | null;
  is_active: boolean;
}

interface FormLine {
  key: number;
  productId: string;
  productName: string;
  productSku: string;
  qty: string;
  costRs: string;
  batchNo: string;
  expiryDate: string;
}

let nextKey = 1;

export default function OpeningStockApp() {
  const [entries, setEntries] = useState<OpeningRow[] | null>(null);
  const [locations, setLocations] = useState<LocationRow[] | null>(null);
  const [branchScoped, setBranchScoped] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [lines, setLines] = useState<FormLine[]>([]);
  const [note, setNote] = useState("");
  const [locationId, setLocationId] = useState("");
  const [saving, setSaving] = useState(false);
  const [csvPreview, setCsvPreview] = useState<{
    lines: OpeningCsvLine[];
    errors: string[];
    unresolved: string[];
  } | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiGet<{ openingStock: OpeningRow[] }>("/api/retail/opening-stock");
      setEntries(res.openingStock ?? []);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  // Header refresh button: re-fetch opening stock in place.
  useRetailRefresh(() => load());

  useEffect(() => {
    void load();
    void (async () => {
      try {
        const me = await apiGet<{ businessType?: string }>("/api/me");
        // Retail is branch-scoped too since Dec 8, 2026 (Branch
        // Switcher) — the server refuses a location-free post for
        // retail, so the picker must show there as well.
        const scoped =
          me.businessType === "bakery" ||
          me.businessType === "department_store" ||
          me.businessType === "retail";
        setBranchScoped(scoped);
        if (scoped) {
          const locs = await apiGet<{ locations: LocationRow[] }>("/api/retail/locations");
          const active = (locs.locations ?? []).filter((l) => l.is_active);
          setLocations(active);
          if (active.length > 0) setLocationId(active[0].id);
        }
      } catch {
        /* location picker stays hidden — the API enforces the rule */
      }
    })();
  }, [load]);

  // (speed round 3) No whole-catalog download: the line picker
  // searches server-side, and a CSV import resolves its SKUs with
  // one exact codes lookup. Rows seen by either path are cached
  // by code for the import preview.
  const productByCodeRef = useRef(new Map<string, CatalogProduct>());
  const searchProducts = useCallback(async (q: string): Promise<PickerOption[]> => {
    const params = new URLSearchParams({ light: "1", totals: "0", limit: "50" });
    if (q.trim()) params.set("q", q.trim());
    try {
      const res = await apiGet<{ products: CatalogProduct[] }>(
        `/api/retail/products?${params.toString()}`,
      );
      return (res.products ?? []).map((p) => {
        productByCodeRef.current.set(p.id, p);
        return { id: p.id, label: p.name, sub: p.sku };
      });
    } catch {
      return [];
    }
  }, []);

  function addLine() {
    setLines((cur) => [
      ...cur,
      { key: nextKey++, productId: "", productName: "", productSku: "", qty: "1", costRs: "", batchNo: "", expiryDate: "" },
    ]);
  }

  function updateLine(key: number, patch: Partial<FormLine>) {
    setLines((cur) => cur.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  function removeLine(key: number) {
    setLines((cur) => cur.filter((l) => l.key !== key));
  }

  async function importCsv(file: File) {
    const text = await file.text();
    const parsed = parseOpeningCsv(text);
    // Exact SKU/barcode/alt-barcode lookup for just the file's
    // codes — the same match the old whole-catalog map made.
    const found = await fetchProductsByCodes<CatalogProduct>(
      parsed.lines.map((l) => l.sku.trim()),
    ).catch(() => [] as CatalogProduct[]);
    const byCode = new Map<string, CatalogProduct>();
    for (const p of found) {
      byCode.set(p.sku.trim().toLowerCase(), p);
      if (p.barcode) byCode.set(p.barcode.trim().toLowerCase(), p);
      for (const a of p.alt_barcodes ?? []) {
        if (!byCode.has(a.barcode.trim().toLowerCase())) {
          byCode.set(a.barcode.trim().toLowerCase(), p);
        }
      }
      productByCodeRef.current.set(p.id, p);
    }
    const resolved: OpeningCsvLine[] = [];
    const unresolved: string[] = [];
    for (const line of parsed.lines) {
      const product = byCode.get(line.sku.trim().toLowerCase());
      if (product) {
        productByCodeRef.current.set(line.sku.trim().toLowerCase(), product);
        resolved.push(line);
      } else unresolved.push(line.sku);
    }
    setCsvPreview({ lines: resolved, errors: parsed.errors, unresolved });
  }

  function confirmCsvImport() {
    if (!csvPreview) return;
    const additions: FormLine[] = csvPreview.lines.map((l) => {
      const product = productByCodeRef.current.get(l.sku.trim().toLowerCase());
      return {
        key: nextKey++,
        productId: product?.id ?? "",
        productName: product?.name ?? "",
        productSku: product?.sku ?? "",
        qty: String(l.qty),
        costRs: (l.costPaisa / 100).toString(),
        batchNo: l.batchNo === "OPENING" ? "" : l.batchNo,
        expiryDate: l.expiryDate ?? "",
      };
    });
    setLines((cur) => [...cur, ...additions]);
    setCsvPreview(null);
  }

  async function submit() {
    const filled = lines.filter((l) => l.productId !== "");
    if (filled.length === 0) {
      setError("Add at least one product line.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const payload = filled.map((l) => {
        const qty = Number(l.qty);
        const costPaisa = rupeesToPaisa(l.costRs.trim() === "" ? "0" : l.costRs.trim());
        if (!Number.isFinite(qty) || qty <= 0) throw new Error("Every line quantity must be more than 0.");
        if (costPaisa === null) throw new Error("Every line cost must be a valid amount in rupees.");
        return {
          productId: l.productId,
          qty,
          costPaisa,
          batchNo: l.batchNo.trim() === "" ? undefined : l.batchNo.trim(),
          expiryDate: l.expiryDate === "" ? undefined : l.expiryDate,
        };
      });
      await apiPost("/api/retail/opening-stock", {
        lines: payload,
        note: note.trim() === "" ? undefined : note.trim(),
        locationId: branchScoped && locationId ? locationId : undefined,
      });
      setShowNew(false);
      setLines([]);
      setNote("");
      setCsvPreview(null);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Opening Stock"
        subtitle="Record the stock already in the shop when you start — separate from GRN. Each entry puts the quantities on hand at once, with their batch and cost, so on-hand quantities and average cost are right from day one."
        back={{ href: "/retail/stock", label: "Stock", iconOnly: true }}
        actions={
          <button
            type="button"
            className={btnCls}
            onClick={() => {
              setShowNew(true);
              if (lines.length === 0) addLine();
            }}
          >
            New opening stock
          </button>
        }
      />
      <div className="retail-scroll space-y-4">
      <ErrorBox error={error} onDismiss={() => setError(null)} />

      {showNew && (
        <Card title="New opening stock">
          <div className="space-y-4" onKeyDown={(e) => handleEnterToNextField(e, () => void submit())}>
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>Product</th>
                    <th className={thNumCls}>Qty</th>
                    <th className={thNumCls}>Cost (Rs)</th>
                    <th className={thCls}>Batch no.</th>
                    <th className={thCls}>Expiry</th>
                    <th className={thCls}> </th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((line) => (
                    <tr key={line.key} className={trCls}>
                      <td className={tdCls}>
                        <FilterPicker
                          label="Product"
                          placeholder="Search by name, SKU or barcode"
                          options={[]}
                          searchOptions={searchProducts}
                          value={
                            line.productId
                              ? { id: line.productId, label: line.productName, sub: line.productSku }
                              : null
                          }
                          onPick={(o) =>
                            updateLine(line.key, {
                              productId: o.id,
                              productName: o.label,
                              productSku: o.sub ?? "",
                            })
                          }
                          onClear={() =>
                            updateLine(line.key, { productId: "", productName: "", productSku: "" })
                          }
                          ariaLabel="Product"
                        />
                      </td>
                      <td className={tdNumCls}>
                        <input className={`${inputCls} w-24 text-right`} type="number" min="0" step="any" value={line.qty} onChange={(e) => updateLine(line.key, { qty: e.target.value })} aria-label="Quantity" />
                      </td>
                      <td className={tdNumCls}>
                        <input className={`${inputCls} w-28 text-right`} type="number" min="0" step="any" value={line.costRs} onChange={(e) => updateLine(line.key, { costRs: e.target.value })} placeholder="0" aria-label="Cost in rupees" />
                      </td>
                      <td className={tdCls}>
                        <input className={`${inputCls} w-32`} value={line.batchNo} onChange={(e) => updateLine(line.key, { batchNo: e.target.value })} placeholder="OPENING" aria-label="Batch number" />
                      </td>
                      <td className={tdCls}>
                        <input className={inputCls} type="date" value={line.expiryDate} onChange={(e) => updateLine(line.key, { expiryDate: e.target.value })} aria-label="Expiry date" />
                      </td>
                      <td className={tdCls}>
                        <button type="button" className={btnGhostCls} onClick={() => removeLine(line.key)}>
                          Remove
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" className={btnGhostCls} onClick={addLine}>
                + Add line
              </button>
              <label className={`${btnGhostCls} cursor-pointer`}>
                Import CSV…
                <input
                  type="file"
                  accept=".csv,text/csv"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void importCsv(file);
                    e.target.value = "";
                  }}
                />
              </label>
              <span className="text-xs text-muted">CSV columns: sku, qty, cost_rs, batch_no, expiry_date</span>
            </div>

            {csvPreview && (
              <Card title="CSV preview — nothing is saved yet">
                {csvPreview.errors.length > 0 && (
                  <div className="mb-3 space-y-1">
                    {csvPreview.errors.map((e) => (
                      <p key={e} className="text-sm text-red-400">
                        {e}
                      </p>
                    ))}
                  </div>
                )}
                {csvPreview.unresolved.length > 0 && (
                  <p className="mb-3 text-sm text-amber-400">
                    Not found in the catalog (skipped): {csvPreview.unresolved.join(", ")}
                  </p>
                )}
                {csvPreview.lines.length === 0 ? (
                  <EmptyNote>No usable rows in this file.</EmptyNote>
                ) : (
                  <>
                    <p className="mb-2 text-sm text-muted">
                      {csvPreview.lines.length} row{csvPreview.lines.length === 1 ? "" : "s"} ready to add.
                    </p>
                    <div className="mb-3 space-y-1">
                      {csvPreview.lines.map((l, i) => (
                        <p key={`${l.sku}-${i}`} className="text-sm text-muted">
                          {l.sku} — {l.qty} × {formatPaisa(l.costPaisa)}
                          {l.batchNo !== "OPENING" ? ` · Batch ${l.batchNo}` : ""}
                          {l.expiryDate ? ` · Exp ${l.expiryDate}` : ""}
                        </p>
                      ))}
                    </div>
                    <div className="flex gap-3">
                      <button type="button" className={btnCls} onClick={confirmCsvImport}>
                        Add these lines
                      </button>
                      <button type="button" className={btnGhostCls} onClick={() => setCsvPreview(null)}>
                        Discard
                      </button>
                    </div>
                  </>
                )}
              </Card>
            )}

            {branchScoped && locations !== null && locations.length > 0 && (
              <label className="block max-w-xl text-sm text-muted">
                Receiving location
                <select className={`${inputCls} mt-1`} value={locationId} onChange={(e) => setLocationId(e.target.value)} aria-label="Receiving location">
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                      {l.branch_name ? ` — ${l.branch_name}` : ""}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="block max-w-xl text-sm text-muted">
              Note (optional)
              <input className={`${inputCls} mt-1`} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Opening balances, 21 Nov" aria-label="Note" />
            </label>
            <div className="flex gap-3">
              <button type="button" className={btnCls} disabled={saving} onClick={() => void submit()}>
                {saving ? "Saving…" : "Save opening stock"}
              </button>
              <button
                type="button"
                className={btnGhostCls}
                onClick={() => {
                  setShowNew(false);
                  setCsvPreview(null);
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        </Card>
      )}

      <Card title="Opening stock entries">
        {entries === null && !error && <p className="text-sm text-muted">Loading entries…</p>}
        {entries !== null && entries.length === 0 && (
          <EmptyNote>No opening stock yet. Add the stock already in the shop above — it lands on hand at once.</EmptyNote>
        )}
        {entries !== null && entries.length > 0 && (
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Reference</th>
                  <th className={thNumCls}>Lines</th>
                  <th className={thNumCls}>Total qty</th>
                  <th className={thNumCls}>Total cost</th>
                  <th className={thCls}>By</th>
                  <th className={thCls}>When</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((e) => (
                  <tr key={e.id} className={trCls}>
                    <td className={tdCls}>
                      {e.reference}
                      {e.note && <span className="block text-xs text-muted">{e.note}</span>}
                    </td>
                    <td className={tdNumCls}>{e.line_count}</td>
                    <td className={tdNumCls}>{e.total_qty}</td>
                    <td className={tdNumCls}>{formatPaisa(e.total_cost_paisa)}</td>
                    <td className={tdCls}>{e.created_by_name ?? "—"}</td>
                    <td className={tdCls}>{new Date(e.created_at).toLocaleDateString("en-PK")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      </div>
    </div>
  );
}
