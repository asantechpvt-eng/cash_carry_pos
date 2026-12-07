"use client";

// Custom Report Builder (owner Dec 7, 2026: "filter is trha ka koi
// b custom report b bna skyn" — build ANY custom report from these
// filters; "han download kr skyn report generate kr k custom koi
// b" — download it too, in CSV, PDF and Excel).
//
// The reader picks: a dataset (sales bills, product profit, top
// selling, stock, customer sales, purchases, expenses, supplier
// payments), the shared premium filters (date range, specific item,
// customer, supplier, department), and the columns to show — then
// Generate. The download uses the SAME server export the built-in
// reports use (/api/retail/exports/[kind], CSV/PDF/Excel) with the
// SAME filters, so the file always matches the screen — CSV, PDF
// and Excel are all real downloads, not a screen print.
//
// Saved reports live in this browser (localStorage, per device):
// name it, run it again later, delete it when done. Server-side
// saving (shared across devices) is a follow-up if the owner asks.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiGet } from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import { saleBillRef, salePaidPending } from "@/lib/retail-sales-page";
import {
  Card,
  EmptyNote,
  ErrorBox,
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
import { ExportButtons } from "./ReportSections";
import {
  FilterDateRange,
  FilterPicker,
  FilterSelect,
  PremiumFilterBar,
  karachiMonthRange,
  useRetailCustomers,
  useRetailDepartments,
  useRetailProducts,
  useRetailSuppliers,
  type PickerOption,
} from "./PremiumFilterBar";

const STORAGE_KEY = "retail.custom-reports.v1";

type Row = Record<string, unknown>;

interface Column {
  key: string;
  label: string;
  numeric?: boolean;
  money?: boolean;
}

interface Dataset {
  id: string;
  label: string;
  hint: string;
  supports: { dates: boolean; item: boolean; customer: boolean; supplier: boolean; department: boolean };
  columns: Column[];
  fetchUrl: (f: Filters) => string;
  mapRows: (res: Row) => Row[];
  exportKind: string;
  exportQuery: (f: Filters) => string;
}

interface Filters {
  range: { from: string; to: string };
  item: PickerOption | null;
  customer: PickerOption | null;
  supplier: PickerOption | null;
  department: string;
}

interface SavedReport {
  id: string;
  name: string;
  createdAt: string;
  config: { dataset: string; range: { from: string; to: string }; item: PickerOption | null; customer: PickerOption | null; supplier: PickerOption | null; department: string; columns: string[] };
}

const DATASETS: Dataset[] = [
  {
    id: "sales-bills",
    label: "Sales bills",
    hint: "Every bill in the range — amount, paid, pending and profit.",
    supports: { dates: true, item: true, customer: false, supplier: false, department: false },
    columns: [
      { key: "bill", label: "Bill" },
      { key: "sale_date", label: "Date" },
      { key: "customer_name", label: "Customer" },
      { key: "item_count", label: "Items", numeric: true },
      { key: "units", label: "Units", numeric: true },
      { key: "total_paisa", label: "Amount", numeric: true, money: true },
      { key: "paid_paisa", label: "Paid", numeric: true, money: true },
      { key: "pending_paisa", label: "Pending", numeric: true, money: true },
      { key: "profit_paisa", label: "Profit (est.)", numeric: true, money: true },
    ],
    fetchUrl: (f) => {
      const q = new URLSearchParams({ summary: "1", from: f.range.from, to: f.range.to, limit: "200" });
      if (f.item) q.set("itemId", f.item.sub ?? f.item.label);
      return `/api/retail/sales?${q.toString()}`;
    },
    mapRows: (res) =>
      ((res.sales as Row[]) ?? []).map((r) => {
        const split = salePaidPending(r as never);
        return {
          bill: saleBillRef(String(r.id)),
          sale_date: r.sale_date,
          customer_name: (r.customer_name as string | null) ?? "Walk-in",
          item_count: r.item_count,
          units: r.units,
          total_paisa: r.total_paisa,
          paid_paisa: split.paid_paisa,
          pending_paisa: split.pending_paisa,
          profit_paisa: r.profit_paisa,
        };
      }),
    exportKind: "sales",
    exportQuery: (f) => {
      const q = new URLSearchParams({ from: f.range.from, to: f.range.to });
      if (f.item) q.set("itemId", f.item.sub ?? f.item.label);
      return q.toString();
    },
  },
  {
    id: "product-profit",
    label: "Product profit",
    hint: "Per-product profit and margin, net of discounts and returns.",
    supports: { dates: true, item: true, customer: false, supplier: false, department: true },
    columns: [
      { key: "name", label: "Product" },
      { key: "sku", label: "SKU" },
      { key: "qty_sold", label: "Qty Sold", numeric: true },
      { key: "gross_paisa", label: "Gross", numeric: true, money: true },
      { key: "discount_paisa", label: "Discount", numeric: true, money: true },
      { key: "returns_paisa", label: "Returns", numeric: true, money: true },
      { key: "net_revenue_paisa", label: "Net Revenue", numeric: true, money: true },
      { key: "net_cogs_paisa", label: "COGS", numeric: true, money: true },
      { key: "gross_profit_paisa", label: "Gross Profit", numeric: true, money: true },
      { key: "margin_percent", label: "Margin %" },
    ],
    fetchUrl: (f) => {
      const q = new URLSearchParams({ from: f.range.from, to: f.range.to });
      if (f.item) q.set("product_id", f.item.id);
      if (f.department !== "all") q.set("department", f.department);
      return `/api/retail/reports/product-profit?${q.toString()}`;
    },
    mapRows: (res) =>
      ((res.lines as Row[]) ?? []).map((r) => ({
        ...r,
        margin_percent: r.margin_percent === null ? "—" : `${r.margin_percent}%`,
      })),
    exportKind: "product-profit",
    exportQuery: (f) => {
      const q = new URLSearchParams({ from: f.range.from, to: f.range.to });
      if (f.item) q.set("product_id", f.item.id);
      if (f.department !== "all") q.set("department", f.department);
      return q.toString();
    },
  },
  {
    id: "top-selling",
    label: "Top selling products",
    hint: "Best sellers by revenue in the range (7 / 30 / 90 days).",
    supports: { dates: true, item: false, customer: false, supplier: false, department: true },
    columns: [
      { key: "rank", label: "#" },
      { key: "product_name", label: "Product" },
      { key: "revenue_paisa", label: "Revenue", numeric: true, money: true },
      { key: "units_sold", label: "Units", numeric: true },
      { key: "bills", label: "Bills", numeric: true },
      { key: "avg_price_paisa", label: "Avg Price", numeric: true, money: true },
      { key: "profit_paisa", label: "Profit (est.)", numeric: true, money: true },
    ],
    fetchUrl: (f) => {
      const days = rangeDays(f.range) <= 7 ? 7 : rangeDays(f.range) <= 30 ? 30 : 90;
      const q = new URLSearchParams({ days: String(days), limit: "20" });
      if (f.department !== "all") q.set("department", f.department);
      return `/api/retail/reports/top-selling?${q.toString()}`;
    },
    mapRows: (res) => ((res.rows as Row[]) ?? []).map((r) => ({ ...r })),
    exportKind: "top-selling",
    exportQuery: (f) => {
      const days = rangeDays(f.range) <= 7 ? 7 : rangeDays(f.range) <= 30 ? 30 : 90;
      const q = new URLSearchParams({ days: String(days), limit: "20" });
      if (f.department !== "all") q.set("department", f.department);
      return q.toString();
    },
  },
  {
    id: "stock",
    label: "Stock on hand",
    hint: "What is in stock now, with value and department.",
    supports: { dates: false, item: false, customer: false, supplier: false, department: true },
    columns: [
      { key: "name", label: "Product" },
      { key: "sku", label: "SKU" },
      { key: "department_name", label: "Department" },
      { key: "total_qty", label: "Qty", numeric: true },
      { key: "batch_count", label: "Batches", numeric: true },
      { key: "stock_value_paisa", label: "Stock Value", numeric: true, money: true },
      { key: "status", label: "Status" },
    ],
    fetchUrl: () => "/api/retail/stock",
    mapRows: (res) => {
      const rows = (res.stock as Row[]) ?? [];
      return rows;
    },
    exportKind: "stock",
    exportQuery: (f) =>
      f.department !== "all" && f.department !== "general"
        ? `department=${encodeURIComponent(f.department)}`
        : "",
  },
  {
    id: "customer-sales",
    label: "Customer sales",
    hint: "Visits and spend per customer in the range.",
    supports: { dates: true, item: false, customer: true, supplier: false, department: false },
    columns: [
      { key: "customer_name", label: "Customer" },
      { key: "visits", label: "Visits", numeric: true },
      { key: "total_spent_paisa", label: "Total Spent", numeric: true, money: true },
      { key: "avg_bill_paisa", label: "Avg Bill", numeric: true, money: true },
      { key: "first_visit", label: "First Visit" },
      { key: "last_visit", label: "Last Visit" },
    ],
    fetchUrl: (f) => {
      const q = new URLSearchParams({ from: f.range.from, to: f.range.to });
      if (f.customer) q.set("customer_id", f.customer.id);
      return `/api/retail/reports/customer-sales?${q.toString()}`;
    },
    mapRows: (res) => ((res.customers as Row[]) ?? []).map((r) => ({ ...r })),
    exportKind: "customer-sales",
    exportQuery: (f) => {
      const q = new URLSearchParams({ from: f.range.from, to: f.range.to });
      if (f.customer) q.set("customer_id", f.customer.id);
      return q.toString();
    },
  },
  {
    id: "purchases",
    label: "Purchases (GRNs)",
    hint: "Goods received notes — supplier, status and cost.",
    supports: { dates: true, item: false, customer: false, supplier: true, department: false },
    columns: [
      { key: "grn_no", label: "GRN" },
      { key: "created_at", label: "Date" },
      { key: "supplier_name", label: "Supplier" },
      { key: "status", label: "Status" },
      { key: "item_count", label: "Items", numeric: true },
      { key: "total_cost_paisa", label: "Cost", numeric: true, money: true },
    ],
    fetchUrl: (f) => `/api/retail/reports/purchases?from=${f.range.from}&to=${f.range.to}`,
    mapRows: (res) =>
      ((res.grns as Row[]) ?? []).map((r) => ({ ...r, created_at: String(r.created_at ?? "").slice(0, 10) })),
    exportKind: "purchases",
    exportQuery: (f) => `from=${f.range.from}&to=${f.range.to}`,
  },
  {
    id: "expenses",
    label: "Expenses",
    hint: "Manual shop expenses in the range, by category.",
    supports: { dates: true, item: false, customer: false, supplier: false, department: false },
    columns: [
      { key: "expense_date", label: "Date" },
      { key: "category_name", label: "Category" },
      { key: "note", label: "Note" },
      { key: "amount_paisa", label: "Amount", numeric: true, money: true },
      { key: "status", label: "Status" },
    ],
    fetchUrl: () => "/api/retail/expenses?filter=all",
    mapRows: (res) => (res.expenses as Row[]) ?? [],
    exportKind: "expenses",
    exportQuery: (f) => `manual=1&from=${f.range.from}&to=${f.range.to}`,
  },
  {
    id: "supplier-payments",
    label: "Supplier payments",
    hint: "Payments made to suppliers, date by date.",
    supports: { dates: true, item: false, customer: false, supplier: true, department: false },
    columns: [
      { key: "date", label: "Date" },
      { key: "supplier_name", label: "Supplier" },
      { key: "amount_paisa", label: "Amount", numeric: true, money: true },
      { key: "note", label: "Note" },
      { key: "created_by_name", label: "Paid By" },
    ],
    fetchUrl: (f) => `/api/retail/reports/supplier-payments?from=${f.range.from}&to=${f.range.to}`,
    mapRows: (res) => ((res.rows as Row[]) ?? []).map((r) => ({ ...r })),
    exportKind: "supplier-payments",
    exportQuery: (f) => `from=${f.range.from}&to=${f.range.to}`,
  },
];

function rangeDays(range: { from: string; to: string }): number {
  return Math.round(
    (Date.parse(`${range.to}T00:00:00Z`) - Date.parse(`${range.from}T00:00:00Z`)) / 86_400_000,
  ) + 1;
}

function loadSaved(): SavedReport[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as SavedReport[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function fmtCell(col: Column, value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (col.money) return formatPaisa(Number(value));
  if (col.numeric) return String(Math.round(Number(value) * 1000) / 1000);
  return String(value);
}

export function CustomReportBuilder() {
  const [datasetId, setDatasetId] = useState("sales-bills");
  const [range, setRange] = useState(karachiMonthRange);
  const [item, setItem] = useState<PickerOption | null>(null);
  const [customer, setCustomer] = useState<PickerOption | null>(null);
  const [supplier, setSupplier] = useState<PickerOption | null>(null);
  const [department, setDepartment] = useState("all");
  const [columns, setColumns] = useState<string[] | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [generated, setGenerated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveName, setSaveName] = useState("");
  const [saved, setSaved] = useState<SavedReport[]>([]);
  const [configOpen, setConfigOpen] = useState(true);
  // Anchor for "Back to Builder": the result takes the whole page
  // after Generate, so the way back must scroll the reader to the
  // builder (filters stay in state — nothing here resets them).
  const topRef = useRef<HTMLDivElement | null>(null);
  const backToBuilder = useCallback(() => {
    setConfigOpen(true);
    topRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  const products = useRetailProducts();
  const customers = useRetailCustomers();
  const suppliers = useRetailSuppliers();
  const departments = useRetailDepartments();

  const dataset = DATASETS.find((d) => d.id === datasetId) ?? DATASETS[0];
  const activeColumns = useMemo(() => {
    const picked = columns ?? dataset.columns.map((c) => c.key);
    return dataset.columns.filter((c) => picked.includes(c.key));
  }, [columns, dataset]);

  useEffect(() => {
    setSaved(loadSaved());
  }, []);

  // Switching dataset resets the column set to that dataset's full set.
  useEffect(() => {
    setColumns(null);
    setRows(null);
    setGenerated(false);
  }, [datasetId]);

  const filters: Filters = useMemo(
    () => ({ range, item, customer, supplier, department }),
    [range, item, customer, supplier, department],
  );

  const generate = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiGet<Row>(dataset.fetchUrl(filters));
      let list = dataset.mapRows(res);
      // Client-side narrowing the APIs do not do: supplier on
      // purchases / supplier payments (by picked name), department
      // on stock, dates on expenses (the API only takes presets).
      if (dataset.supports.supplier && supplier) {
        list = list.filter((r) => String(r.supplier_name ?? "") === supplier.label);
      }
      if (dataset.id === "stock" && department !== "all") {
        list = list.filter((r) =>
          department === "general"
            ? (r.department_id as string | null) === null
            : (r.department_id as string) === department,
        );
      }
      if (dataset.id === "expenses") {
        list = list.filter(
          (r) =>
            String(r.expense_date ?? "") >= range.from && String(r.expense_date ?? "") <= range.to,
        );
      }
      setRows(list);
      setGenerated(true);
      setConfigOpen(false);
    } catch (e) {
      setError((e as Error).message);
      setRows(null);
    } finally {
      setLoading(false);
    }
  }, [dataset, filters, supplier, department, range]);

  const save = () => {
    const name = saveName.trim();
    if (!name) return;
    const entry: SavedReport = {
      id: `${Date.now()}`,
      name,
      createdAt: new Date().toISOString().slice(0, 10),
      config: {
        dataset: datasetId,
        range,
        item,
        customer,
        supplier,
        department,
        columns: activeColumns.map((c) => c.key),
      },
    };
    const next = [entry, ...loadSaved()];
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Storage full/blocked — the report still generated; saving
      // just does not stick on this browser.
    }
    setSaved(next);
    setSaveName("");
  };

  const runSaved = (s: SavedReport) => {
    setDatasetId(s.config.dataset);
    setRange(s.config.range);
    setItem(s.config.item);
    setCustomer(s.config.customer);
    setSupplier(s.config.supplier);
    setDepartment(s.config.department);
    setColumns(s.config.columns);
    setRows(null);
    setGenerated(false);
    setConfigOpen(true);
  };

  const deleteSaved = (id: string) => {
    const next = loadSaved().filter((s) => s.id !== id);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore — the list refresh still drops it from view.
    }
    setSaved(next);
  };

  const totals = useMemo(() => {
    if (!rows) return null;
    const t: Record<string, number> = {};
    for (const c of activeColumns) {
      if (c.numeric) {
        t[c.key] = rows.reduce((s, r) => s + (Number(r[c.key]) || 0), 0);
      }
    }
    return t;
  }, [rows, activeColumns]);

  const deptOptions = [
    { value: "all", label: "All departments" },
    { value: "general", label: "General (no department)" },
    ...(departments ?? []).map((d) => ({ value: d.id, label: d.label })),
  ];

  const activeChips: { key: string; label: string; onRemove: () => void }[] = [];
  if (item) activeChips.push({ key: "item", label: `Item: ${item.label}`, onRemove: () => setItem(null) });
  if (customer) activeChips.push({ key: "customer", label: `Customer: ${customer.label}`, onRemove: () => setCustomer(null) });
  if (supplier) activeChips.push({ key: "supplier", label: `Supplier: ${supplier.label}`, onRemove: () => setSupplier(null) });
  if (department !== "all")
    activeChips.push({
      key: "department",
      label: `Department: ${deptOptions.find((o) => o.value === department)?.label ?? department}`,
      onRemove: () => setDepartment("all"),
    });

  return (
    <div className="space-y-4" ref={topRef}>
      <Card title="Custom Report Builder">
        <p className="mb-4 max-w-3xl text-sm leading-relaxed text-muted">
          Build any report yourself: pick what to show, filter it by date, item, customer,
          supplier and department, choose the columns — then generate it, save it for later,
          and download it as CSV, PDF or Excel. The download carries exactly the filters you
          see on screen.
        </p>

        {/* Config (collapses after Generate so the results fit). */}
        <div className="mb-3 flex items-center gap-2">
          <button
            type="button"
            aria-expanded={configOpen}
            onClick={() => setConfigOpen((o) => !o)}
            className="rounded-md px-1 text-xs text-muted transition hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60"
          >
            <span aria-hidden className={`inline-block text-[10px] leading-none transition-transform duration-200 ${configOpen ? "rotate-90" : ""}`}>
              ▶
            </span>{" "}
            {configOpen ? "Hide setup" : "Change setup"}
          </button>
          {generated && !configOpen && (
            <span className="text-xs text-muted">
              {dataset.label} · {range.from} to {range.to}
              {rows !== null ? ` · ${rows.length} rows` : ""}
            </span>
          )}
        </div>

        {configOpen && (
          <div className="space-y-4">
            <PremiumFilterBar
              title="What to show"
              hasActiveFilters={false}
              resultText={undefined}
            >
              <FilterSelect
                label="Report"
                value={datasetId}
                onChange={setDatasetId}
                options={DATASETS.map((d) => ({ value: d.id, label: d.label }))}
              />
              <span className="max-w-md text-xs leading-relaxed text-muted">{dataset.hint}</span>
            </PremiumFilterBar>

            <PremiumFilterBar
              title="Filter"
              hasActiveFilters={activeChips.length > 0}
              onClear={() => {
                setItem(null);
                setCustomer(null);
                setSupplier(null);
                setDepartment("all");
              }}
              activeChips={activeChips}
            >
              {dataset.supports.dates && <FilterDateRange range={range} onChange={setRange} />}
              {dataset.supports.item && (
                <FilterPicker
                  label="Item"
                  placeholder="Type code, name or SKU — or press F1"
                  options={products}
                  value={item}
                  onPick={setItem}
                  onClear={() => setItem(null)}
                  f1Opens
                />
              )}
              {dataset.supports.customer && (
                <FilterPicker
                  label="Customer"
                  placeholder="Type name or phone"
                  options={customers}
                  value={customer}
                  onPick={setCustomer}
                  onClear={() => setCustomer(null)}
                />
              )}
              {dataset.supports.supplier && (
                <FilterPicker
                  label="Supplier"
                  placeholder="Type supplier name"
                  options={suppliers}
                  value={supplier}
                  onPick={setSupplier}
                  onClear={() => setSupplier(null)}
                />
              )}
              {dataset.supports.department && (
                <FilterSelect label="Department" value={department} onChange={setDepartment} options={deptOptions} />
              )}
            </PremiumFilterBar>

            <div>
              <span className="block text-xs font-semibold uppercase tracking-wider text-faint">Columns to show</span>
              <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Columns to show">
                {dataset.columns.map((c) => {
                  const on = activeColumns.some((a) => a.key === c.key);
                  return (
                    <button
                      key={c.key}
                      type="button"
                      aria-pressed={on}
                      onClick={() => {
                        const cur = activeColumns.map((a) => a.key);
                        setColumns(on ? cur.filter((k) => k !== c.key) : [...cur, c.key]);
                      }}
                      className={`rounded-full px-2.5 py-1 text-xs font-semibold transition ${
                        on
                          ? "bg-grad-primary text-white"
                          : "border border-line bg-inset/40 text-ink2 hover:border-emerald-500/50"
                      }`}
                    >
                      {c.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button type="button" className={btnCls} onClick={() => void generate()} disabled={loading}>
                {loading ? "Generating…" : "Generate Report"}
              </button>
              <span className="text-xs text-muted">
                {dataset.supports.dates
                  ? `Range ${range.from} to ${range.to}`
                  : "Stock is always as of now"}
              </span>
            </div>
          </div>
        )}
      </Card>

      <ErrorBox error={error} onDismiss={() => setError(null)} />

      {generated && rows !== null && (
        <Card
          title={`${dataset.label} — ${dataset.supports.dates ? `${range.from} to ${range.to}` : "as of now"}`}
          action={
            <span className="flex items-center gap-2">
              {/* Owner Dec 7, 2026: after Generate the result takes the
                  whole page and the only way back was the small
                  "Change setup" link. A clear Back to Builder button
                  (no popup — a popup would hide the results just
                  generated) returns to the builder with every filter
                  still as it was. */}
              <button type="button" className={btnCls} onClick={backToBuilder}>
                ← Back to Builder
              </button>
              <button type="button" className={btnGhostCls} onClick={() => window.print()}>
                Print
              </button>
              <ExportButtons base={`/api/retail/exports/${dataset.exportKind}`} query={dataset.exportQuery(filters)} />
            </span>
          }
        >
          {rows.length === 0 ? (
            <EmptyNote>No rows match these filters.</EmptyNote>
          ) : (
            <>
              <p className="mb-3 text-sm text-muted">
                {rows.length} rows
                {activeChips.length > 0 ? ` · ${activeChips.map((c) => c.label).join(" · ")}` : ""}
                {" — "}the download below carries these same filters.
              </p>
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      {activeColumns.map((c) => (
                        <th key={c.key} className={c.numeric ? thNumCls : thCls}>
                          {c.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r, i) => (
                      <tr key={i} className={`border-t border-line ${trCls}`}>
                        {activeColumns.map((c) => (
                          <td key={c.key} className={c.numeric ? tdNumCls : tdCls}>
                            {fmtCell(c, r[c.key])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                  {totals && (
                    <tfoot>
                      <tr className="border-t-2 border-line font-bold text-ink">
                        {activeColumns.map((c) => (
                          <td key={c.key} className={c.numeric ? tdNumCls : tdCls}>
                            {c.numeric ? fmtCell(c, totals[c.key] ?? 0) : c.key === activeColumns[0]?.key ? "Total" : ""}
                          </td>
                        ))}
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            </>
          )}
        </Card>
      )}

      {/* Save + saved reports. */}
      <Card title="Saved custom reports">
        <div className="mb-3 flex flex-wrap items-end gap-3">
          <label className="block min-w-[220px] flex-1 text-xs font-semibold uppercase tracking-wider text-faint">
            Save this report as
            <input
              type="text"
              className={inputCls}
              value={saveName}
              onChange={(e) => setSaveName(e.target.value)}
              placeholder="e.g. Weekly top sellers"
              aria-label="Save this report as"
            />
          </label>
          <button type="button" className={btnGhostCls} onClick={save} disabled={saveName.trim() === ""}>
            Save report
          </button>
          <span className="text-xs text-muted">Saved on this device, in this browser.</span>
        </div>
        {saved.length === 0 ? (
          <EmptyNote>No saved custom reports yet. Generate one, give it a name and save it.</EmptyNote>
        ) : (
          <ul className="divide-y divide-line">
            {saved.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <span className="min-w-0">
                  <span className="block truncate text-[15px] font-semibold text-ink">{s.name}</span>
                  <span className="block text-xs text-faint">
                    {DATASETS.find((d) => d.id === s.config.dataset)?.label ?? s.config.dataset} ·{" "}
                    {s.config.range.from} to {s.config.range.to} · saved {s.createdAt}
                  </span>
                </span>
                <span className="flex shrink-0 gap-2">
                  <button type="button" className={btnGhostCls} onClick={() => runSaved(s)}>
                    Run
                  </button>
                  <button type="button" className={btnGhostCls} onClick={() => deleteSaved(s.id)}>
                    Delete
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
