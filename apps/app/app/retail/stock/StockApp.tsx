"use client";

// Retail Stock screen (038) — header summary cards, per-product stock
// with expandable batch detail, and the alerts section. Status uses
// three colours only: green OK / amber Attention / red Alert.

import { Fragment, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { apiGet, apiPost } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import {
  RETAIL_BRANCH_CHANGED_EVENT,
  readStoredRetailBranch,
} from "@/lib/retail-branch-selection";
import { BinEditor, StockWave1Sections, type StockWave1Section } from "./StockWave1Sections";
import AuditStockSection from "./AuditStockSection";
import StockTransfersSection from "./StockTransfersSection";
import DirectPurchasePopup from "./DirectPurchasePopup";
import { DeleteProductButton } from "../components/DeleteProductButton";
import { useBranchLock } from "../components/useBranchLock";
import { SafeDownloadButton } from "../components/SafeDownload";
import StockBulkActions from "./StockBulkActions";
import BatchEditPopup, { type BatchEditBatch } from "./BatchEditPopup";
import { formatPaisa } from "@/lib/money";
import {
  STOCK_FILTERS,
  type StockFilter,
} from "@/lib/retail-stock";
import {
  CategoryChipBar,
  FilterPicker,
  FilterSelect,
  PremiumFilterBar,
  useRetailCategories,
  useRetailDepartments,
  useRetailProductSearch,
  useRetailSuppliers,
  type PickerOption,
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
  /** Category filter (owner Dec 8, 2026): the product's free-text
   *  category — null/blank = uncategorised. Comes from the stock
   *  API (fetchStock selects p.category); the screen's client-side
   *  category guard reads it. */
  category: string | null;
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
  /** (speed-46810) Filtered total + per-tab counts for the pager
   *  and the tab bar — the list is a server page now. */
  total: number;
  filterCounts: Record<StockFilter, number>;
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
    low_stock_count?: number;
    expiring_soon: AlertBatch[];
    expiring_soon_count?: number;
    expired: AlertBatch[];
    expired_count?: number;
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

export default function StockApp({
  initialTab,
}: {
  /** Owner Dec 10, 2026: Purchase Return has its own sidebar
   *  entry (/retail/purchase-returns) — it was hidden inside
   *  Stock ("chupa k rkha h"). That route renders this same
   *  screen opened on the returns tab; the Stock tab bar keeps
   *  working, so nothing is a second copy. */
  initialTab?: "returns";
} = {}) {
  const [data, setData] = useState<StockResponse | null>(null);
  const [alerts, setAlerts] = useState<AlertsResponse["alerts"] | null>(null);
  const [grns, setGrns] = useState<GrnRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<StockFilter>("all");
  // (speed-46810, owner Dec 8) The table is a server page now
  // (100 rows): the query is debounced and runs in SQL with the
  // tab + department filters, so the 22 MB full list never
  // downloads. Any filter change restarts at page 1.
  const PAGE_SIZE = 100;
  const [page, setPage] = useState(0);
  const [debouncedQuery, setDebouncedQuery] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(query.trim()), 250);
    return () => clearTimeout(t);
  }, [query]);
  // Premium filter (owner Dec 7): department, on screen (the
  // server already returns department_id/name per row).
  const [department, setDepartment] = useState("all");
  const departments = useRetailDepartments();
  // Stock Nimbus filter (owner Dec 7, 2026): searchable item picker
  // (F1) + supplier picker. Both filter server-side (see the stock
  // API: product_id / supplier_id) — the supplier rule is "product
  // has >=1 on-hand batch received from this supplier" (batches
  // carry no supplier; the link is product + batch_no to a posted
  // GRN). The supplier list is owner/supervisor-only on the API,
  // so for a cashier it loads empty and the picker stays hidden.
  const [item, setItem] = useState<PickerOption | null>(null);
  const [supplier, setSupplier] = useState<PickerOption | null>(null);
  // Category filter (owner Dec 8, 2026): same picker + counts as
  // the Products list — null = all categories, "" = uncategorised.
  // Filters server-side (see the stock API: ?category=), so the
  // list and the KPI cards are exactly the filtered set.
  const [categoryFilter, setCategoryFilter] = useState<string | null>(null);
  const categoryList = useRetailCategories();
  const categories = categoryList?.options ?? null;
  // Category filter (owner Dec 8, 2026): the picked option, for
  // the filter bar's chip and picker value. The id is the raw
  // category name ("" = uncategorised); the sub-line carries the
  // count, so the chip reads "Category: Grocery · 120 products".
  const pickedCategory =
    categoryFilter === null
      ? null
      : (categories?.find((o) => o.id === categoryFilter) ?? null);
  const categoryChipLabel =
    categoryFilter === null
      ? null
      : pickedCategory
        ? `Category: ${pickedCategory.label} · ${pickedCategory.sub ?? ""}`.trim()
        : `Category: ${categoryFilter === "" ? "Uncategorised" : categoryFilter}`;
  const productSearch = useRetailProductSearch();
  const suppliers = useRetailSuppliers();
  // Any filter/search change restarts at page 1.
  useEffect(() => {
    setPage(0);
  }, [debouncedQuery, filter, department, item, supplier, categoryFilter]);
  // A page emptied by a stock change steps back one page.
  useEffect(() => {
    if (data && data.stock.length === 0 && page > 0 && data.total > 0) {
      setPage(page - 1);
    }
  }, [data, page]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  // Bulk select (owner Dec 9, 2026): tick boxes on product rows,
  // selection kept across pages/filters (id -> name; "" when the
  // product was picked by select-all-matching off-page). Owner/
  // supervisor only, same gate as the single Delete button.
  const lock = useBranchLock();
  const canBulk = lock.role === "owner" || lock.role === "supervisor";
  const [selected, setSelected] = useState<Map<string, string>>(new Map());
  function toggleSelected(row: StockRow) {
    setSelected((cur) => {
      const next = new Map(cur);
      if (next.has(row.product_id)) next.delete(row.product_id);
      else next.set(row.product_id, row.name);
      return next;
    });
  }
  const [receivingId, setReceivingId] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  // Stock direct purchase (owner Dec 7, 2026) — the Add Purchase
  // popup, and the per-batch Edit popup.
  const [directPurchaseOpen, setDirectPurchaseOpen] = useState(false);
  const [editingBatch, setEditingBatch] = useState<{ batch: BatchEditBatch; product: StockRow } | null>(null);
  const [expiredDismissed, setExpiredDismissed] = useState(false);
  const [expiringDismissed, setExpiringDismissed] = useState(false);
  const [lowStockDismissed, setLowStockDismissed] = useState(false);
  // Stock page redesign (owner Dec 7, 2026): one tab visible at a
  // time — no more scroll-upon-scroll. "Stock" is the main tab;
  // the rest (GRNs, adjustments, returns, supplier schemes) live
  // behind their own tabs — counts live inside Audit Stock (owner
  // Dec 12, 2026: one count-and-adjust flow, no Stock Counts tab).
  // summary line (KKR-style) so they stop eating the page.
  const [tab, setTab] = useState<"stock" | "grns" | "audit" | StockWave1Section | "transfers">(initialTab ?? "stock");
  // Sidebar Find deep link (owner order, 7 Dec 2026: inner tabs
  // in search): ?tab=<key> opens that Stock tab directly —
  // Audit Stock, Transfers, GRNs and the rest. Unknown values
  // are ignored; the tab bar keeps working as before.
  const searchParams = useSearchParams();
  const tabParam = searchParams.get("tab");
  useEffect(() => {
    // "counts" deep links open Audit Stock now (owner Dec 12,
    // 2026 — Stock Counts folded into Audit Stock).
    const known = ["stock", "grns", "adjustments", "returns", "audit", "vendor", "transfers"];
    if (tabParam === "counts") {
      setTab("audit");
    } else if (tabParam && known.includes(tabParam)) {
      setTab(tabParam as typeof tab);
    }
  }, [tabParam]);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [kpiOpen, setKpiOpen] = useState(false);

  // Branch (Dec 8, 2026 — Branch Switcher): the header switcher
  // owns the selection; this screen follows it. "" = not yet
  // resolved — fetch without a branch param and let the server
  // decide (a cashier sees their own branch, head office sees all)
  // until the switcher resolves and broadcasts the branch.
  const [branch, setBranch] = useState<string>(() => {
    if (typeof window === "undefined") return "";
    const url = new URLSearchParams(window.location.search).get("branch");
    return url ?? readStoredRetailBranch() ?? "";
  });
  useEffect(() => {
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (typeof detail === "string" && detail !== "") setBranch(detail);
    };
    window.addEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
    return () =>
      window.removeEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
  }, []);

  // Server-side item/supplier/category filter: the fetch URL
  // carries the picked values, so the list (and the KPI cards,
  // which are computed from the same rows) is exactly the
  // filtered set. The branch rides the same URL so the filters
  // only ever narrow the branch's own rows.
  // (speed-46810) The status tab, department, text search and the
  // page ride the URL too — the table is a server page (100
  // rows), not the 22 MB full list.
  const stockUrl = useMemo(() => {
    const params = new URLSearchParams();
    if (branch !== "" && branch !== "all") params.set("branch", branch);
    if (item) params.set("product_id", item.id);
    if (supplier) params.set("supplier_id", supplier.id);
    if (categoryFilter !== null) params.set("category", categoryFilter);
    if (debouncedQuery) params.set("q", debouncedQuery);
    if (filter !== "all") params.set("filter", filter);
    if (department !== "all") params.set("department", department);
    params.set("limit", String(PAGE_SIZE));
    params.set("offset", String(page * PAGE_SIZE));
    const s = params.toString();
    return s ? `/api/retail/stock?${s}` : "/api/retail/stock";
  }, [branch, item, supplier, categoryFilter, debouncedQuery, filter, department, page]);

  // (211) Batch-row RETURN: a batch row's Return button opens the
  // Purchase Returns tab with that product + batch pre-selected.
  // The ids are validated against the loaded stock rows — a stale
  // or foreign id falls back to no pre-selection.
  const router = useRouter();
  const returnProductId = searchParams.get("returnProduct");
  const returnBatchId = searchParams.get("returnBatch");
  function openReturnFor(productId: string, batchId: string) {
    router.replace(`/retail/stock?tab=returns&returnProduct=${productId}&returnBatch=${batchId}`);
  }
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
    const query =
      branch !== "" && branch !== "all"
        ? `?branch=${encodeURIComponent(branch)}`
        : "";
    (async () => {
      try {
        const [stockRes, alertsRes, grnsRes] = await Promise.all([
          apiGet<StockResponse>(stockUrl),
          apiGet<AlertsResponse>(`/api/retail/stock/alerts${query}`),
          apiGet<{ grns: GrnRow[] }>(`/api/retail/grns${query}`),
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
  }, [reloadKey, stockUrl, branch]);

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

  // (speed-46810) Tab counts come from the server (they cover the
  // item/supplier-filtered set, exactly as the old client-side
  // counts did). The table rows are the server page — the tab,
  // department and text filters already ran in SQL.
  const filterCounts = useMemo(() => {
    const counts = {} as Record<StockFilter, number>;
    for (const f of STOCK_FILTERS) {
      counts[f.key] = data?.filterCounts?.[f.key] ?? 0;
    }
    return counts;
  }, [data]);

  const rows = data?.stock ?? [];
  const total = data?.total ?? 0;
  // (speed-2000, owner Dec 6) Render cap: at 2000 products the
  // stock table built 2000 rows on open. The page is 100 rows,
  // so the cap is the page itself now.
  const shownRows = rows;

  function toggle(id: string) {
    setExpanded((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const summary = data?.summary;

  // Download = screen (owner Dec 7, 2026): the header export links
  // carry every active filter, and the stock export applies them
  // server-side — the file is the filtered screen, not the whole
  // stock list. No date range: stock is a point-in-time snapshot.
  const exportQuery = useMemo(() => {
    const params = new URLSearchParams();
    if (item) params.set("product_id", item.id);
    if (supplier) params.set("supplier_id", supplier.id);
    if (categoryFilter !== null) params.set("category", categoryFilter);
    if (filter !== "all") params.set("status", filter);
    if (department !== "all") params.set("department", department);
    if (query.trim()) params.set("q", query.trim());
    return params.toString();
  }, [item, supplier, categoryFilter, filter, department, query]);
  // One download URL per format (literal format strings, so the
  // three export buttons stay greppable); the active filters ride
  // as a query suffix on each. Fetched as blobs, never links.
  const exportSuffix = exportQuery ? `&${exportQuery}` : "";
  const exportUrls = {
    csv: `/api/retail/exports/stock?format=csv${exportSuffix}`,
    pdf: `/api/retail/exports/stock?format=pdf${exportSuffix}`,
    xlsx: `/api/retail/exports/stock?format=xlsx${exportSuffix}`,
  };

  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title={tab === "returns" ? "Purchase Return" : "Stock"}
        subtitle={
          tab === "returns"
            ? "Return stock to the supplier — stock and supplier payable adjust together."
            : "Stock by product and batch — first-expiry-first-out at the counter. Add stock with Add Purchase or a Goods Receipt Note."
        }
        back="sidebar"
        tone="light"
        actions={
          <>
            <button type="button" className={btnCls} onClick={() => setDirectPurchaseOpen(true)}>
              Add Purchase
            </button>
            <Link href="/retail/stock/receive" className={btnCls}>
              Goods Receipt Note
            </Link>
            {/* Reports shortcut (owner Dec 13, 2026): one tap from
                this tab to its report — Purchase Returns, GRNs,
                Audit Stock, Transfers and Stock each land on
                their own report. Adjustments / Supplier Schemes
                have no report of their own, so no button there. */}
            {tab === "returns" ? (
              <Link href="/retail/reports?report=purchase-returns" className={btnGhostCls}>
                Reports →
              </Link>
            ) : tab === "grns" ? (
              <Link href="/retail/reports?report=purchases" className={btnGhostCls}>
                Reports →
              </Link>
            ) : tab === "audit" ? (
              <Link href="/retail/reports?report=audit" className={btnGhostCls}>
                Reports →
              </Link>
            ) : tab === "transfers" ? (
              <Link href="/retail/reports?report=branch-transfers" className={btnGhostCls}>
                Reports →
              </Link>
            ) : tab === "stock" ? (
              <Link href="/retail/reports?report=inventory-worth" className={btnGhostCls}>
                Reports →
              </Link>
            ) : null}
            <button
              type="button"
              className={btnGhostCls}
              onClick={() => setToolsOpen((o) => !o)}
              aria-expanded={toolsOpen}
              aria-controls="stock-tools"
            >
              Stock tools {toolsOpen ? "▴" : "▾"}
            </button>
          </>
        }
      />
      {/* Stock tools — the sub-pages used to sit in a long header
          button row that pushed everything down. They live here now,
          collapsed behind one line. */}
      {toolsOpen && (
        <div id="stock-tools" className="mb-4 flex flex-wrap items-center gap-2 rounded-2xl border border-line bg-panel p-3 shadow-lg">
          <Link href="/retail/stock/matrix" className={btnGhostCls}>
            Stock by Location
          </Link>
          <Link href="/retail/stock/markdown" className={btnGhostCls}>
            Markdown
          </Link>
          <Link href="/retail/stock/movement" className={btnGhostCls}>
            Movement History
          </Link>
          <Link href="/retail/stock/rate-compare" className={btnGhostCls}>
            Compare Rates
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
          <Link href="/retail/stock/label-templates" className={btnGhostCls}>
            Sticker Templates
          </Link>
          <Link href="/retail/stock/assembly" className={btnGhostCls}>
            Product Assembly
          </Link>
          <Link href="/retail/stock/opening" className={btnGhostCls}>
            Opening Stock
          </Link>
          <Link href="/retail/stock/purchase-counter" className={btnGhostCls}>
            Purchase Counter
          </Link>
        </div>
      )}
      {/* Tabs — one section visible at a time, so the page fits
          without scrolling past everything else to reach the list. */}
      <div className="mb-4 flex flex-wrap gap-2" role="tablist" aria-label="Stock sections">
        {(
          [
            { key: "stock", label: "Stock" },
            { key: "grns", label: `GRNs${grns.filter((g) => g.status === "received" || g.status === "draft").length > 0 ? ` (${grns.filter((g) => g.status === "received" || g.status === "draft").length})` : ""}` },
            { key: "adjustments", label: "Adjustments" },
            { key: "returns", label: "Purchase Returns" },
            // No "Stock Counts" tab (owner Dec 12, 2026 — one
            // count-and-adjust flow): counts live inside Audit
            // Stock, which lists audits + full/cycle counts
            // together and opens each in place.
            { key: "audit", label: "Audit Stock" },
            { key: "vendor", label: "Supplier Schemes" },
            // Dec 8, 2026, owner order: branch transfers inside
            // Stock, category-wise — same rows as the Reports
            // "Branch Transfers Report".
            { key: "transfers", label: "Transfers" },
          ] as const
        ).map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => setTab(t.key)}
            className={`rounded-full px-3.5 py-1.5 text-[13px] font-semibold transition ${
              tab === t.key
                ? "bg-grad-primary text-white"
                : "border border-line bg-inset/40 text-ink2 hover:border-emerald-500/50"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="retail-scroll space-y-4">
      <ErrorBox error={error} onDismiss={() => setError(null)} />

      {tab === "stock" && (
      <>
      {/* KPI summary, KKR-style: collapsed to one line by default —
          the 7 boxes used to eat the whole first screen. Tap to
          open the full boxes. */}
      <section className="panel-sheen rounded-2xl border border-line bg-panel shadow-lg">
        <button
          type="button"
          onClick={() => setKpiOpen((o) => !o)}
          aria-expanded={kpiOpen}
          className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-6 py-4 text-left"
        >
          <span className="h-4 w-1 shrink-0 rounded-full bg-grad-primary shadow-[0_0_8px_var(--brand-bar-glow)]" aria-hidden />
          <span className="text-base font-semibold tracking-tight text-ink">Stock summary</span>
          <span className="text-sm text-muted">
            {summary
              ? `${summary.total_products} products · ${summary.low_stock_count} low stock · ${summary.out_of_stock_count} out of stock · ${summary.expired_count} expired · Stock value ${formatPaisa(summary.stock_retail_value_paisa)}`
              : "Loading summary…"}
          </span>
          <span className="ml-auto text-sm text-muted" aria-hidden>{kpiOpen ? "▴" : "▾"}</span>
        </button>
        {kpiOpen && (
      <div className="grid grid-cols-2 gap-4 px-6 pb-6 md:grid-cols-3 xl:grid-cols-4">
        <StatCard label="Total Products" value={summary ? String(summary.total_products) : "—"} sub="Products in the retail catalog" icon={<span aria-hidden>▦</span>} />
        <StatCard label="Low Stock Alerts" value={summary ? String(summary.low_stock_count) : "—"} sub={`At or below ${threshold} base units`} icon={<span aria-hidden>⚠</span>} alert={Boolean(summary && summary.low_stock_count > 0)} />
        <StatCard label="Out of Stock" value={summary ? String(summary.out_of_stock_count) : "—"} sub="No stock on hand" icon={<span aria-hidden>∅</span>} alert={Boolean(summary && summary.out_of_stock_count > 0)} />
        <StatCard label="Stock Expired" value={summary ? String(summary.expired_count) : "—"} sub={summary ? `${summary.expired_batch_count} expired batch${summary.expired_batch_count === 1 ? "" : "es"} on hand` : "Expired batches on hand"} icon={<span aria-hidden>✕</span>} alert={Boolean(summary && summary.expired_count > 0)} />
        <StatCard label="Purchase Price" value={summary ? formatPaisa(summary.purchase_price_paisa) : "—"} sub="Stock on hand at batch cost" icon={<span aria-hidden>Rs</span>} />
        <StatCard label="Stock Value" value={summary ? formatPaisa(summary.stock_retail_value_paisa) : "—"} sub="Stock on hand at retail price" icon={<span aria-hidden>Rs</span>} />
        <StatCard label="Total Sales Profit" value={summary ? formatPaisa(summary.total_sales_profit_paisa) : "—"} sub="All-time gross profit (estimate)" icon={<span aria-hidden>↗</span>} />
      </div>
        )}
      </section>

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
                    {(alerts.expired_count ?? alerts.expired.length) > alerts.expired.length && (
                      <li>…and {(alerts.expired_count ?? 0) - alerts.expired.length} more expired batches</li>
                    )}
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
                    {(alerts.expiring_soon_count ?? alerts.expiring_soon.length) > alerts.expiring_soon.length && (
                      <li>…and {(alerts.expiring_soon_count ?? 0) - alerts.expiring_soon.length} more expiring batches</li>
                    )}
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
                    {(alerts.low_stock_count ?? alerts.low_stock.length) > alerts.low_stock.length && (
                      <li>…and {(alerts.low_stock_count ?? 0) - alerts.low_stock.length} more low-stock items — see the Low tab</li>
                    )}
                  </ul>
                </div>
                <button type="button" onClick={() => setLowStockDismissed(true)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
              </div>
            )}
          </div>
        </Card>
      )}

      <Card
        title="Product Stock"
        action={
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted">Export:</span>
            <SafeDownloadButton url={exportUrls.csv} className={btnGhostCls}>
              CSV
            </SafeDownloadButton>
            <SafeDownloadButton url={exportUrls.pdf} className={btnGhostCls}>
              PDF
            </SafeDownloadButton>
            <SafeDownloadButton url={exportUrls.xlsx} className={btnGhostCls}>
              Excel
            </SafeDownloadButton>
          </span>
        }
      >
        {/* Category chips (owner Dec 8, 2026: "upar ak choti bar"
            — one slim line on top: All (N) + one chip per category
            with its count; the bar scrolls horizontally inside
            itself, so the page never grows taller. The searchable
            picker inside the collapsed filter bar below reaches any
            category by typing — both drive the same filter. */}
        <CategoryChipBar
          list={categoryList}
          value={categoryFilter}
          onPick={setCategoryFilter}
          onClear={() => setCategoryFilter(null)}
        />
        <PremiumFilterBar
          title="Filter stock"
          hasActiveFilters={filter !== "all" || department !== "all" || query.trim() !== "" || item !== null || supplier !== null || categoryFilter !== null}
          onClear={() => {
            setFilter("all");
            setDepartment("all");
            setQuery("");
            setItem(null);
            setSupplier(null);
            setCategoryFilter(null);
          }}
          resultText={`${rows.length} ${rows.length === 1 ? "product" : "products"}`}
          defaultCollapsed
          activeChips={[
            ...(filter !== "all" ? [{ key: "status", label: `Status: ${STOCK_FILTERS.find((f) => f.key === filter)?.label ?? filter}`, onRemove: () => setFilter("all") }] : []),
            ...(department !== "all"
              ? [{ key: "department", label: `Department: ${department === "general" ? "General (no department)" : departments?.find((d) => d.id === department)?.label ?? department}`, onRemove: () => setDepartment("all") }]
              : []),
            ...(item ? [{ key: "item", label: `Item: ${item.label}${item.sub ? ` · ${item.sub}` : ""}`, onRemove: () => setItem(null) }] : []),
            ...(supplier ? [{ key: "supplier", label: `Supplier: ${supplier.label}`, onRemove: () => setSupplier(null) }] : []),
            ...(categoryFilter !== null && categoryChipLabel
              ? [{ key: "category", label: categoryChipLabel, onRemove: () => setCategoryFilter(null) }]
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
          <FilterPicker
            label="Category"
            placeholder="Type a category name"
            options={categories}
            value={pickedCategory}
            onPick={(o) => setCategoryFilter(o.id)}
            onClear={() => setCategoryFilter(null)}
            ariaLabel="Filter stock by category"
          />
          <FilterPicker
            label="Item"
            placeholder="Type code, name or SKU, or press F1"
            options={null} searchOptions={productSearch}
            value={item}
            onPick={setItem}
            onClear={() => setItem(null)}
            f1Opens
            ariaLabel="Filter stock by item"
          />
          {suppliers !== null && suppliers.length > 0 && (
            <FilterPicker
              label="Supplier"
              placeholder="Type supplier name"
              options={suppliers}
              value={supplier}
              onPick={setSupplier}
              onClear={() => setSupplier(null)}
              ariaLabel="Filter stock by supplier"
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
        {canBulk && data !== null && (
          <StockBulkActions
            selected={selected}
            setSelected={setSelected}
            total={total}
            stockUrl={stockUrl}
            categoryNames={(categories ?? []).map((o) => o.id).filter(Boolean)}
            onChanged={() => setReloadKey((k) => k + 1)}
          />
        )}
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
                  {canBulk && (
                    <th className={`${thCls} w-10`}>
                      <input
                        type="checkbox"
                        aria-label="Select all products on this page"
                        checked={
                          shownRows.length > 0 &&
                          shownRows.every((r) => selected.has(r.product_id))
                        }
                        ref={(el) => {
                          if (el) {
                            const some = shownRows.some((r) =>
                              selected.has(r.product_id),
                            );
                            const all =
                              shownRows.length > 0 &&
                              shownRows.every((r) => selected.has(r.product_id));
                            el.indeterminate = some && !all;
                          }
                        }}
                        onChange={(e) => {
                          const next = new Map(selected);
                          if (e.target.checked) {
                            for (const r of shownRows) next.set(r.product_id, r.name);
                          } else {
                            for (const r of shownRows) next.delete(r.product_id);
                          }
                          setSelected(next);
                        }}
                        className="h-[18px] w-[18px] cursor-pointer accent-emerald-600 transition-transform hover:scale-110"
                      />
                    </th>
                  )}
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
                    <tr
                      className={`border-t border-line ${trCls} ${
                        selected.has(r.product_id) ? "bg-emerald-500/[0.07] shadow-[inset_3px_0_0_rgb(16_185_129)]" : ""
                      }`}
                    >
                      {canBulk && (
                        <td className={tdCls}>
                          <input
                            type="checkbox"
                            aria-label={`Select ${r.name}`}
                            checked={selected.has(r.product_id)}
                            onChange={() => toggleSelected(r)}
                            className="h-[18px] w-[18px] cursor-pointer accent-emerald-600 transition-transform hover:scale-110"
                          />
                        </td>
                      )}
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
                        </button>{" "}
                        <Link href={`/retail/stock/rate-compare?product_id=${r.product_id}`} className={btnGhostCls}>
                          Rates
                        </Link>{" "}
                        {/* Item History (owner Dec 8, 2026): one
                            click from a stock row opens the item's
                            complete history — stock, movements,
                            vendors, actions. */}
                        <Link href={`/retail/stock/movement?product_id=${r.product_id}`} className={`${btnGhostCls} ml-1.5`}>
                          History
                        </Link>{" "}
                        <DeleteProductButton
                          productId={r.product_id}
                          productName={r.name}
                          onDeleted={() => setReloadKey((k) => k + 1)}
                        />
                      </td>
                    </tr>
                    {expanded.has(r.product_id) &&
                      r.batches.map((b) => (
                        <tr key={b.id} className="border-t border-line/60 bg-inset/30 text-[13px]">
                          <td className={`${tdCls} pl-8`} colSpan={canBulk ? 3 : 2}>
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
                            {/* (211) Return this batch to the supplier — opens the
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
        {/* (speed-46810) Pager — 100 rows a page; the list is a
            server page, so the range below is the filtered total. */}
        {total > PAGE_SIZE && (
          <div className="mt-3 flex items-center justify-center gap-3 text-xs text-muted">
            <button
              type="button"
              className={btnGhostCls}
              disabled={page === 0}
              onClick={() => setPage(page - 1)}
            >
              ← Previous
            </button>
            <span>
              Showing {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, total)} of {total}
            </span>
            <button
              type="button"
              className={btnGhostCls}
              disabled={(page + 1) * PAGE_SIZE >= total}
              onClick={() => setPage(page + 1)}
            >
              Next →
            </button>
          </div>
        )}
      </Card>
      </>
      )}

      {tab === "grns" && (
      <>
      {grns.filter((g) => g.status === "received" || g.status === "draft").length === 0 && (
        <EmptyNote>No GRNs awaiting action — drafts under hold appear here; receiving one adds its stock at once.</EmptyNote>
      )}
      {/* (180, Candela final) Goods Receipts Posting — received
          GRNs are posted here: posting is what adds the stock and
          moves the supplier payable. The count is the unposted
          queue, not a status filter on this page. */}
      {grns.filter((g) => g.status === "received").length > 0 && (
        <Card title={`Received — Stock Not Added Yet [${grns.filter((g) => g.status === "received").length}]`}>
          <p className="text-sm text-muted">
            {grns.filter((g) => g.status === "received").length} received GRN
            {grns.filter((g) => g.status === "received").length === 1 ? " is" : "s are"} recorded but not
            finished yet — the stock is not on hand and the supplier payable has not moved. Press Receive to add the stock.
          </p>
          <div className="mt-4">
            <Link href="/retail/stock/posting" className={btnCls}>Receive These GRNs</Link>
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
                          {receivingId === g.id ? "Receiving…" : "Receive (Add Stock)"}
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
        <Card title="Received — Stock Not Added Yet">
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
                    <td className={tdCls}><Pill tone="amber">Received — stock not added yet</Pill></td>
                    <td className={tdNumCls}>{g.item_count}</td>
                    <td className={tdNumCls}>{formatPaisa(g.total_cost_paisa)}</td>
                    <td className={tdCls}>{new Date(g.created_at).toLocaleDateString("en-PK")}</td>
                    <td className={tdCls}>
                      <span className="flex flex-wrap gap-2">
                        <Link href="/retail/stock/posting" className={btnGhostCls}>Receive</Link>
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

      </>
      )}

      {tab === "audit" && <AuditStockSection />}

      {tab === "transfers" && <StockTransfersSection />}

      {tab !== "stock" && tab !== "grns" && tab !== "audit" && tab !== "transfers" && (
      <StockWave1Sections
        section={tab}
        products={wave1Products}
        onStockChanged={() => setReloadKey((k) => k + 1)}
        initialReturnProductId={
          wave1Products.some((p) => p.product_id === returnProductId) ? returnProductId : null
        }
        initialReturnBatchId={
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
