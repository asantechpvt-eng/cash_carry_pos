"use client";

// Retail Stock screen (038) — header summary cards, per-product stock
// with expandable batch detail, and the alerts section. Status uses
// three colours only: green OK / amber Attention / red Alert.

import { Fragment, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { apiGet, apiPost } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import { ReturnsSection, BinEditor, StockWave1Sections } from "./StockWave1Sections";
import DirectPurchasePopup from "./DirectPurchasePopup";
import BatchEditPopup, { type BatchEditBatch } from "./BatchEditPopup";
import { formatPaisa } from "@/lib/money";
import {
  STOCK_FILTERS,
  filterStockRows,
  type StockFilter,
} from "@/lib/retail-stock";
import {
  FilterSelect,
  PremiumFilterBar,
  useRetailDepartments,
} from "../components/PremiumFilterBar";
import {
  Card,
  EmptyNote,
  ErrorBox,
  PageHeader,
  Pill,
  StatCard,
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
} from "../../components/ui";

interface BatchRow {
  id: string;
  batch_no: string;
  expiry_date: string | null;
  qty_on_hand: string | number;
  cost_paisa: number;
  received_at: string;
  bin_code?: string | null;
}
interface StockRow {
  product_id: string;
  sku: string;
  name: string;
  barcode: string | null;
  base_unit: string;
  retail_price_paisa: number;
  is_active: boolean;
  total_qty: number;
  batch_count: number;
  nearest_expiry: string | null;
  has_expired: boolean;
  expired_batch_count: number;
  stock_value_paisa: number;
  stock_retail_value_paisa: number;
  low_stock: boolean;
  expiring_soon: boolean;
  status: "ok" | "attention" | "alert";
  batches: BatchRow[];
  /** Premium filters (owner Dec 7): department, from the server. */
  department_id: string | null;
  department_name: string | null;
}
// The 7 Xona Stock Management KPI cards — every figure is computed
// server-side from the same rows the table renders
// (lib/retail-stock.computeStockKpis), so a card and its filtered
// list always agree. Purchase Price = Σ qty × batch cost (what the
// stock cost to buy); Stock Value = Σ qty × current retail price
// (what it would sell for). Total Sales Profit is the all-time gross
// profit ESTIMATE for completed sales (total − Σ base_qty × CURRENT
// product cost — 037 stores no sale-time cost snapshot).
interface StockResponse {
  stock: StockRow[];
  summary: {
    total_products: number;
    low_stock_count: number;
    out_of_stock_count: number;
    expired_count: number;
    expired_batch_count: number;
    purchase_price_paisa: number;
    stock_value_paisa: number;
    stock_retail_value_paisa: number;
    total_sales_profit_paisa: number;
    low_stock_threshold: number;
  };
}
interface AlertBatch {
  id: string;
  product_name: string;
  batch_no: string;
  expiry_date: string;
  qty_on_hand: string | number;
}
interface AlertsResponse {
  alerts: {
    low_stock: { product_id: string; sku: string; name: string; total_qty: number; base_unit: string }[];
    expiring_soon: AlertBatch[];
    expired: AlertBatch[];
  };
}
interface GrnRow {
  id: string;
  grn_no: string;
  supplier_name: string;
  status: string;
  total_cost_paisa: number;
  /** (172, Candela C4) Grand total incl. landed/taxes/adj. */
  grand_total_paisa: number;
  due_date: string | null;
  payment_mode: string | null;
  invoice_no: string | null;
  item_count: number;
  created_at: string;
}

const STATUS_PILL = {
  ok: { tone: "green" as const, label: "OK" },
  attention: { tone: "amber" as const, label: "Attention" },
  alert: { tone: "red" as const, label: "Alert" },
};

function fmtQty(qty: number | string, unit: string): string {
  const n = Number(qty);
  const s = Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000);
  return `${s} ${unit}`;
}

export default function StockApp() {
  const [data, setData] = useState<StockResponse | null>(null);
  const [alerts, setAlerts] = useState<AlertsResponse["alerts"] | null>(null);
  const [grns, setGrns] = useState<GrnRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<StockFilter>("all");
  // Premium filter (owner Dec 7): department, on screen (the
  // server already returns department_id/name per row).
  const [department, setDepartment] = useState("all");
  const departments = useRetailDepartments();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [receivingId, setReceivingId] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  // Stock direct purchase (owner Dec 7, 2026) — the Add Purchase
  // popup, and the per-batch Edit popup.
  const [directPurchaseOpen, setDirectPurchaseOpen] = useState(false);
  const [editingBatch, setEditingBatch] = useState<{ batch: BatchEditBatch; product: StockRow } | null>(null);
  const [expiredDismissed, setExpiredDismissed] = useState(false);
  const [expiringDismissed, setExpiringDismissed] = useState(false);
  const [lowStockDismissed, setLowStockDismissed] = useState(false);

  // (197) Purchase Returns tab (owner Dec 7: "purchase return ki
  // tab bnao") — the tab lives in the URL (?tab=purchase-returns)
  // so it is deep-linkable and survives refresh; anything else is
  // the Stock tab. Same row as Movement History / Stock Reports
  // in the header — those are links to their own pages, this one
  // switches the Stock page itself.
  const router = useRouter();
  const searchParams = useSearchParams();
  const tab = searchParams.get("tab") === "purchase-returns" ? "purchase-returns" : "stock";
  function setTab(next: "stock" | "purchase-returns") {
    router.replace(next === "stock" ? "/retail/stock" : "/retail/stock?tab=purchase-returns");
  }

  // (197) Batch-row RETURN: a batch row's Return button opens the
  // Purchase Returns tab with that product + batch pre-selected.
  // The ids are validated against the loaded stock rows — a stale
  // or foreign id falls back to no pre-selection.
  const returnProductId = searchParams.get("returnProduct");
  const returnBatchId = searchParams.get("returnBatch");
  function openReturnFor(productId: string, batchId: string) {
    router.replace(`/retail/stock?tab=purchase-returns&returnProduct=${productId}&returnBatch=${batchId}`);
  }

  // Products for the Wave 1 sections (and the Returns tab) — the
  // same mapping StockWave1Sections used to receive inline.
  const wave1Products = useMemo(
    () =>
      (data?.stock ?? []).map((r) => ({
        product_id: r.product_id,
        name: r.name,
        sku: r.sku,
        base_unit: r.base_unit,
        batches: r.batches.map((b) => ({ id: b.id, batch_no: b.batch_no, qty_on_hand: b.qty_on_hand, bin_code: b.bin_code ?? null })),
      })),
    [data],
  );

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const [stockRes, alertsRes, grnsRes] = await Promise.all([
          apiGet<StockResponse>("/api/retail/stock"),
          apiGet<AlertsResponse>("/api/retail/stock/alerts"),
          apiGet<{ grns: GrnRow[] }>("/api/retail/grns"),
        ]);
        if (!live) return;
        setData(stockRes);
        setAlerts(alertsRes.alerts);
        setGrns(grnsRes.grns);
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, [reloadKey]);

  // Header refresh button: re-fetch stock, alerts and GRNs in place.
  useRetailRefresh(() => setReloadKey((k) => k + 1));

  // Receive an existing DRAFT note (e.g. a wizard confirmation whose
  // receive step failed after the draft was created).
  async function receiveDraft(id: string) {
    setReceivingId(id);
    setError(null);
    try {
      await apiPost(`/api/retail/grns/${id}/receive`, {});
      setReloadKey((k) => k + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setReceivingId(null);
    }
  }

  const threshold = data?.summary.low_stock_threshold ?? 5;

  const filterCounts = useMemo(() => {
    const all = data?.stock ?? [];
    const counts = {} as Record<StockFilter, number>;
    for (const f of STOCK_FILTERS) counts[f.key] = filterStockRows(all, f.key, threshold).length;
    return counts;
  }, [data, threshold]);

  const rows = useMemo(() => {
    const all = filterStockRows(data?.stock ?? [], filter, threshold).filter(
      (r) =>
        department === "all" ||
        (department === "general" ? r.department_id === null : r.department_id === department),
    );
    const q = query.trim().toLowerCase();
    if (!q) return all;
    return all.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.sku.toLowerCase().includes(q) ||
        (r.barcode ?? "").toLowerCase().includes(q),
    );
  }, [data, query, filter, department, threshold]);
  // (speed-2000, owner Dec 6) Render cap: at 2000 products the
  // stock table built 2000 rows on open. First 300 render;
  // search/filter narrows the rest. Under the cap: unchanged.
  const shownRows = rows.slice(0, 300);

  function toggle(id: string) {
    setExpanded((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const summary = data?.summary;

  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Stock"
        subtitle="Retail stock by product and batch. Stock enters through a Goods Receipt Note (GRN) — add one here with Add Purchase, or from the receive wizard; batches are consumed first-expiry-first-out at the counter."
        back={{ href: "/retail/dashboard", label: "Dashboard" }}
        tone="light"
        actions={
          <>
            <Link href="/retail/stock/matrix" className={btnGhostCls}>
              Stock by Location
            </Link>
            <Link href="/retail/stock/markdown" className={btnGhostCls}>
              Markdown
            </Link>
            <Link href="/retail/stock/movement" className={btnGhostCls}>
              Movement History
            </Link>
            {/* (197) Purchase Returns tab — same header row as
                Movement History / Stock Reports; opens the Stock
                page's Purchase Returns tab (form + earlier returns). */}
            <Link href="/retail/stock?tab=purchase-returns" className={btnGhostCls}>
              Purchase Returns
            </Link>
            <Link href="/retail/stock/recall" className={btnGhostCls}>
              Lot Recall
            </Link>
            <Link href="/retail/reports" className={btnGhostCls}>
              Stock Reports
            </Link>
            <Link href="/retail/stock/labels" className={btnGhostCls}>
              Print Labels
            </Link>
            <Link href="/retail/stock/assembly" className={btnGhostCls}>
              Product Assembly
            </Link>
            <Link href="/retail/stock/opening" className={btnGhostCls}>
              Opening Stock
            </Link>
            <span className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted">Export:</span>
              <a href="/api/retail/exports/stock?format=csv" className={btnGhostCls}>
                CSV
              </a>
              <a href="/api/retail/exports/stock?format=pdf" className={btnGhostCls}>
                PDF
              </a>
              <a href="/api/retail/exports/stock?format=xlsx" className={btnGhostCls}>
                Excel
              </a>
            </span>
            <Link href="/retail/stock/purchase-counter" className={btnGhostCls}>
              Purchase Counter
            </Link>
            <button type="button" className={btnCls} onClick={() => setDirectPurchaseOpen(true)}>
              Add Purchase
            </button>
            <Link href="/retail/stock/receive" className={btnCls}>
              Goods Receipt Note
            </Link>
          </>
        }
      />
      <div className="retail-scroll space-y-4">
      <ErrorBox error={error} onDismiss={() => setError(null)} />

      {/* (197) Stock / Purchase Returns tabs — the Returns tab
          shows the return form + the list of earlier returns;
          the Stock tab is the page as before. */}
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Stock sections">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "stock"}
          onClick={() => setTab("stock")}
          className={`rounded-full px-3 py-1.5 text-[13px] font-semibold transition ${
            tab === "stock"
              ? "bg-grad-primary text-white"
              : "border border-line bg-inset/40 text-ink2 hover:border-emerald-500/50"
          }`}
        >
          Stock
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "purchase-returns"}
          onClick={() => setTab("purchase-returns")}
          className={`rounded-full px-3 py-1.5 text-[13px] font-semibold transition ${
            tab === "purchase-returns"
              ? "bg-grad-primary text-white"
              : "border border-line bg-inset/40 text-ink2 hover:border-emerald-500/50"
          }`}
        >
          Purchase Returns
        </button>
      </div>

      {tab === "stock" ? (
      <>
      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4">
        <StatCard label="Total Products" value={summary ? String(summary.total_products) : "—"} sub="Products in the retail catalog" icon={<span aria-hidden>▦</span>} />
        <StatCard label="Low Stock Alerts" value={summary ? String(summary.low_stock_count) : "—"} sub={`At or below ${threshold} base units`} icon={<span aria-hidden>⚠</span>} alert={Boolean(summary && summary.low_stock_count > 0)} />
        <StatCard label="Out of Stock" value={summary ? String(summary.out_of_stock_count) : "—"} sub="No stock on hand" icon={<span aria-hidden>∅</span>} alert={Boolean(summary && summary.out_of_stock_count > 0)} />
        <StatCard label="Stock Expired" value={summary ? String(summary.expired_count) : "—"} sub={summary ? `${summary.expired_batch_count} expired batch${summary.expired_batch_count === 1 ? "" : "es"} on hand` : "Expired batches on hand"} icon={<span aria-hidden>✕</span>} alert={Boolean(summary && summary.expired_count > 0)} />
        <StatCard label="Purchase Price" value={summary ? formatPaisa(summary.purchase_price_paisa) : "—"} sub="Stock on hand at batch cost" icon={<span aria-hidden>Rs</span>} />
        <StatCard label="Stock Value" value={summary ? formatPaisa(summary.stock_retail_value_paisa) : "—"} sub="Stock on hand at retail price" icon={<span aria-hidden>Rs</span>} />
        <StatCard label="Total Sales Profit" value={summary ? formatPaisa(summary.total_sales_profit_paisa) : "—"} sub="All-time gross profit (estimate)" icon={<span aria-hidden>↗</span>} />
      </div>

      {alerts && ((alerts.low_stock.length > 0 && !lowStockDismissed) || (alerts.expiring_soon.length > 0 && !expiringDismissed) || (alerts.expired.length > 0 && !expiredDismissed)) && (
        <Card title="Stock Alerts">
          <div className="space-y-3 text-sm">
            {alerts.expired.length > 0 && !expiredDismissed && (
              <div className="rounded-xl border border-red-500/30 bg-red-500/[0.06] px-4 py-3 flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-red-300">Alert — Expired stock on hand</p>
                  <ul className="mt-1 space-y-0.5 text-ink2">
                    {alerts.expired.map((b) => (
                      <li key={b.id}>{b.product_name} — batch {b.batch_no}, expired {b.expiry_date}, {String(b.qty_on_hand)} on hand</li>
                    ))}
                  </ul>
                </div>
                <button type="button" onClick={() => setExpiredDismissed(true)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
              </div>
            )}
            {alerts.expiring_soon.length > 0 && !expiringDismissed && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-4 py-3 flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-amber-300">Attention — Expiring within 30 days</p>
                  <ul className="mt-1 space-y-0.5 text-ink2">
                    {alerts.expiring_soon.map((b) => (
                      <li key={b.id}>{b.product_name} — batch {b.batch_no}, expires {b.expiry_date}, {String(b.qty_on_hand)} on hand</li>
                    ))}
                  </ul>
                </div>
                <button type="button" onClick={() => setExpiringDismissed(true)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
              </div>
            )}
            {alerts.low_stock.length > 0 && !lowStockDismissed && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-4 py-3 flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-amber-300">Attention — Low stock</p>
                  <ul className="mt-1 space-y-0.5 text-ink2">
                    {alerts.low_stock.map((p) => (
                      <li key={p.product_id}>{p.name} ({p.sku}) — {fmtQty(p.total_qty, p.base_unit)} remaining</li>
                    ))}
                  </ul>
                </div>
                <button type="button" onClick={() => setLowStockDismissed(true)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
              </div>
            )}
          </div>
        </Card>
      )}

      <Card title="Product Stock">
        <PremiumFilterBar
          title="Filter stock"
          hasActiveFilters={filter !== "all" || department !== "all" || query.trim() !== ""}
          onClear={() => {
            setFilter("all");
            setDepartment("all");
            setQuery("");
          }}
          resultText={`${rows.length} ${rows.length === 1 ? "product" : "products"}`}
          defaultCollapsed
          activeChips={[
            ...(filter !== "all" ? [{ key: "status", label: `Status: ${STOCK_FILTERS.find((f) => f.key === filter)?.label ?? filter}`, onRemove: () => setFilter("all") }] : []),
            ...(department !== "all"
              ? [{ key: "department", label: `Department: ${department === "general" ? "General (no department)" : departments?.find((d) => d.id === department)?.label ?? department}`, onRemove: () => setDepartment("all") }]
              : []),
          ]}
        >
          <div className="flex flex-wrap gap-2" role="group" aria-label="Filter products by stock status">
            {STOCK_FILTERS.map((f) => (
              <button
                key={f.key}
                type="button"
                onClick={() => setFilter(f.key)}
                aria-pressed={filter === f.key}
                className={`rounded-full px-3 py-1.5 text-[13px] font-semibold transition ${
                  filter === f.key
                    ? "bg-grad-primary text-white"
                    : "border border-line bg-inset/40 text-ink2 hover:border-emerald-500/50"
                }`}
              >
                {f.label} ({filterCounts[f.key] ?? 0})
              </button>
            ))}
          </div>
          {departments !== null && departments.length > 0 && (
            <FilterSelect
              label="Department"
              value={department}
              onChange={setDepartment}
              options={[
                { value: "all", label: "All departments" },
                { value: "general", label: "General (no department)" },
                ...departments.map((d) => ({ value: d.id, label: d.label })),
              ]}
            />
          )}
          <input
            className={inputCls}
            placeholder="Search by name, SKU or barcode"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search stock"
          />
        </PremiumFilterBar>
        {data === null && !error && <p className="text-sm text-muted">Loading stock…</p>}
        {data !== null && rows.length === 0 && (
          <EmptyNote>
            {query
              ? "No products match this search."
              : filter !== "all"
                ? `No products in this filter. Try another status filter.`
                : "No products yet. Add products in the retail catalog, then receive stock with a GRN."}
          </EmptyNote>
        )}
        {rows.length > 0 && (
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Product</th>
                  <th className={thCls}>SKU / Barcode</th>
                  <th className={thNumCls}>Total Qty</th>
                  <th className={thNumCls}>Batches</th>
                  <th className={thCls}>Nearest Expiry</th>
                  <th className={thNumCls}>Stock Value</th>
                  <th className={thCls}>Status</th>
                  <th className={thCls}>Batches</th>
                </tr>
              </thead>
              <tbody>
                {shownRows.map((r) => (
                  <Fragment key={r.product_id}>
                    <tr className={`border-t border-line ${trCls}`}>
                      <td className={tdCls}>
                        <span className="font-medium text-ink">{r.name}</span>
                        {!r.is_active && <span className="ml-2 text-xs text-faint">(inactive)</span>}
                      </td>
                      <td className={tdCls}>{r.sku}{r.barcode ? ` · ${r.barcode}` : ""}</td>
                      <td className={tdNumCls}>{fmtQty(r.total_qty, r.base_unit)}</td>
                      <td className={tdNumCls}>{r.batch_count}</td>
                      <td className={tdCls}>{r.nearest_expiry ?? "—"}</td>
                      <td className={tdNumCls}>{formatPaisa(r.stock_value_paisa)}</td>
                      <td className={tdCls}>
                        <Pill tone={STATUS_PILL[r.status].tone}>{STATUS_PILL[r.status].label}</Pill>
                        {r.low_stock && <span className="ml-1.5 text-xs text-amber-300">Low stock</span>}
                      </td>
                      <td className={tdCls}>
                        <button type="button" className={btnGhostCls} onClick={() => toggle(r.product_id)} disabled={r.batch_count === 0}>
                          {expanded.has(r.product_id) ? "Hide" : "View"}
                        </button>
                      </td>
                    </tr>
                    {expanded.has(r.product_id) &&
                      r.batches.map((b) => (
                        <tr key={b.id} className="border-t border-line/60 bg-inset/30 text-[13px]">
                          <td className={`${tdCls} pl-8`} colSpan={2}>
                            Batch {b.batch_no}
                            {b.bin_code && <span className="ml-2 rounded-full bg-inset px-2 py-0.5 text-[11px] font-semibold text-ink2">Bin {b.bin_code}</span>}
                          </td>
                          <td className={tdNumCls}>{fmtQty(b.qty_on_hand, r.base_unit)}</td>
                          <td className={tdCls} colSpan={2}>Expires {b.expiry_date ?? "—"}</td>
                          <td className={tdNumCls}>{formatPaisa(b.cost_paisa)} / {r.base_unit}</td>
                          <td className={tdCls} colSpan={2}>
                            <span className="mr-3">Received {new Date(b.received_at).toLocaleDateString("en-PK")}</span>
                            <BinEditor batchId={b.id} binCode={b.bin_code ?? null} onSaved={() => setReloadKey((k) => k + 1)} />
                            <button type="button" className={`${btnGhostCls} ml-1.5`} onClick={() => setEditingBatch({ batch: b, product: r })}>
                              Edit
                            </button>
                            {/* (197) Return this batch to the supplier — opens the
                                Purchase Returns tab with this product + batch
                                pre-selected; qty + reason, then confirm. */}
                            <button type="button" className={`${btnGhostCls} ml-1.5`} onClick={() => openReturnFor(r.product_id, b.id)}>
                              Return
                            </button>
                          </td>
                        </tr>
                      ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {rows.length > 300 && (
          <p className="mt-3 text-center text-xs text-muted">
            Showing first 300 of {rows.length} — refine the search
          </p>
        )}
      </Card>

      {/* (180, Candela final) Goods Receipts Posting — received
          GRNs are posted here: posting is what adds the stock and
          moves the supplier payable. The count is the unposted
          queue, not a status filter on this page. */}
      {grns.filter((g) => g.status === "received").length > 0 && (
        <Card title={`Goods Receipts Posting [${grns.filter((g) => g.status === "received").length}]`}>
          <p className="text-sm text-muted">
            {grns.filter((g) => g.status === "received").length} received GRN
            {grns.filter((g) => g.status === "received").length === 1 ? " is" : "s are"} recorded but not
            posted yet — the stock is not on hand and the supplier payable has not moved.
          </p>
          <div className="mt-4">
            <Link href="/retail/stock/posting" className={btnCls}>Open Goods Receipts Posting</Link>
          </div>
        </Card>
      )}

      {/* (172, Candela C4) GRN Hold — drafts saved with "Hold"
          in the receive wizard. Retrieve = receive: the draft is
          recorded as received from here; it is posted (stock added)
          from Goods Receipts Posting. */}
      {grns.filter((g) => g.status === "draft").length > 0 && (
        <Card title={`GRN Hold[${grns.filter((g) => g.status === "draft").length}]`}>
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>GRN</th>
                  <th className={thCls}>Supplier</th>
                  <th className={thNumCls}>Items</th>
                  <th className={thNumCls}>Grand Total</th>
                  <th className={thCls}>Due</th>
                  <th className={thCls}>Date</th>
                  <th className={thCls}>Action</th>
                </tr>
              </thead>
              <tbody>
                {grns.filter((g) => g.status === "draft").map((g) => (
                  <tr key={g.id} className={`border-t border-line ${trCls}`}>
                    <td className={`${tdCls} font-medium text-ink`}>{g.grn_no}</td>
                    <td className={tdCls}>{g.supplier_name}</td>
                    <td className={tdNumCls}>{g.item_count}</td>
                    <td className={tdNumCls}>{formatPaisa(g.grand_total_paisa)}</td>
                    <td className={tdCls}>{g.due_date ? new Date(`${g.due_date}T00:00:00`).toLocaleDateString("en-PK") : "—"}</td>
                    <td className={tdCls}>{new Date(g.created_at).toLocaleDateString("en-PK")}</td>
                    <td className={tdCls}>
                      <span className="flex flex-wrap gap-2">
                        <button type="button" className={btnGhostCls} disabled={receivingId === g.id} onClick={() => void receiveDraft(g.id)}>
                          {receivingId === g.id ? "Retrieving…" : "Retrieve"}
                        </button>
                        <Link href={`/retail/stock/grn-detail?id=${g.id}`} className={btnGhostCls}>View</Link>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* (180) Received-but-unposted GRNs — recorded, stock not
          added yet. Post them from Goods Receipts Posting. */}
      {grns.filter((g) => g.status === "received").length > 0 && (
        <Card title="Received — Awaiting Posting">
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>GRN</th>
                  <th className={thCls}>Supplier</th>
                  <th className={thCls}>Status</th>
                  <th className={thNumCls}>Items</th>
                  <th className={thNumCls}>Total Cost</th>
                  <th className={thCls}>Date</th>
                  <th className={thCls}>Action</th>
                </tr>
              </thead>
              <tbody>
                {grns.filter((g) => g.status === "received").slice(0, 10).map((g) => (
                  <tr key={g.id} className={`border-t border-line ${trCls}`}>
                    <td className={`${tdCls} font-medium text-ink`}>{g.grn_no}</td>
                    <td className={tdCls}>{g.supplier_name}</td>
                    <td className={tdCls}><Pill tone="amber">Received — awaiting posting</Pill></td>
                    <td className={tdNumCls}>{g.item_count}</td>
                    <td className={tdNumCls}>{formatPaisa(g.total_cost_paisa)}</td>
                    <td className={tdCls}>{new Date(g.created_at).toLocaleDateString("en-PK")}</td>
                    <td className={tdCls}>
                      <span className="flex flex-wrap gap-2">
                        <Link href="/retail/stock/posting" className={btnGhostCls}>Post</Link>
                        <Link href={`/retail/stock/grn-detail?id=${g.id}`} className={btnGhostCls}>View</Link>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {grns.filter((g) => g.status === "posted").length > 0 && (
        <Card title="Goods Receipt Notes">
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>GRN</th>
                  <th className={thCls}>Supplier</th>
                  <th className={thCls}>Status</th>
                  <th className={thNumCls}>Items</th>
                  <th className={thNumCls}>Total Cost</th>
                  <th className={thCls}>Date</th>
                  <th className={thCls}>Action</th>
                </tr>
              </thead>
              <tbody>
                {grns.filter((g) => g.status === "posted").slice(0, 10).map((g) => (
                  <tr key={g.id} className={`border-t border-line ${trCls}`}>
                    <td className={`${tdCls} font-medium text-ink`}>{g.grn_no}</td>
                    <td className={tdCls}>{g.supplier_name}</td>
                    <td className={tdCls}><Pill tone="green">Posted</Pill></td>
                    <td className={tdNumCls}>{g.item_count}</td>
                    <td className={tdNumCls}>{formatPaisa(g.total_cost_paisa)}</td>
                    <td className={tdCls}>{new Date(g.created_at).toLocaleDateString("en-PK")}</td>
                    <td className={tdCls}>
                      <Link href={`/retail/stock/grn-detail?id=${g.id}`} className={btnGhostCls}>View</Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <StockWave1Sections
        products={wave1Products}
        onStockChanged={() => setReloadKey((k) => k + 1)}
      />
      </>
      ) : (
        <ReturnsSection
          products={wave1Products}
          onStockChanged={() => setReloadKey((k) => k + 1)}
          initialProductId={
            wave1Products.some((p) => p.product_id === returnProductId) ? returnProductId : null
          }
          initialBatchId={
            wave1Products
              .find((p) => p.product_id === returnProductId)
              ?.batches.some((b) => b.id === returnBatchId)
              ? returnBatchId
              : null
          }
        />
      )}
      </div>
      {directPurchaseOpen && (
        <DirectPurchasePopup
          onClose={() => setDirectPurchaseOpen(false)}
          onSaved={() => setReloadKey((k) => k + 1)}
        />
      )}
      {editingBatch && (
        <BatchEditPopup
          batch={editingBatch.batch}
          productId={editingBatch.product.product_id}
          productName={editingBatch.product.name}
          baseUnit={editingBatch.product.base_unit}
          onClose={() => setEditingBatch(null)}
          onSaved={() => setReloadKey((k) => k + 1)}
        />
      )}
    </div>
  );
}
