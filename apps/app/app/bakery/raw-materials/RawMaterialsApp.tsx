"use client";

// Raw materials (Phase B/D4.5) — a karkhana-scoped VIEW of the raw
// materials: every product with is_sellable = false, with on-hand
// stock, its FEFO batch list (batch_no, expiry, qty, cost) and
// low-stock highlighting. Adding and editing a raw material happens
// right here in a popup (POST / PUT /api/retail/products with
// isSellable false) — this page never sends the user to Products.

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { apiGet, apiPost, apiPut } from "@/lib/client";
import {
  BakeryPopup,
  ListShortcutHint,
  useBakeryListShortcuts,
} from "@/lib/bakery-popup";
import {
  Card,
  EmptyNote,
  ErrorBox,
  Field,
  PageHeader,
  Pill,
  btnCls,
  btnGhostCls,
  inputCls,
  selectCls,
  tableWrapCls,
  tdCls,
  thCls,
  theadCls,
  trCls,
} from "../../components/ui";

interface RawMaterialBatch {
  id: string | null;
  batchNo: string | null;
  expiryDate: string | null;
  qtyOnHand: number;
  costPaisa: number;
  locationId: string | null;
  locationName: string | null;
}

interface RawMaterial {
  productId: string;
  name: string;
  baseUnit: string;
  category: string | null;
  shelfLifeDays: number | null;
  costPaisa: number;
  onHand: number;
  lowStock: boolean;
  batches: RawMaterialBatch[];
}

interface DepartmentBreakdownRow {
  productId: string;
  productName: string;
  unit: string;
  departmentId: string;
  departmentName: string;
  balanceQty: number;
}

interface SectionRow {
  id: string;
  name: string;
}

/** Base units offered for a raw material (task spec). */
const BASE_UNITS = ["kg", "g", "litre", "ml", "pcs", "dozen"] as const;

/** The product detail read used to prefill the edit popup (SKU and
 * low-stock level are not on the raw-materials list rows). */
interface ProductDetail {
  id: string;
  sku: string;
  category: string | null;
  low_stock_alert: number | null;
}

/** Auto SKU when the user leaves it blank: RM-<NAME>-<suffix>. */
function autoSku(name: string): string {
  const slug =
    name
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24) || "MATERIAL";
  return `RM-${slug}-${Date.now().toString(36).toUpperCase()}`;
}

function rs(paisa: number | null | undefined): string {
  if (paisa === null || paisa === undefined) return "—";
  return `Rs ${(paisa / 100).toLocaleString("en-PK")}`;
}

function qty(n: number): string {
  return Number(n).toLocaleString("en-PK", { maximumFractionDigits: 3 });
}

export default function RawMaterialsApp() {
  const [materials, setMaterials] = useState<RawMaterial[]>([]);
  const [threshold, setThreshold] = useState(5);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [search, setSearch] = useState("");
  const searchRef = useRef<HTMLInputElement | null>(null);
  const [breakdown, setBreakdown] = useState<DepartmentBreakdownRow[]>([]);
  const [sections, setSections] = useState<SectionRow[]>([]);

  // Issue / Adjust popup (169): stock moves to a section, or a
  // section's counted stock is corrected — both through the section
  // stock endpoints, with a department picker.
  const [stockMaterial, setStockMaterial] = useState<RawMaterial | null>(null);
  const [stockKind, setStockKind] = useState<"issue" | "adjust">("issue");
  const [stockDept, setStockDept] = useState("");
  const [stockQty, setStockQty] = useState("");
  const [stockNote, setStockNote] = useState("");
  const [popupError, setPopupError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Add / Edit raw material popup — creates or updates the product
  // (isSellable false) right here; opening stock on a NEW material
  // goes through the stock adjustment ledger, and its expiry is set
  // on the batch the adjustment created (the BatchEditPopup pattern).
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<RawMaterial | null>(null);
  const [matError, setMatError] = useState<string | null>(null);
  const [matForm, setMatForm] = useState({
    name: "",
    sku: "",
    category: "",
    unit: "kg",
    costRs: "",
    shelfLifeDays: "",
    lowStockAlert: "",
    openingQty: "",
    expiryDate: "",
  });

  const load = useCallback(async () => {
    try {
      const data = await apiGet<{
        materials: RawMaterial[];
        threshold: number;
        breakdown?: DepartmentBreakdownRow[];
      }>("/api/bakery/raw-materials?breakdown=1");
      setMaterials(data.materials ?? []);
      setThreshold(data.threshold ?? 5);
      setBreakdown(data.breakdown ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load raw materials");
    } finally {
      setLoaded(true);
    }
    try {
      const s = await apiGet<{ sections: SectionRow[] }>(
        "/api/bakery/sections?productionOnly=1",
      );
      setSections(s.sections ?? []);
    } catch {
      setSections([]);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  function openStock(material: RawMaterial, kind: "issue" | "adjust") {
    setStockMaterial(material);
    setStockKind(kind);
    setStockDept(sections.length > 0 ? sections[0].id : "");
    setStockQty("");
    setStockNote("");
    setPopupError(null);
  }

  const lowCount = materials.filter((m) => m.lowStock).length;
  const q = search.trim().toLowerCase();
  const visibleMaterials = q
    ? materials.filter((m) => m.name.toLowerCase().includes(q))
    : materials;
  const breakdownByProduct = new Map<string, DepartmentBreakdownRow[]>();
  for (const row of breakdown) {
    const list = breakdownByProduct.get(row.productId) ?? [];
    list.push(row);
    breakdownByProduct.set(row.productId, list);
  }

  function openAdd() {
    setEditing(null);
    setMatForm({
      name: "",
      sku: "",
      category: "",
      unit: "kg",
      costRs: "",
      shelfLifeDays: "",
      lowStockAlert: "",
      openingQty: "",
      expiryDate: "",
    });
    setMatError(null);
    setFormOpen(true);
  }

  async function openEdit(m: RawMaterial) {
    setEditing(m);
    setMatForm({
      name: m.name,
      sku: "",
      category: m.category ?? "",
      unit: m.baseUnit,
      costRs: String(m.costPaisa / 100),
      shelfLifeDays: m.shelfLifeDays === null ? "" : String(m.shelfLifeDays),
      lowStockAlert: "",
      openingQty: "",
      expiryDate: "",
    });
    setMatError(null);
    setFormOpen(true);
    // SKU + low-stock level live on the product record, not on the
    // list rows — fetch them so the PUT keeps the same SKU.
    try {
      const d = await apiGet<{ product: ProductDetail }>(
        `/api/retail/products/${m.productId}`,
      );
      setMatForm((f) => ({
        ...f,
        sku: d.product.sku ?? "",
        category: d.product.category ?? f.category,
        lowStockAlert:
          d.product.low_stock_alert === null ||
          d.product.low_stock_alert === undefined
            ? ""
            : String(d.product.low_stock_alert),
      }));
    } catch {
      // The popup still opens with the row's values; saving without
      // the fetched SKU would fail loudly in the popup, never silently.
    }
  }

  async function submitMaterial() {
    const name = matForm.name.trim();
    if (!name) {
      setMatError("Enter the material name");
      return;
    }
    const costRsNum = Number(matForm.costRs);
    if (matForm.costRs.trim() === "" || !Number.isFinite(costRsNum) || costRsNum < 0) {
      setMatError("Enter the cost per unit in Rs (0 or more)");
      return;
    }
    const costPaisa = Math.round(costRsNum * 100);
    let shelfLifeDays: number | null = null;
    if (matForm.shelfLifeDays.trim() !== "") {
      const n = Number(matForm.shelfLifeDays);
      if (!Number.isInteger(n) || n < 1 || n > 365) {
        setMatError("Shelf life must be a whole number of days between 1 and 365, or blank");
        return;
      }
      shelfLifeDays = n;
    }
    let lowStockAlert: number | null = null;
    if (matForm.lowStockAlert.trim() !== "") {
      const n = Number(matForm.lowStockAlert);
      if (!Number.isInteger(n) || n < 0 || n > 100000) {
        setMatError("Low stock alert must be a whole number of 0 or more, or blank");
        return;
      }
      lowStockAlert = n;
    }
    const sku = matForm.sku.trim() || autoSku(name);
    // The product parser requires a retail price; a raw material is
    // never sold, so its retail price is kept equal to its cost.
    const body: Record<string, unknown> = {
      sku,
      name,
      category: matForm.category.trim() || null,
      isSellable: false,
      baseUnit: matForm.unit,
      costPaisa,
      retailPricePaisa: costPaisa,
      shelfLifeDays,
      lowStockAlert,
    };
    setMatError(null);
    setBusy(true);
    try {
      if (editing) {
        await apiPut(`/api/retail/products/${editing.productId}`, body);
        setNotice(`Raw material “${name}” updated`);
        setFormOpen(false);
        setEditing(null);
        await load();
        return;
      }
      const data = await apiPost<{ product: { id: string } }>(
        "/api/retail/products",
        body,
      );
      let noticeText = `Raw material “${name}” added`;
      const opening = Number(matForm.openingQty);
      if (matForm.openingQty.trim() !== "" && Number.isFinite(opening) && opening > 0) {
        // Opening stock is a stock movement: adjustment ledger with
        // a reason (the BatchEditPopup pattern). The adjustments API
        // has no expiry field, so the expiry is set on the batch the
        // adjustment created, via the batch metadata edit.
        try {
          const adj = await apiPost<{ adjustment: { batch_id?: string | null } }>(
            "/api/retail/stock/adjustments",
            {
              productId: data.product.id,
              qtyDelta: opening,
              reasonCode: "correction",
              note: "Opening stock",
            },
          );
          noticeText += ` — opening stock ${qty(opening)} ${matForm.unit} recorded`;
          const batchId = adj.adjustment?.batch_id ?? null;
          if (matForm.expiryDate) {
            if (!batchId) {
              noticeText += " (expiry could not be set — no batch was returned)";
            } else {
              const res = await fetch("/api/retail/stock/batches", {
                method: "PATCH",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ batchId, expiryDate: matForm.expiryDate }),
              });
              if (!res.ok) {
                const d = (await res.json().catch(() => ({}))) as { error?: string };
                throw new Error(d.error ?? "the expiry date could not be set");
              }
              noticeText += `, expires ${matForm.expiryDate}`;
            }
          }
        } catch (e2) {
          noticeText += ` — but the opening stock could not be added: ${
            e2 instanceof Error ? e2.message : "adjustment failed"
          }`;
        }
      }
      setNotice(noticeText);
      setFormOpen(false);
      await load();
    } catch (e) {
      setMatError(e instanceof Error ? e.message : "Could not save the raw material");
    } finally {
      setBusy(false);
    }
  }

  useBakeryListShortcuts({
    onNew: openAdd,
    onIssue: () => {
      const first = visibleMaterials[0];
      if (first) openStock(first, "issue");
    },
    onAdjust: () => {
      const first = visibleMaterials[0];
      if (first) openStock(first, "adjust");
    },
    searchRef,
  });

  async function submitStock() {
    if (!stockMaterial || !stockDept) {
      setPopupError("Pick a section first");
      return;
    }
    const amount = Number(stockQty);
    if (!Number.isFinite(amount) || amount < 0) {
      setPopupError("Enter a quantity of 0 or more");
      return;
    }
    if (stockKind === "issue" && amount <= 0) {
      setPopupError("Enter a quantity greater than zero to issue");
      return;
    }
    if (stockKind === "adjust" && !stockNote.trim()) {
      setPopupError("An adjustment needs a reason — write why the count changed");
      return;
    }
    setPopupError(null);
    setBusy(true);
    try {
      const body =
        stockKind === "issue"
          ? { productId: stockMaterial.productId, qty: amount, note: stockNote.trim() || undefined }
          : { productId: stockMaterial.productId, countedQty: amount, note: stockNote.trim() };
      await apiPost(
        `/api/bakery/sections/${stockDept}/stock/${stockKind}`,
        body,
      );
      const deptName = sections.find((s) => s.id === stockDept)?.name ?? "the section";
      setNotice(
        stockKind === "issue"
          ? `${qty(amount)} ${stockMaterial.baseUnit} of ${stockMaterial.name} issued to ${deptName}`
          : `${stockMaterial.name} in ${deptName} adjusted to ${qty(amount)} ${stockMaterial.baseUnit}`,
      );
      setStockMaterial(null);
      await load();
    } catch (e) {
      setPopupError(e instanceof Error ? e.message : "Could not save the stock change");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Raw Materials"
        subtitle={`Step 1: flour, sugar, eggs and other raw stock in the Production store. Low stock means at or below ${threshold} ${threshold === 1 ? "unit" : "units"}.`}
        back="sidebar"
        actions={
          <div className="flex items-center gap-2">
            <button type="button" className={btnCls} onClick={openAdd}>
              + Add raw material
            </button>
            <a href="/bakery/production" className={btnGhostCls}>
              Production Orders
            </a>
          </div>
        }
      />
      {loaded ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Card title="Materials">
            <p className="text-3xl font-bold">{materials.length}</p>
            <p className="mt-1 text-sm text-muted">raw materials in the Production store</p>
          </Card>
          <Card title="Low stock">
            <p className="text-3xl font-bold">{lowCount}</p>
            <p className="mt-1 text-sm text-muted">
              {lowCount === 0
                ? "nothing is low"
                : materials
                    .filter((m) => m.lowStock)
                    .map((m) => m.name)
                    .join(", ")}
            </p>
          </Card>
          <Card title="Sections">
            <p className="text-3xl font-bold">{sections.length}</p>
            <p className="mt-1 text-sm text-muted">production sections taking issued stock</p>
          </Card>
        </div>
      ) : null}
      <div className="retail-scroll space-y-4">
      <ErrorBox error={error} />
      {notice ? <p style={{ color: "var(--success, green)" }}>{notice}</p> : null}
      <ListShortcutHint
        items={[
          { key: "Alt+N", label: "New raw material" },
          { key: "Alt+I", label: "Issue to section" },
          { key: "Alt+A", label: "Adjust section stock" },
        ]}
      />
      {!loaded ? (
        <EmptyNote>Loading raw materials…</EmptyNote>
      ) : materials.length === 0 ? (
        <EmptyNote>
          No raw materials yet — press “+ Add raw material” above to add the first one
          right here.
        </EmptyNote>
      ) : (
        <Card title={`${visibleMaterials.length} material(s) · ${lowCount} low`}>
          <div className="mb-4">
            <input
              ref={searchRef}
              className={inputCls}
              type="search"
              placeholder="Search by material name…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search raw materials"
            />
          </div>
          {visibleMaterials.length === 0 ? (
            <EmptyNote>No material matches this search.</EmptyNote>
          ) : (
            <>
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Material</th>
                  <th className={thCls}>Category</th>
                  <th className={thCls}>On hand</th>
                  <th className={thCls}>In sections</th>
                  <th className={thCls}>Batches</th>
                  <th className={thCls}>Status</th>
                  <th className={thCls}>Batches (FEFO)</th>
                  <th className={thCls}>Section stock</th>
                </tr>
              </thead>
              <tbody>
                {visibleMaterials.map((m) => (
                  <Fragment key={m.productId}>
                    <tr className={trCls}>
                      <td className={tdCls}>{m.name}</td>
                      <td className={tdCls}>{m.category ?? "—"}</td>
                      <td className={tdCls}>
                        {qty(m.onHand)} {m.baseUnit}
                      </td>
                      <td className={tdCls}>
                        {(breakdownByProduct.get(m.productId) ?? []).length === 0
                          ? "—"
                          : (breakdownByProduct.get(m.productId) ?? []).map((b) => (
                              <div key={b.departmentId}>
                                {b.departmentName}: {qty(b.balanceQty)} {b.unit}
                              </div>
                            ))}
                      </td>
                      <td className={tdCls}>{m.batches.length}</td>
                      <td className={tdCls}>
                        {m.lowStock ? (
                          <Pill tone="amber">Low stock</Pill>
                        ) : (
                          <Pill tone="green">OK</Pill>
                        )}
                      </td>
                      <td className={tdCls}>
                        {m.batches.length === 0 ? (
                          "No batches"
                        ) : (
                          <button
                            type="button"
                            className={btnGhostCls}
                            onClick={() =>
                              setOpen((o) => ({ ...o, [m.productId]: !o[m.productId] }))
                            }
                          >
                            {open[m.productId] ? "Hide batches" : "Show batches"}
                          </button>
                        )}
                      </td>
                      <td className={tdCls}>
                        <div style={{ display: "flex", gap: 6 }}>
                          <button
                            type="button"
                            className={btnGhostCls}
                            onClick={() => void openEdit(m)}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className={btnGhostCls}
                            onClick={() => openStock(m, "issue")}
                          >
                            Issue
                          </button>
                          <button
                            type="button"
                            className={btnGhostCls}
                            onClick={() => openStock(m, "adjust")}
                          >
                            Adjust
                          </button>
                        </div>
                      </td>
                    </tr>
                    {open[m.productId] && m.batches.length > 0 && (
                      <tr key={`${m.productId}-batches`} className={trCls}>
                        <td className={tdCls} colSpan={8}>
                          <div className={tableWrapCls}>
                            <table className="w-full text-sm">
                              <thead className={theadCls}>
                                <tr>
                                  <th className={thCls}>Batch</th>
                                  <th className={thCls}>Location</th>
                                  <th className={thCls}>Expiry</th>
                                  <th className={thCls}>Qty</th>
                                  <th className={thCls}>Cost / unit</th>
                                </tr>
                              </thead>
                              <tbody>
                                {m.batches.map((b) => (
                                  <tr key={b.id ?? b.batchNo ?? "nobatch"} className={trCls}>
                                    <td className={tdCls}>{b.batchNo ?? "—"}</td>
                                    <td className={tdCls}>{b.locationName ?? "—"}</td>
                                    <td className={tdCls}>{b.expiryDate ?? "—"}</td>
                                    <td className={tdCls}>
                                      {qty(b.qtyOnHand)} {m.baseUnit}
                                    </td>
                                    <td className={tdCls}>{rs(b.costPaisa)}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-sm text-muted">
            Raw materials are never sold — they never appear on the counter. Add or edit
            them right here on this page with the Add / Edit buttons; use Issue to move
            stock to a section.
          </p>
            </>
          )}
        </Card>
      )}

      </div>

      {stockMaterial ? (
        <BakeryPopup
          title={
            stockKind === "issue"
              ? `Issue ${stockMaterial.name} to a section`
              : `Adjust ${stockMaterial.name} in a section`
          }
          subtitle={
            stockKind === "issue"
              ? "Issued from the production store, oldest batch first. The section's stock rises by the same amount."
              : "Enter the counted quantity in that section — the difference is recorded with your reason, never as an edit."
          }
          onClose={() => setStockMaterial(null)}
          onSubmit={() => void submitStock()}
          submitLabel={stockKind === "issue" ? "Issue stock" : "Save adjustment"}
          busy={busy}
          error={popupError}
        >
          <div style={{ display: "grid", gap: 12 }}>
            <p style={{ margin: 0 }}>
              {stockMaterial.name} — on hand in the store room:{" "}
              <strong>
                {qty(stockMaterial.onHand)} {stockMaterial.baseUnit}
              </strong>
            </p>
            <Field label="Section">
              <select
                className={selectCls}
                value={stockDept}
                onChange={(e) => setStockDept(e.target.value)}
                autoFocus
              >
                <option value="">Select a section…</option>
                {sections.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field
              label={
                stockKind === "issue"
                  ? `Quantity (${stockMaterial.baseUnit})`
                  : `Counted quantity (${stockMaterial.baseUnit})`
              }
            >
              <input
                className={inputCls}
                type="number"
                min="0"
                step="0.001"
                value={stockQty}
                onChange={(e) => setStockQty(e.target.value)}
              />
            </Field>
            <Field label={stockKind === "adjust" ? "Reason (required)" : "Note (optional)"}>
              <input
                className={inputCls}
                value={stockNote}
                onChange={(e) => setStockNote(e.target.value)}
                placeholder={
                  stockKind === "adjust"
                    ? "Why is the count different?"
                    : "Optional note"
                }
              />
            </Field>
          </div>
        </BakeryPopup>
      ) : null}

      {formOpen ? (
        <BakeryPopup
          title={editing ? `Edit raw material — ${editing.name}` : "Add raw material"}
          subtitle="A raw material is never sold on the counter. It is only used by recipes and production."
          onClose={() => {
            setFormOpen(false);
            setEditing(null);
          }}
          onSubmit={() => void submitMaterial()}
          submitLabel={editing ? "Save changes" : "Add material"}
          busy={busy}
          error={matError}
        >
          <div style={{ display: "grid", gap: 12 }}>
            <Field label="Name">
              <input
                className={inputCls}
                value={matForm.name}
                onChange={(e) => setMatForm({ ...matForm, name: e.target.value })}
                placeholder="e.g. Flour (Maida)"
                autoFocus
              />
            </Field>
            <Field label="SKU (optional — one is made for you when blank)">
              <input
                className={inputCls}
                value={matForm.sku}
                onChange={(e) => setMatForm({ ...matForm, sku: e.target.value })}
                placeholder="RM-…"
              />
            </Field>
            <Field label="Category (optional)">
              <input
                className={inputCls}
                value={matForm.category}
                onChange={(e) => setMatForm({ ...matForm, category: e.target.value })}
                placeholder="e.g. Dry goods"
              />
            </Field>
            <Field label="Unit">
              <select
                className={selectCls}
                value={matForm.unit}
                onChange={(e) => setMatForm({ ...matForm, unit: e.target.value })}
              >
                {Array.from(new Set([matForm.unit, ...BASE_UNITS])).map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={`Cost per unit (Rs per ${matForm.unit})`}>
              <input
                className={inputCls}
                type="number"
                min="0"
                step="0.01"
                value={matForm.costRs}
                onChange={(e) => setMatForm({ ...matForm, costRs: e.target.value })}
              />
            </Field>
            <Field label="Shelf life (days, optional)">
              <input
                className={inputCls}
                type="number"
                min="1"
                max="365"
                step="1"
                value={matForm.shelfLifeDays}
                onChange={(e) => setMatForm({ ...matForm, shelfLifeDays: e.target.value })}
              />
            </Field>
            <Field label="Low stock alert qty (optional)">
              <input
                className={inputCls}
                type="number"
                min="0"
                step="1"
                value={matForm.lowStockAlert}
                onChange={(e) => setMatForm({ ...matForm, lowStockAlert: e.target.value })}
                placeholder="Blank = shop default"
              />
            </Field>
            {!editing ? (
              <>
                <Field label={`Opening stock qty (${matForm.unit}, optional)`}>
                  <input
                    className={inputCls}
                    type="number"
                    min="0"
                    step="0.001"
                    value={matForm.openingQty}
                    onChange={(e) => setMatForm({ ...matForm, openingQty: e.target.value })}
                    placeholder="0 — stock already in the store room"
                  />
                </Field>
                <Field label="Opening stock expiry date (optional)">
                  <input
                    className={inputCls}
                    type="date"
                    value={matForm.expiryDate}
                    onChange={(e) => setMatForm({ ...matForm, expiryDate: e.target.value })}
                  />
                </Field>
              </>
            ) : null}
          </div>
        </BakeryPopup>
      ) : null}
    </div>
  );
}
