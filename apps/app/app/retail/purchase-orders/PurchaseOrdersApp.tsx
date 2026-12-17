"use client";

// Retail Purchase Orders (167, Phase 1 stock truth) —
// /retail/purchase-orders. Create → approve → order → receive.
// A draft changes NO stock; receiving raises a GRN through the
// existing GRN machinery, so stock lands through exactly one path
// and a purchase can never be double-counted. Status flow:
// draft → approved → ordered → partly received → received
// (cancelled from draft / approved / ordered).
import { useCallback, useEffect, useMemo, useState } from "react";
import { usePagedRows } from "../components/PagedList";
import Link from "next/link";
import { apiGet, apiPost } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import { formatPaisa, rupeesToPaisa } from "@/lib/money";
import {
  Card,
  EmptyNote,
  ErrorBox,
  Field,
  PageHeader,
  Pill,
  StatCard,
  btnCls,
  btnDangerCls,
  btnGhostCls,
  inputCls,
  selectCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  thCls,
  thNumCls,
  theadCls,
  trCls,
} from "../../components/ui";
import {
  FilterDateRange,
  FilterSelect,
  PremiumFilterBar,
  quickRange,
  shiftToday,
} from "../components/PremiumFilterBar";
import { dateRangeLabel } from "@/lib/retail-date-filter";
import { shiftDateFor } from "@/lib/retail-shift-time";

type PoStatus =
  | "draft"
  | "approved"
  | "ordered"
  | "partially_received"
  | "received"
  | "cancelled";

interface PoLine {
  id: string;
  product_id: string;
  product_name: string;
  sku: string;
  base_unit: string;
  qty: number;
  qty_received: number;
  cost_paisa: number;
  batch_no: string | null;
  expiry_date: string | null;
  line_total_paisa: number;
}

interface PoSummary {
  id: string;
  po_no: string;
  supplier_id: string | null;
  supplier_name: string;
  branch_id: string | null;
  status: PoStatus;
  note: string | null;
  total_cost_paisa: number;
  received_cost_paisa: number;
  item_count: number;
  created_at: string;
  lines: PoLine[];
  grns: { id: string; grn_no: string; status: string }[];
}

interface CatalogProduct {
  id: string;
  name: string;
  sku: string;
  base_unit: string;
  cost_paisa: number;
  retail_price_paisa: number;
  shelf_life_days?: number | null;
}

interface LocationRow {
  id: string;
  name: string;
}

const STATUS_LABELS: Record<PoStatus, string> = {
  draft: "Draft",
  approved: "Approved",
  ordered: "Ordered",
  partially_received: "Partly received",
  received: "Received",
  cancelled: "Cancelled",
};

const STATUS_TONE: Record<PoStatus, "green" | "amber" | "red" | "neutral"> = {
  draft: "neutral",
  approved: "amber",
  ordered: "amber",
  partially_received: "amber",
  received: "green",
  cancelled: "red",
};

interface NewLine {
  key: string;
  productId: string;
  productName: string;
  baseUnit: string;
  qty: string;
  costRupees: string;
  batchNo: string;
  expiryDate: string;
}

export default function PurchaseOrdersApp() {
  const [pos, setPos] = useState<PoSummary[] | null>(null);
  const [status, setStatus] = useState<string>("all");
  const [q, setQ] = useState("");
  // Date filter (owner Dec 17, 2026): null = All time, the old
  // view. A picked range filters on created_at on the server
  // (before the list cap), so older orders are never missed.
  const [range, setRange] = useState<{ from: string; to: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showCreate, setShowCreate] = useState(false);

  // Create form state.
  const [supplierName, setSupplierName] = useState("");
  const [supplierNames, setSupplierNames] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [products, setProducts] = useState<CatalogProduct[] | null>(null);
  const [productSearch, setProductSearch] = useState("");
  const [lines, setLines] = useState<NewLine[]>([]);
  const [createError, setCreateError] = useState<string | null>(null);

  // Receive form state (per selected PO).
  const [receiveQty, setReceiveQty] = useState<Record<string, string>>({});
  const [locations, setLocations] = useState<LocationRow[]>([]);
  const [locationId, setLocationId] = useState("");

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (status !== "all") params.set("status", status);
      if (q.trim()) params.set("q", q.trim());
      if (range) {
        params.set("from", range.from);
        params.set("to", range.to);
      }
      const res = await apiGet<{ purchase_orders: PoSummary[] }>(
        `/api/retail/purchase-orders?${params.toString()}`,
      );
      setPos(res.purchase_orders);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [status, q, range]);

  useEffect(() => {
    void load();
  }, [load]);

  // Header refresh button: re-fetch purchase orders in place.
  useRetailRefresh(() => load());

  useEffect(() => {
    apiGet<{ products: CatalogProduct[] }>("/api/retail/counter")
      .then((r) => setProducts(r.products ?? []))
      .catch(() => setProducts([]));
    apiGet<{ locations: LocationRow[] }>("/api/retail/locations")
      .then((r) => setLocations(r.locations ?? []))
      .catch(() => setLocations([]));
    apiGet<{ rows?: { name: string }[]; suppliers?: { name: string }[] }>(
      "/api/retail/ledgers/suppliers",
    )
      .then((r) =>
        setSupplierNames(
          (r.suppliers ?? r.rows ?? []).map((s) => s.name).filter(Boolean),
        ),
      )
      .catch(() => setSupplierNames([]));
  }, []);

  const selected = useMemo(
    () => pos?.find((p) => p.id === selectedId) ?? null,
    [pos, selectedId],
  );

  const totals = useMemo(() => {
    if (!pos) return null;
    return {
      open: pos.filter((p) => ["draft", "approved", "ordered", "partially_received"].includes(p.status)).length,
      received: pos.filter((p) => p.status === "received").length,
      openValue: pos
        .filter((p) => ["draft", "approved", "ordered", "partially_received"].includes(p.status))
        .reduce((s, p) => s + p.total_cost_paisa - p.received_cost_paisa, 0),
    };
  }, [pos]);

  const filteredProducts = useMemo(() => {
    if (!products || !productSearch.trim()) return [];
    const needle = productSearch.trim().toLowerCase();
    return products
      .filter(
        (p) =>
          p.name.toLowerCase().includes(needle) ||
          p.sku.toLowerCase().includes(needle),
      )
      .slice(0, 8);
  }, [products, productSearch]);

  async function runAction(
    poId: string,
    action: "approve" | "order" | "cancel",
  ) {
    setBusy(true);
    setError(null);
    try {
      const res = await apiPost<{ purchase_order: PoSummary }>(
        `/api/retail/purchase-orders/${poId}/${action}`,
        {},
      );
      setPos((prev) =>
        (prev ?? []).map((p) => (p.id === poId ? res.purchase_order : p)),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function runReceive(po: PoSummary) {
    const receiveLines = po.lines
      .map((l) => ({
        lineId: l.id,
        qtyReceived: Number(receiveQty[l.id] ?? ""),
      }))
      .filter((r) => Number.isFinite(r.qtyReceived) && r.qtyReceived > 0);
    if (receiveLines.length === 0) {
      setError("Enter the quantity that arrived for at least one line.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await apiPost<{ purchase_order: PoSummary; grn_no: string }>(
        `/api/retail/purchase-orders/${po.id}/receive`,
        { lines: receiveLines, locationId: locationId || null },
      );
      setPos((prev) =>
        (prev ?? []).map((p) => (p.id === po.id ? res.purchase_order : p)),
      );
      setReceiveQty({});
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function addLine(product: CatalogProduct) {
    setLines((prev) => [
      ...prev,
      {
        key: `${product.id}-${Date.now()}`,
        productId: product.id,
        productName: product.name,
        baseUnit: product.base_unit,
        qty: "1",
        costRupees: (product.cost_paisa / 100).toFixed(2),
        batchNo: "",
        // Expiry is optional (owner Dec 7, 2026) — a new line
        // starts with no expiry date; no default is filled in.
        expiryDate: "",
      },
    ]);
    setProductSearch("");
  }

  async function submitCreate() {
    if (!supplierName.trim()) {
      setCreateError("Supplier name is required.");
      return;
    }
    if (lines.length === 0) {
      setCreateError("Add at least one item to the order.");
      return;
    }
    const items = [];
    for (const l of lines) {
      const qty = Number(l.qty);
      const cost = rupeesToPaisa(l.costRupees.trim());
      if (!Number.isFinite(qty) || qty <= 0) {
        setCreateError(`Line ${l.productName}: quantity must be above 0.`);
        return;
      }
      if (cost === null) {
        setCreateError(`Line ${l.productName}: enter a valid cost.`);
        return;
      }
      // Expiry is optional (owner Dec 7, 2026) — only a given
      // date is checked, and it must be today or later.
      const today = new Date().toISOString().slice(0, 10);
      if (l.expiryDate && l.expiryDate < today) {
        setCreateError(`Line ${l.productName}: expiry date must be today or later — expired stock cannot be ordered.`);
        return;
      }
      items.push({
        productId: l.productId,
        qty,
        costPaisa: cost,
        batchNo: l.batchNo.trim() || null,
        expiryDate: l.expiryDate,
      });
    }
    setBusy(true);
    setCreateError(null);
    try {
      const res = await apiPost<{ purchase_order: PoSummary }>(
        "/api/retail/purchase-orders",
        { supplierName: supplierName.trim(), note: note.trim() || null, items },
      );
      setPos((prev) => [res.purchase_order, ...(prev ?? [])]);
      // The new order must be visible: clear any date/status/search
      // filter that would hide a draft created today.
      setRange(null);
      setStatus("all");
      setQ("");
      setShowCreate(false);
      setSupplierName("");
      setNote("");
      setLines([]);
      setSelectedId(res.purchase_order.id);
    } catch (e) {
      setCreateError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const createTotal = lines.reduce((s, l) => {
    const cost = rupeesToPaisa(l.costRupees.trim());
    const qty = Number(l.qty);
    return s + (cost === null || !Number.isFinite(qty) ? 0 : Math.round(qty * cost));
  }, 0);

  const rowsPaging = usePagedRows(pos ?? []);
  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Purchase Orders"
        subtitle="Order stock from a supplier before it arrives — receiving an order puts the goods into stock, exactly once."
        back={{ href: "/retail/purchases", label: "Goods Received Note", iconOnly: true }}
        tone="light"
        actions={
          <>
            <Link href="/retail/purchase-suggestions" className={btnGhostCls}>
              What to buy →
            </Link>
            <button type="button" className={btnCls} onClick={() => setShowCreate((v) => !v)}>
              {showCreate ? "Close form" : "+ New order"}
            </button>
          </>
        }
      />

      <div className="retail-scroll space-y-4">
      {totals && (
        <div className="grid gap-3 sm:grid-cols-3">
          <StatCard label="Open orders" value={String(totals.open)} sub="Draft, approved or ordered — in this filter" icon={<span aria-hidden>▦</span>} />
          <StatCard label="Received orders" value={String(totals.received)} sub="Fully received into stock — in this filter" icon={<span aria-hidden>✓</span>} />
          <StatCard label="Still to receive" value={formatPaisa(totals.openValue)} sub="Value of goods still on order — in this filter" icon={<span aria-hidden>◔</span>} />
        </div>
      )}

      {showCreate && (
        <Card title="New purchase order">
          <div className="space-y-4" onKeyDown={(e) => handleEnterToNextField(e, () => void submitCreate())}>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Supplier" hint="Who are you ordering from?">
                <input
                  value={supplierName}
                  onChange={(e) => setSupplierName(e.target.value)}
                  className={inputCls}
                  placeholder="Ali Traders"
                  list="po-supplier-options"
                />
                <datalist id="po-supplier-options">
                  {supplierNames.map((n) => (
                    <option key={n} value={n} />
                  ))}
                </datalist>
              </Field>
              <Field label="Note (optional)">
                <input value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} placeholder="e.g. Urgent — before Friday" />
              </Field>
            </div>
            <Field label="Add items" hint="Search by name or SKU, then set quantity, cost and expiry (optional) for each line.">
              <input
                value={productSearch}
                onChange={(e) => setProductSearch(e.target.value)}
                className={inputCls}
                placeholder="Search products…"
              />
              {filteredProducts.length > 0 && (
                <div className="mt-2 divide-y divide-line rounded-lg border border-line">
                  {filteredProducts.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className="flex w-full items-center justify-between px-3 py-2 text-left hover:bg-white/5"
                      onClick={() => addLine(p)}
                    >
                      <span>{p.name} <span className="text-ink3">· {p.sku}</span></span>
                      <span className="text-ink3">{formatPaisa(p.cost_paisa)} cost</span>
                    </button>
                  ))}
                </div>
              )}
            </Field>
            {lines.length > 0 && (
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Item</th>
                      <th className={thNumCls}>Qty</th>
                      <th className={thNumCls}>Cost each</th>
                      <th className={thCls}>Batch</th>
                      <th className={thCls}>Expiry</th>
                      <th className={thNumCls}>Line total</th>
                      <th className={thCls} />
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((l) => {
                      const cost = rupeesToPaisa(l.costRupees.trim());
                      const qty = Number(l.qty);
                      const total = cost === null || !Number.isFinite(qty) ? 0 : Math.round(qty * cost);
                      return (
                        <tr key={l.key} className={trCls}>
                          <td className={tdCls}>{l.productName}</td>
                          <td className={tdNumCls}>
                            <input
                              value={l.qty}
                              onChange={(e) => setLines((prev) => prev.map((x) => (x.key === l.key ? { ...x, qty: e.target.value } : x)))}
                              className={`${inputCls} w-20 text-right`}
                              inputMode="decimal"
                            />
                          </td>
                          <td className={tdNumCls}>
                            <input
                              value={l.costRupees}
                              onChange={(e) => setLines((prev) => prev.map((x) => (x.key === l.key ? { ...x, costRupees: e.target.value } : x)))}
                              className={`${inputCls} w-24 text-right`}
                              inputMode="decimal"
                            />
                          </td>
                          <td className={tdCls}>
                            <input
                              value={l.batchNo}
                              onChange={(e) => setLines((prev) => prev.map((x) => (x.key === l.key ? { ...x, batchNo: e.target.value } : x)))}
                              className={`${inputCls} w-28`}
                              placeholder="Optional"
                            />
                          </td>
                          <td className={tdCls}>
                            <input
                              type="date"
                              value={l.expiryDate}
                              onChange={(e) => setLines((prev) => prev.map((x) => (x.key === l.key ? { ...x, expiryDate: e.target.value } : x)))}
                              className={inputCls}
                            />
                          </td>
                          <td className={tdNumCls}>{formatPaisa(total)}</td>
                          <td className={tdCls}>
                            <button type="button" className={btnGhostCls} onClick={() => setLines((prev) => prev.filter((x) => x.key !== l.key))}>
                              Remove
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <p className="text-sm text-ink2">
                Order total: <strong>{formatPaisa(createTotal)}</strong>
              </p>
              <button type="button" className={btnCls} disabled={busy} onClick={() => void submitCreate()}>
                {busy ? "Saving…" : "Save draft order"}
              </button>
              <ErrorBox error={createError} onDismiss={() => setCreateError(null)} />
            </div>
          </div>
        </Card>
      )}

      <Card title="Orders">
        <div className="mb-4">
          <PremiumFilterBar
            title="Filter orders"
            hasActiveFilters={range !== null || status !== "all" || q.trim() !== ""}
            onClear={() => {
              setRange(null);
              setStatus("all");
              setQ("");
            }}
            resultText={pos ? `${pos.length} order${pos.length === 1 ? "" : "s"}` : undefined}
            activeChips={[
              ...(range
                ? [{
                    key: "range",
                    label: dateRangeLabel(range, shiftToday()),
                    onRemove: () => setRange(null),
                  }]
                : []),
              ...(status !== "all"
                ? [{
                    key: "status",
                    label: `Status: ${STATUS_LABELS[status as PoStatus] ?? status}`,
                    onRemove: () => setStatus("all"),
                  }]
                : []),
            ]}
          >
            <FilterDateRange
              range={range ?? quickRange("thisMonth")}
              onChange={setRange}
              onAllTime={() => setRange(null)}
              allTimeActive={range === null}
            />
            <FilterSelect
              label="Status"
              value={status}
              onChange={setStatus}
              ariaLabel="Filter by status"
              options={[
                { value: "all", label: "All statuses" },
                ...Object.entries(STATUS_LABELS).map(([v, label]) => ({
                  value: v,
                  label,
                })),
              ]}
            />
            <label className="block min-w-0 flex-1 text-xs font-semibold uppercase tracking-wider text-faint">
              Search
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                className={inputCls}
                placeholder="Search order no. or supplier…"
                aria-label="Search orders"
              />
            </label>
          </PremiumFilterBar>
        </div>
        <ErrorBox error={error} onDismiss={() => setError(null)} />
        {pos === null ? (
          <p className="text-sm text-ink2">Loading…</p>
        ) : pos.length === 0 ? (
          <EmptyNote>
            {range || status !== "all" || q.trim() !== ""
              ? "No purchase orders match this filter. Pick All time to see every order."
              : "No purchase orders yet — raise one from the suggested buy list, or with “+ New order”."}
          </EmptyNote>
        ) : (
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Order</th>
                  <th className={thCls}>Date</th>
                  <th className={thCls}>Supplier</th>
                  <th className={thCls}>Status</th>
                  <th className={thNumCls}>Total</th>
                  <th className={thNumCls}>Received</th>
                  <th className={thCls}>Items</th>
                  <th className={thCls} />
                </tr>
              </thead>
              <tbody>
                {rowsPaging.paged.map((p) => (
                  <tr key={p.id} className={trCls}>
                    <td className={tdCls}>{p.po_no}</td>
                    {/* Shift date — the same bucket the date
                        filter uses, so the row always matches
                        the picked range on screen. */}
                    <td className={tdCls}>{shiftDateFor(new Date(p.created_at))}</td>
                    <td className={tdCls}>{p.supplier_name}</td>
                    <td className={tdCls}><Pill tone={STATUS_TONE[p.status]}>{STATUS_LABELS[p.status]}</Pill></td>
                    <td className={tdNumCls}>{formatPaisa(p.total_cost_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(p.received_cost_paisa)}</td>
                    <td className={tdCls}>{p.item_count}</td>
                    <td className={tdCls}>
                      <button type="button" className={btnGhostCls} onClick={() => setSelectedId(selectedId === p.id ? null : p.id)}>
                        {selectedId === p.id ? "Hide" : "View"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          {rowsPaging.pager}
          </div>
        )}
      </Card>

      {selected && (
        <Card title={`Order ${selected.po_no} — ${selected.supplier_name}`}>
          <div className="space-y-4" onKeyDown={(e) => handleEnterToNextField(e, () => void runReceive(selected))}>
            <div className="flex flex-wrap items-center gap-2">
              <Pill tone={STATUS_TONE[selected.status]}>{STATUS_LABELS[selected.status]}</Pill>
              <span className="text-sm text-ink2">
                Total {formatPaisa(selected.total_cost_paisa)} · Received {formatPaisa(selected.received_cost_paisa)}
              </span>
              {selected.note && <span className="text-sm text-ink2">· {selected.note}</span>}
            </div>
            {selected.grns.length > 0 && (
              <p className="text-sm text-ink2">
                Goods received as: {selected.grns.map((g) => `${g.grn_no} (${g.status})`).join(", ")}
              </p>
            )}
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>Item</th>
                    <th className={thNumCls}>Ordered</th>
                    <th className={thNumCls}>Received</th>
                    <th className={thNumCls}>Cost each</th>
                    <th className={thCls}>Batch</th>
                    <th className={thCls}>Expiry</th>
                    {(selected.status === "ordered" || selected.status === "partially_received") && (
                      <th className={thNumCls}>Arrived now</th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {selected.lines.map((l) => {
                    const remaining = Math.round((l.qty - l.qty_received) * 1000) / 1000;
                    return (
                      <tr key={l.id} className={trCls}>
                        <td className={tdCls}>{l.product_name} <span className="text-ink3">· {l.sku}</span></td>
                        <td className={tdNumCls}>{l.qty} {l.base_unit}</td>
                        <td className={tdNumCls}>{l.qty_received} {l.base_unit}</td>
                        <td className={tdNumCls}>{formatPaisa(l.cost_paisa)}</td>
                        <td className={tdCls}>{l.batch_no ?? "—"}</td>
                        <td className={tdCls}>{l.expiry_date ?? "—"}</td>
                        {(selected.status === "ordered" || selected.status === "partially_received") && (
                          <td className={tdNumCls}>
                            <input
                              value={receiveQty[l.id] ?? ""}
                              onChange={(e) => setReceiveQty((prev) => ({ ...prev, [l.id]: e.target.value }))}
                              className={`${inputCls} w-20 text-right`}
                              inputMode="decimal"
                              placeholder={String(remaining)}
                              disabled={remaining <= 0}
                            />
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {selected.status === "draft" && (
                <button type="button" className={btnCls} disabled={busy} onClick={() => void runAction(selected.id, "approve")}>
                  Approve
                </button>
              )}
              {selected.status === "approved" && (
                <button type="button" className={btnCls} disabled={busy} onClick={() => void runAction(selected.id, "order")}>
                  Mark as ordered
                </button>
              )}
              {(selected.status === "ordered" || selected.status === "partially_received") && (
                <>
                  {locations.length > 1 && (
                    <select value={locationId} onChange={(e) => setLocationId(e.target.value)} className={selectCls} aria-label="Receiving location">
                      <option value="">Receiving location…</option>
                      {locations.map((l) => (
                        <option key={l.id} value={l.id}>{l.name}</option>
                      ))}
                    </select>
                  )}
                  <button type="button" className={btnCls} disabled={busy} onClick={() => void runReceive(selected)}>
                    {busy ? "Receiving…" : "Receive arrived goods"}
                  </button>
                </>
              )}
              {["draft", "approved", "ordered"].includes(selected.status) && (
                <button type="button" className={btnDangerCls} disabled={busy} onClick={() => void runAction(selected.id, "cancel")}>
                  Cancel order
                </button>
              )}
              <button type="button" className={btnGhostCls} onClick={() => setSelectedId(null)}>
                Close
              </button>
            </div>
            <p className="text-xs text-ink3">
              Receiving puts the goods into stock through a GRN — the same path as a manual goods receipt. A received order cannot be cancelled; undo it with a purchase return.
            </p>
          </div>
        </Card>
      )}
      </div>
    </div>
  );
}
