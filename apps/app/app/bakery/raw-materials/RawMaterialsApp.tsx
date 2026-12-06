"use client";

// Raw materials (Phase B/D4.5) — a karkhana-scoped VIEW of the raw
// materials: every product with is_sellable = false, with on-hand
// stock, its FEFO batch list (batch_no, expiry, qty, cost) and
// low-stock highlighting. Creating/editing a raw material reuses
// the existing Products flow (/retail/products — the Sellable toggle
// there marks a product as a raw material); this page never edits
// products itself.

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { apiGet, apiPost } from "@/lib/client";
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

  useBakeryListShortcuts({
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
        subtitle={`Every non-sellable product, with on-hand stock and FEFO batches. Low stock means at or below ${threshold} ${threshold === 1 ? "unit" : "units"}.`}
        back={{ href: "/retail/dashboard", label: "Dashboard" }}
        actions={
          <div className="flex items-center gap-2">
            <a href="/retail/products" className={btnGhostCls}>
              Add raw material in Products
            </a>
            <a href="/bakery/karkhana" className={btnGhostCls}>
              Karkhana
            </a>
          </div>
        }
      />
      <div className="retail-scroll space-y-4">
      <ErrorBox error={error} />
      {notice ? <p style={{ color: "var(--success, green)" }}>{notice}</p> : null}
      <ListShortcutHint
        items={[
          { key: "Alt+I", label: "Issue to section" },
          { key: "Alt+A", label: "Adjust section stock" },
        ]}
      />
      {!loaded ? (
        <EmptyNote>Loading raw materials…</EmptyNote>
      ) : materials.length === 0 ? (
        <EmptyNote>
          No raw materials yet — add them in Products and switch Sellable off (“No — raw
          material, never sold”).
        </EmptyNote>
      ) : (
        <Card
          title={`${visibleMaterials.length} material(s) · ${lowCount} low`}
          action={
            <a href="/retail/products" className={btnGhostCls}>
              Add / edit in Products
            </a>
          }
        >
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
            Raw materials are products with Sellable off — they never appear on the counter and
            can never be sold. Add or edit one in Products; this page only shows the karkhana
            view of them.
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
              ? "Issued from the karkhana godown, oldest batch first. The section's stock rises by the same amount."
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
              {stockMaterial.name} — on hand in the godown:{" "}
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
    </div>
  );
}
