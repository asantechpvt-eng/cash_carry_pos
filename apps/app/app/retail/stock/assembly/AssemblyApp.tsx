"use client";

// Retail Product Assembly (171, Candela C3) — assemble a finished
// product from its bill of materials (components consumed FEFO, the
// finished product produced at the rolled-up cost) and reverse an
// assembly exactly. The BOM itself is defined on the product form
// (Assembly section, assembly products only); this page runs the
// assemble / unassemble actions and keeps the history.
import { useCallback, useEffect, useMemo, useState } from "react";
import { apiGet, apiPost } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import { formatPaisa } from "@/lib/money";
import {
  Card,
  EmptyNote,
  ErrorBox,
  PageHeader,
  Pill,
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

interface AssemblyRow {
  id: string;
  assembly_no: string;
  product_id: string;
  product_name: string;
  product_sku: string;
  qty: number;
  unit_cost_paisa: number;
  total_cost_paisa: number;
  status: "completed" | "reversed";
  note: string | null;
  created_by_name: string | null;
  created_at: string;
  reversed_at: string | null;
}

interface CatalogProduct {
  id: string;
  name: string;
  sku: string;
  product_type?: string;
  is_active: boolean;
}

interface BomLine {
  component_product_id: string;
  component_name: string;
  component_sku: string;
  qty: number;
  stock_qty: number;
}

interface LocationRow {
  id: string;
  name: string;
  branch_name: string | null;
  is_active: boolean;
}

export default function AssemblyApp() {
  const [assemblies, setAssemblies] = useState<AssemblyRow[] | null>(null);
  const [products, setProducts] = useState<CatalogProduct[] | null>(null);
  const [locations, setLocations] = useState<LocationRow[] | null>(null);
  const [branchScoped, setBranchScoped] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [pickedProductId, setPickedProductId] = useState("");
  const [bom, setBom] = useState<BomLine[] | null>(null);
  const [bomError, setBomError] = useState<string | null>(null);
  const [qty, setQty] = useState("1");
  const [note, setNote] = useState("");
  const [locationId, setLocationId] = useState("");
  const [saving, setSaving] = useState(false);
  const [reversingId, setReversingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiGet<{ assemblies: AssemblyRow[] }>("/api/retail/assembly");
      setAssemblies(res.assemblies ?? []);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  // Header refresh button: re-fetch assemblies in place.
  useRetailRefresh(() => load());

  useEffect(() => {
    void load();
    void (async () => {
      try {
        // (speed round 3) Only assembly-type active products —
        // the whole catalog no longer downloads to fill this
        // picker. Paged in 500s so a large assembly catalog
        // still lists completely.
        const all: CatalogProduct[] = [];
        let offset = 0;
        for (;;) {
          const res = await apiGet<{ products: CatalogProduct[]; total: number }>(
            `/api/retail/products?light=1&totals=0&product_type=assembly&active=1&limit=500&offset=${offset}`,
          );
          all.push(...(res.products ?? []));
          offset += (res.products ?? []).length;
          if (offset >= (res.total ?? 0) || (res.products ?? []).length === 0) break;
        }
        setProducts(all);
      } catch {
        /* the list still renders without the picker */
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

  const assemblyProducts = useMemo(
    () => (products ?? []).filter((p) => p.product_type === "assembly" && p.is_active),
    [products],
  );

  async function pickProduct(id: string) {
    setPickedProductId(id);
    setBom(null);
    setBomError(null);
    if (!id) return;
    try {
      const res = await apiGet<{ bom: BomLine[] }>(`/api/retail/products/${id}/bom`);
      setBom(res.bom ?? []);
      if ((res.bom ?? []).length === 0) {
        setBomError("This product has no bill of materials yet — define it on the product form first.");
      }
    } catch (e) {
      setBomError((e as Error).message);
    }
  }

  async function submitAssemble() {
    if (!pickedProductId) {
      setError("Pick an assembly product first.");
      return;
    }
    const qtyNum = Number(qty);
    if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
      setError("Quantity must be more than 0.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await apiPost("/api/retail/assembly", {
        productId: pickedProductId,
        qty: qtyNum,
        note: note.trim() === "" ? undefined : note.trim(),
        locationId: branchScoped && locationId ? locationId : undefined,
      });
      setShowNew(false);
      setPickedProductId("");
      setBom(null);
      setQty("1");
      setNote("");
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function reverseAssembly(row: AssemblyRow) {
    if (
      !window.confirm(
        `Reverse ${row.assembly_no} (${row.product_name} × ${row.qty})? The produced stock is deducted and the components return to stock exactly as they were.`,
      )
    ) {
      return;
    }
    setReversingId(row.id);
    setError(null);
    try {
      await apiPost(`/api/retail/assembly/${row.id}/unassemble`, {});
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setReversingId(null);
    }
  }

  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Product Assembly"
        subtitle="Assemble a finished product from its bill of materials — components are consumed first-expiry-first-out and the finished product is produced at the rolled-up component cost. Reversing an assembly puts every component back exactly as it was."
        back={{ href: "/retail/stock", label: "Stock", iconOnly: true }}
        actions={
          <button type="button" className={btnCls} onClick={() => setShowNew(true)}>
            New assembly
          </button>
        }
      />
      <div className="retail-scroll space-y-4">
      <ErrorBox error={error} onDismiss={() => setError(null)} />

      {showNew && (
        <Card title="New assembly">
          <div className="max-w-xl space-y-4" onKeyDown={(e) => handleEnterToNextField(e, () => void submitAssemble())}>
            <label className="block text-sm text-muted">
              Finished product
              <select
                className={`${inputCls} mt-1`}
                value={pickedProductId}
                onChange={(e) => void pickProduct(e.target.value)}
                aria-label="Finished product"
              >
                <option value="">Pick an assembly product…</option>
                {assemblyProducts.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.sku})
                  </option>
                ))}
              </select>
            </label>
            {assemblyProducts.length === 0 && (
              <p className="text-sm text-muted">
                No assembly products yet — set a product&apos;s type to Assembly on the product form first.
              </p>
            )}
            {bomError && <p className="text-sm text-red-400">{bomError}</p>}
            {bom !== null && bom.length > 0 && (
              <div>
                <p className="mb-2 text-sm font-medium text-ink">Bill of materials — per finished unit</p>
                <div className="space-y-1">
                  {bom.map((line) => (
                    <p key={line.component_product_id} className="text-sm text-muted">
                      {line.component_name} ({line.component_sku}) — {line.qty} per unit · {line.stock_qty} on hand
                    </p>
                  ))}
                </div>
              </div>
            )}
            <label className="block text-sm text-muted">
              Quantity to assemble
              <input
                className={`${inputCls} mt-1`}
                type="number"
                min="0"
                step="any"
                value={qty}
                onChange={(e) => setQty(e.target.value)}
                aria-label="Quantity to assemble"
              />
            </label>
            {branchScoped && locations !== null && locations.length > 0 && (
              <label className="block text-sm text-muted">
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
            <label className="block text-sm text-muted">
              Note (optional)
              <input className={`${inputCls} mt-1`} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Gift hamper batch" aria-label="Note" />
            </label>
            <div className="flex gap-3">
              <button
                type="button"
                className={btnCls}
                disabled={saving || !pickedProductId || bom === null || bom.length === 0}
                onClick={() => void submitAssemble()}
              >
                {saving ? "Assembling…" : "Assemble"}
              </button>
              <button type="button" className={btnGhostCls} onClick={() => setShowNew(false)}>
                Cancel
              </button>
            </div>
          </div>
        </Card>
      )}

      <Card title="Assemblies">
        {assemblies === null && !error && <p className="text-sm text-muted">Loading assemblies…</p>}
        {assemblies !== null && assemblies.length === 0 && (
          <EmptyNote>No assemblies yet. Pick a finished product above to assemble your first batch.</EmptyNote>
        )}
        {assemblies !== null && assemblies.length > 0 && (
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>No.</th>
                  <th className={thCls}>Product</th>
                  <th className={thNumCls}>Qty</th>
                  <th className={thNumCls}>Unit cost</th>
                  <th className={thNumCls}>Total cost</th>
                  <th className={thCls}>Status</th>
                  <th className={thCls}>By</th>
                  <th className={thCls}>When</th>
                  <th className={thCls}> </th>
                </tr>
              </thead>
              <tbody>
                {assemblies.map((a) => (
                  <tr key={a.id} className={trCls}>
                    <td className={tdCls}>{a.assembly_no}</td>
                    <td className={tdCls}>
                      {a.product_name}
                      <span className="block text-xs text-muted">{a.product_sku}</span>
                    </td>
                    <td className={tdNumCls}>{a.qty}</td>
                    <td className={tdNumCls}>{formatPaisa(a.unit_cost_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(a.total_cost_paisa)}</td>
                    <td className={tdCls}>
                      <Pill tone={a.status === "completed" ? "green" : "neutral"}>
                        {a.status === "completed" ? "Completed" : "Reversed"}
                      </Pill>
                    </td>
                    <td className={tdCls}>{a.created_by_name ?? "—"}</td>
                    <td className={tdCls}>{new Date(a.created_at).toLocaleDateString("en-PK")}</td>
                    <td className={tdCls}>
                      {a.status === "completed" && (
                        <button
                          type="button"
                          className={btnGhostCls}
                          disabled={reversingId === a.id}
                          onClick={() => void reverseAssembly(a)}
                        >
                          {reversingId === a.id ? "Reversing…" : "Unassemble"}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <p className="text-sm text-muted">
        An assembly can only be reversed while its produced stock is still on hand — once any of it is
        sold, the reversal is refused and the assembly stays in history.
      </p>
      </div>
    </div>
  );
}
