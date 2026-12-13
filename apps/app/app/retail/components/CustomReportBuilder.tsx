"use client";

// Custom Report Builder (owner Dec 7, 2026: "filter is trha ka koi
// b custom report b bna skyn" — build ANY custom report from these
// filters; "han download kr skyn report generate kr k custom koi
// b" — download it too, in CSV, PDF and Excel).
//
// Dec 7, 2026, premium VIP rebuild (owner: "soch smj k research kr
// k proper ye chez bnao achii trha premium vip design or sb sy achaaa
// design or funtionality ho hmary sb features m"):
//   - Step 1 "Report type": a grouped dropdown (Items / Sales /
//     Stock / Customers / Suppliers / Purchases). The fields after
//     it change with the type — Nimbus C-01 style.
//   - Step 2 "Filters": only that type's fields. Items type gets the
//     exact Nimbus C-01 field set: From/To dates, Customer, Item
//     Code (type code/name/SKU, or F1 for the list), Supplier,
//     Department, "Apply Department Filter" and "Apply Item Filter"
//     (Nimbus parity — picking a value ticks its Apply box on;
//     unticking ignores that filter). Receipts type gets From/To,
//     Customer and Payment type. All-items / Customers / Suppliers
//     get their own balance / status filters.
//   - Step 3 "Columns": pick the columns to show.
//   - Step 4: GENERATE REPORT + Download (CSV / PDF / Excel) side
//     by side, Nimbus layout, premium brand.
//
// Datasets: sales bills, item sales (product profit), top selling,
// stock, customer sales, purchases, expenses, supplier payments —
// plus All items (full catalog with price, cost, stock, supplier),
// Customers (every customer with limit + outstanding), Suppliers
// (every supplier with purchases, paid and payable) and Receipts
// (money in from customers). "All items" with no item filter means
// the whole catalog.
//
// The download uses the SAME server export the built-in reports use
// (/api/retail/exports/[kind], CSV/PDF/Excel) with the SAME
// filters, so the file always matches the screen — CSV, PDF and
// Excel are all real downloads, not a screen print.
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
  useRetailProductSearch,
  useRetailSuppliers,
  type PickerOption,
} from "./PremiumFilterBar";

const STORAGE_KEY = "retail.custom-reports.v1";

type Row = Record<string, unknown>;

type BalanceFilter = "all" | "outstanding" | "clear";
type StatusFilter = "all" | "in" | "low" | "out";
type ReceiptKindFilter =
  | "all"
  | "credit_sale"
  | "payment"
  | "opening"
  | "adjustment";

interface Column {
  key: string;
  label: string;
  numeric?: boolean;
  money?: boolean;
}

interface Dataset {
  id: string;
  group: string;
  label: string;
  hint: string;
  supports: {
    dates: boolean;
    item: boolean;
    customer: boolean;
    supplier: boolean;
    department: boolean;
    paymentType: boolean;
    balance: boolean;
    status: boolean;
    applyToggles: boolean;
  };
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
  balance: BalanceFilter;
  status: StatusFilter;
  paymentType: ReceiptKindFilter;
  applyItem: boolean;
  applyDepartment: boolean;
}

interface SavedReport {
  id: string;
  name: string;
  createdAt: string;
  config: {
    dataset: string;
    range: { from: string; to: string };
    item: PickerOption | null;
    customer: PickerOption | null;
    supplier: PickerOption | null;
    department: string;
    columns: string[];
    balance?: BalanceFilter;
    status?: StatusFilter;
    paymentType?: ReceiptKindFilter;
    applyItem?: boolean;
    applyDepartment?: boolean;
  };
}

const BALANCE_OPTIONS = [
  { value: "all", label: "All balances" },
  { value: "outstanding", label: "With outstanding" },
  { value: "clear", label: "No outstanding" },
];

const STATUS_OPTIONS = [
  { value: "all", label: "All stock" },
  { value: "in", label: "In stock" },
  { value: "low", label: "Low stock" },
  { value: "out", label: "Out of stock" },
];

const RECEIPT_KIND_OPTIONS = [
  { value: "all", label: "All types" },
  { value: "payment", label: "Payment received" },
  { value: "credit_sale", label: "Credit sale" },
  { value: "opening", label: "Opening" },
  { value: "adjustment", label: "Adjustment" },
];

const RECEIPT_KIND_LABELS: Record<string, string> = {
  credit_sale: "Credit sale",
  payment: "Payment received",
  opening: "Opening",
  adjustment: "Adjustment",
};

/** Stock status from a stock row: out when nothing on hand, low
 *  when the row's low-stock flag is set, in otherwise. The same
 *  rule the export branch applies to batch totals. */
function stockStatusKey(r: Row): StatusFilter {
  const qty = Number(r.total_qty ?? 0);
  if (qty <= 0) return "out";
  return r.low_stock ? "low" : "in";
}

function stockStatusLabel(r: Row): string {
  const key = stockStatusKey(r);
  return key === "out" ? "Out of stock" : key === "low" ? "Low stock" : "In stock";
}

/** Balance filter rule (same rule the export branch applies):
 *  outstanding means a positive balance; clear means nil or an
 *  advance (zero or negative). */
function balanceMatches(amountPaisa: number, balance: BalanceFilter): boolean {
  if (balance === "all") return true;
  return balance === "outstanding" ? amountPaisa > 0 : amountPaisa <= 0;
}

/** Item-sales (product-profit) query — the Nimbus C-01 Items
 *  fields. The item / department filters apply only while their
 *  Apply box is ticked; customer and supplier always apply when
 *  picked. */
function itemSalesQuery(f: Filters): string {
  const q = new URLSearchParams({ from: f.range.from, to: f.range.to });
  if (f.applyItem && f.item) q.set("product_id", f.item.id);
  if (f.customer) q.set("customer_id", f.customer.id);
  if (f.supplier) q.set("supplier_id", f.supplier.id);
  if (f.applyDepartment && f.department !== "all")
    q.set("department", f.department);
  return q.toString();
}

const DATASETS: Dataset[] = [
  {
    id: "all-items",
    group: "Items",
    label: "All items",
    hint: "Every product in the catalog — code, price, cost, stock and supplier. No date needed: this is the catalog as it is now. Leave the item blank for the whole list.",
    supports: {
      dates: false,
      item: true,
      customer: false,
      supplier: true,
      department: true,
      paymentType: false,
      balance: false,
      status: true,
      applyToggles: false,
    },
    columns: [
      { key: "sku", label: "Code" },
      { key: "name", label: "Product" },
      { key: "department_name", label: "Department" },
      { key: "supplier_name", label: "Supplier" },
      { key: "base_unit", label: "Unit" },
      { key: "cost_paisa", label: "Cost", numeric: true, money: true },
      { key: "average_cost_paisa", label: "Avg Cost", numeric: true, money: true },
      { key: "retail_price_paisa", label: "Retail Price", numeric: true, money: true },
      { key: "total_qty", label: "On Hand", numeric: true },
      { key: "stock_value_paisa", label: "Stock Value", numeric: true, money: true },
      { key: "status_label", label: "Status" },
    ],
    fetchUrl: (f) => {
      const q = new URLSearchParams();
      if (f.item) q.set("item_id", f.item.id);
      if (f.supplier) q.set("supplier_id", f.supplier.id);
      if (f.department !== "all") q.set("department", f.department);
      if (f.status !== "all") q.set("status", f.status);
      return `/api/retail/reports/all-items?${q.toString()}`;
    },
    mapRows: (res) =>
      ((res.items as Row[]) ?? []).map((r) => ({
        ...r,
        status_label:
          r.status === "low"
            ? "Low stock"
            : r.status === "out"
              ? "Out of stock"
              : "In stock",
      })),
    exportKind: "all-items",
    exportQuery: (f) => {
      const q = new URLSearchParams();
      if (f.item) q.set("product_id", f.item.id);
      if (f.supplier) q.set("supplier_id", f.supplier.id);
      if (f.department !== "all") q.set("department", f.department);
      if (f.status !== "all") q.set("status", f.status);
      return q.toString();
    },
  },
  {
    id: "sales-bills",
    group: "Sales",
    label: "Sales bills",
    hint: "Every bill in the range — amount, paid, pending and profit.",
    supports: {
      dates: true,
      item: true,
      customer: false,
      supplier: false,
      department: false,
      paymentType: false,
      balance: false,
      status: false,
      applyToggles: false,
    },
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
    group: "Items",
    label: "Item sales",
    hint: "Sales by item in the range — Nimbus C-01 Items: pick a customer, an item code, a supplier or a department. Net of discounts and returns.",
    supports: {
      dates: true,
      item: true,
      customer: true,
      supplier: true,
      department: true,
      paymentType: false,
      balance: false,
      status: false,
      applyToggles: true,
    },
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
    fetchUrl: (f) =>
      `/api/retail/reports/product-profit?${itemSalesQuery(f)}`,
    mapRows: (res) =>
      ((res.lines as Row[]) ?? []).map((r) => ({
        ...r,
        margin_percent: r.margin_percent === null ? "—" : `${r.margin_percent}%`,
      })),
    exportKind: "product-profit",
    exportQuery: (f) => itemSalesQuery(f),
  },
  {
    id: "top-selling",
    group: "Sales",
    label: "Top selling products",
    hint: "Best sellers by revenue in the range (7 / 30 / 90 days).",
    supports: {
      dates: true,
      item: false,
      customer: false,
      supplier: false,
      department: true,
      paymentType: false,
      balance: false,
      status: false,
      applyToggles: false,
    },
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
    group: "Stock",
    label: "Stock on hand",
    hint: "What is in stock now, with value and department.",
    supports: {
      dates: false,
      item: true,
      customer: false,
      supplier: false,
      department: true,
      paymentType: false,
      balance: false,
      status: true,
      applyToggles: false,
    },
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
    mapRows: (res) =>
      ((res.stock as Row[]) ?? []).map((r) => ({
        ...r,
        status: stockStatusLabel(r),
      })),
    exportKind: "stock",
    exportQuery: (f) => {
      const q = new URLSearchParams();
      if (f.department !== "all" && f.department !== "general")
        q.set("department", f.department);
      if (f.department === "general") q.set("department", "general");
      if (f.item) q.set("itemId", f.item.sub ?? f.item.label);
      if (f.status !== "all") q.set("status", f.status);
      return q.toString();
    },
  },
  {
    id: "customer-sales",
    group: "Sales",
    label: "Customer sales",
    hint: "Visits and spend per customer in the range.",
    supports: {
      dates: true,
      item: false,
      customer: true,
      supplier: false,
      department: false,
      paymentType: false,
      balance: false,
      status: false,
      applyToggles: false,
    },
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
    id: "customers",
    group: "Customers",
    label: "Customers",
    hint: "Every customer — phone, credit limit, outstanding and last activity. Leave the customer blank for the whole list.",
    supports: {
      dates: false,
      item: false,
      customer: true,
      supplier: false,
      department: false,
      paymentType: false,
      balance: true,
      status: false,
      applyToggles: false,
    },
    columns: [
      { key: "name", label: "Customer" },
      { key: "phone", label: "Phone" },
      { key: "customer_type", label: "Type" },
      { key: "credit_limit_paisa", label: "Credit Limit", numeric: true, money: true },
      { key: "outstanding_paisa", label: "Outstanding", numeric: true, money: true },
      { key: "last_purchase_at", label: "Last Purchase" },
      { key: "last_payment_at", label: "Last Payment" },
    ],
    fetchUrl: () => "/api/retail/credit",
    mapRows: (res) => ((res.customers as Row[]) ?? []).map((r) => ({ ...r })),
    exportKind: "customers",
    exportQuery: (f) => {
      const q = new URLSearchParams();
      q.set("source", "builder");
      if (f.customer) q.set("customer_id", f.customer.id);
      if (f.balance !== "all") q.set("balance", f.balance);
      return q.toString();
    },
  },
  {
    id: "customer-receipts",
    group: "Customers",
    label: "Receipts",
    hint: "Money in from customers — payments, credit sales and adjustments, date by date.",
    supports: {
      dates: true,
      item: false,
      customer: true,
      supplier: false,
      department: false,
      paymentType: true,
      balance: false,
      status: false,
      applyToggles: false,
    },
    columns: [
      { key: "date", label: "Date" },
      { key: "customer_name", label: "Customer" },
      { key: "kind", label: "Type" },
      { key: "amount_paisa", label: "Amount", numeric: true, money: true },
      { key: "balance_paisa", label: "Balance", numeric: true, money: true },
      { key: "note", label: "Note" },
    ],
    fetchUrl: (f) => {
      const q = new URLSearchParams({ from: f.range.from, to: f.range.to });
      if (f.customer) q.set("customer_id", f.customer.id);
      return `/api/retail/reports/customer-receipts?${q.toString()}`;
    },
    mapRows: (res) =>
      ((res.rows as Row[]) ?? []).map((r) => ({
        ...r,
        kind_raw: r.kind,
        kind: RECEIPT_KIND_LABELS[String(r.kind)] ?? String(r.kind),
      })),
    exportKind: "customer-receipts",
    exportQuery: (f) => {
      const q = new URLSearchParams({ from: f.range.from, to: f.range.to });
      if (f.customer) q.set("customer_id", f.customer.id);
      if (f.paymentType !== "all") q.set("kind_filter", f.paymentType);
      return q.toString();
    },
  },
  {
    id: "suppliers",
    group: "Suppliers",
    label: "Suppliers",
    hint: "Every supplier — purchases, payments and what is still owed (all-time). Leave the supplier blank for the whole list.",
    supports: {
      dates: false,
      item: false,
      customer: false,
      supplier: true,
      department: false,
      paymentType: false,
      balance: true,
      status: false,
      applyToggles: false,
    },
    columns: [
      { key: "name", label: "Supplier" },
      { key: "phone", label: "Phone" },
      { key: "contact_name", label: "Contact" },
      { key: "purchased_paisa", label: "Purchased", numeric: true, money: true },
      { key: "paid_paisa", label: "Paid", numeric: true, money: true },
      { key: "payable_paisa", label: "Payable", numeric: true, money: true },
    ],
    fetchUrl: () => "/api/retail/reports/suppliers",
    mapRows: (res) => ((res.suppliers as Row[]) ?? []).map((r) => ({ ...r })),
    exportKind: "suppliers",
    exportQuery: (f) => {
      const q = new URLSearchParams();
      q.set("source", "builder");
      if (f.supplier) q.set("supplier_id", f.supplier.id);
      if (f.balance !== "all") q.set("balance", f.balance);
      return q.toString();
    },
  },
  {
    id: "purchases",
    group: "Purchases",
    label: "Purchases (GRNs)",
    hint: "Goods received notes — supplier, status and cost.",
    supports: {
      dates: true,
      item: false,
      customer: false,
      supplier: true,
      department: false,
      paymentType: false,
      balance: false,
      status: false,
      applyToggles: false,
    },
    columns: [
      { key: "grn_no", label: "GRN" },
      { key: "created_at", label: "Date" },
      { key: "supplier_name", label: "Supplier" },
      { key: "status", label: "Status" },
      { key: "item_count", label: "Items", numeric: true },
      { key: "total_cost_paisa", label: "Cost", numeric: true, money: true },
    ],
    fetchUrl: (f) => {
      const q = new URLSearchParams({ from: f.range.from, to: f.range.to });
      if (f.supplier) q.set("supplier_id", f.supplier.id);
      return `/api/retail/reports/purchases?${q.toString()}`;
    },
    mapRows: (res) =>
      ((res.grns as Row[]) ?? []).map((r) => ({ ...r, created_at: String(r.created_at ?? "").slice(0, 10) })),
    exportKind: "purchases",
    exportQuery: (f) => {
      const q = new URLSearchParams({ from: f.range.from, to: f.range.to });
      if (f.supplier) q.set("supplier_id", f.supplier.id);
      return q.toString();
    },
  },
  {
    id: "expenses",
    group: "Purchases",
    label: "Expenses",
    hint: "Manual shop expenses in the range, by category.",
    supports: {
      dates: true,
      item: false,
      customer: false,
      supplier: false,
      department: false,
      paymentType: false,
      balance: false,
      status: false,
      applyToggles: false,
    },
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
    group: "Suppliers",
    label: "Supplier payments",
    hint: "Payments made to suppliers, date by date.",
    supports: {
      dates: true,
      item: false,
      customer: false,
      supplier: true,
      department: false,
      paymentType: false,
      balance: false,
      status: false,
      applyToggles: false,
    },
    columns: [
      { key: "date", label: "Date" },
      { key: "supplier_name", label: "Supplier" },
      { key: "amount_paisa", label: "Amount", numeric: true, money: true },
      { key: "note", label: "Note" },
      { key: "created_by_name", label: "Paid By" },
    ],
    fetchUrl: (f) => {
      const q = new URLSearchParams({ from: f.range.from, to: f.range.to });
      if (f.supplier) q.set("supplier_id", f.supplier.id);
      return `/api/retail/reports/supplier-payments?${q.toString()}`;
    },
    mapRows: (res) => ((res.rows as Row[]) ?? []).map((r) => ({ ...r })),
    exportKind: "supplier-payments",
    exportQuery: (f) => {
      const q = new URLSearchParams({ from: f.range.from, to: f.range.to });
      if (f.supplier) q.set("supplier_id", f.supplier.id);
      return q.toString();
    },
  },
];

const REPORT_GROUPS: { label: string; options: { value: string; label: string }[] }[] =
  ["Items", "Sales", "Stock", "Customers", "Suppliers", "Purchases"].map((g) => ({
    label: g,
    options: DATASETS.filter((d) => d.group === g).map((d) => ({
      value: d.id,
      label: d.label,
    })),
  }));

const STEPS = ["Report type", "Filters", "Columns", "Generate & download"];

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
  const [balance, setBalance] = useState<BalanceFilter>("all");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [paymentType, setPaymentType] = useState<ReceiptKindFilter>("all");
  const [applyItem, setApplyItem] = useState(true);
  const [applyDepartment, setApplyDepartment] = useState(true);
  const [columns, setColumns] = useState<string[] | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  // Result paging (owner Dec 13, 2026: long reports scrolled
  // forever — All Items is the whole catalog). Totals still cover
  // every row; the download carries the full report.
  const [resultPage, setResultPage] = useState(1);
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

  const productSearch = useRetailProductSearch();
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

  // Switching report type resets the column set to that type's full
  // set — and re-ticks both Apply boxes (a fresh type starts with
  // its filters on).
  useEffect(() => {
    setColumns(null);
    setRows(null);
    setGenerated(false);
    setApplyItem(true);
    setApplyDepartment(true);
  }, [datasetId]);

  const filters: Filters = useMemo(
    () => ({
      range,
      item,
      customer,
      supplier,
      department,
      balance,
      status,
      paymentType,
      applyItem,
      applyDepartment,
    }),
    [
      range,
      item,
      customer,
      supplier,
      department,
      balance,
      status,
      paymentType,
      applyItem,
      applyDepartment,
    ],
  );

  const generate = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiGet<Row>(dataset.fetchUrl(filters));
      let list = dataset.mapRows(res);
      // Client-side narrowing the APIs do not do: item / status on
      // stock (the API returns the whole list), one customer /
      // balance on customers, one supplier / balance on suppliers,
      // one receipt kind on receipts, dates on expenses (the API
      // only takes presets). Everything else is filtered
      // server-side, so the download (same server filters) matches.
      if (dataset.id === "stock") {
        if (item) list = list.filter((r) => r.product_id === item.id);
        if (status !== "all")
          list = list.filter((r) => stockStatusKey(r) === status);
        if (department !== "all") {
          list = list.filter((r) =>
            department === "general"
              ? (r.department_id as string | null) === null
              : (r.department_id as string) === department,
          );
        }
      }
      if (dataset.id === "customers") {
        if (customer) list = list.filter((r) => r.id === customer.id);
        if (balance !== "all")
          list = list.filter((r) =>
            balanceMatches(Number(r.outstanding_paisa ?? 0), balance),
          );
      }
      if (dataset.id === "suppliers") {
        if (supplier) list = list.filter((r) => r.id === supplier.id);
        if (balance !== "all")
          list = list.filter((r) =>
            balanceMatches(Number(r.payable_paisa ?? 0), balance),
          );
      }
      if (dataset.id === "customer-receipts" && paymentType !== "all") {
        list = list.filter((r) => r.kind_raw === paymentType);
      }
      if (dataset.id === "expenses") {
        list = list.filter(
          (r) =>
            String(r.expense_date ?? "") >= range.from && String(r.expense_date ?? "") <= range.to,
        );
      }
      setRows(list);
      setResultPage(1);
      setGenerated(true);
      setConfigOpen(false);
    } catch (e) {
      setError((e as Error).message);
      setRows(null);
    } finally {
      setLoading(false);
    }
  }, [dataset, filters, item, customer, supplier, department, balance, status, paymentType, range]);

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
        balance,
        status,
        paymentType,
        applyItem,
        applyDepartment,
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
    setBalance(s.config.balance ?? "all");
    setStatus(s.config.status ?? "all");
    setPaymentType(s.config.paymentType ?? "all");
    setApplyItem(s.config.applyItem ?? true);
    setApplyDepartment(s.config.applyDepartment ?? true);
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

  const clearFilters = () => {
    setItem(null);
    setCustomer(null);
    setSupplier(null);
    setDepartment("all");
    setBalance("all");
    setStatus("all");
    setPaymentType("all");
    setApplyItem(true);
    setApplyDepartment(true);
  };

  const activeChips: { key: string; label: string; onRemove: () => void }[] = [];
  if (item && (!dataset.supports.applyToggles || applyItem))
    activeChips.push({ key: "item", label: `Item: ${item.label}`, onRemove: () => setItem(null) });
  if (customer) activeChips.push({ key: "customer", label: `Customer: ${customer.label}`, onRemove: () => setCustomer(null) });
  if (supplier) activeChips.push({ key: "supplier", label: `Supplier: ${supplier.label}`, onRemove: () => setSupplier(null) });
  if (department !== "all" && (!dataset.supports.applyToggles || applyDepartment))
    activeChips.push({
      key: "department",
      label: `Department: ${deptOptions.find((o) => o.value === department)?.label ?? department}`,
      onRemove: () => setDepartment("all"),
    });
  if (balance !== "all")
    activeChips.push({
      key: "balance",
      label: `Balance: ${BALANCE_OPTIONS.find((o) => o.value === balance)?.label ?? balance}`,
      onRemove: () => setBalance("all"),
    });
  if (status !== "all")
    activeChips.push({
      key: "status",
      label: `Stock: ${STATUS_OPTIONS.find((o) => o.value === status)?.label ?? status}`,
      onRemove: () => setStatus("all"),
    });
  if (paymentType !== "all")
    activeChips.push({
      key: "paymentType",
      label: `Type: ${RECEIPT_KIND_OPTIONS.find((o) => o.value === paymentType)?.label ?? paymentType}`,
      onRemove: () => setPaymentType("all"),
    });

  return (
    <div className="space-y-4" ref={topRef}>
      <Card title="Custom Report Builder">
        <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
          Build any report yourself: pick a report type, filter it, choose the columns —
          then generate it, save it for later, and download it as CSV, PDF or Excel.
          The download carries exactly the filters you see on screen.
        </p>

        {/* Steps — 1 Report type → 2 Filters → 3 Columns → 4 Generate & download. */}
        <div
          className="mb-4 flex flex-wrap items-center gap-x-2 gap-y-1"
          aria-label="How it works"
        >
          {STEPS.map((s, i) => (
            <span key={s} className="flex items-center gap-1.5">
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-grad-primary text-[11px] font-bold text-white">
                {i + 1}
              </span>
              <span className="text-xs font-semibold text-ink">{s}</span>
              {i < STEPS.length - 1 && (
                <span aria-hidden className="ml-1 text-xs text-faint">›</span>
              )}
            </span>
          ))}
        </div>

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
              {dataset.label} · {dataset.supports.dates ? `${range.from} to ${range.to}` : "as of now"}
              {rows !== null ? ` · ${rows.length} rows` : ""}
            </span>
          )}
        </div>

        {configOpen && (
          <div className="space-y-4">
            <PremiumFilterBar
              title="1 · Report type"
              hasActiveFilters={false}
              resultText={undefined}
            >
              <FilterSelect
                label="Report type"
                value={datasetId}
                onChange={setDatasetId}
                groups={REPORT_GROUPS}
              />
              <span className="max-w-md text-xs leading-relaxed text-muted">{dataset.hint}</span>
            </PremiumFilterBar>

            <PremiumFilterBar
              title="2 · Filters"
              hasActiveFilters={activeChips.length > 0}
              onClear={clearFilters}
              activeChips={activeChips}
            >
              {dataset.supports.dates && <FilterDateRange range={range} onChange={setRange} />}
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
              {dataset.supports.item && (
                <FilterPicker
                  label="Item Code"
                  placeholder="Type code, name or SKU — or press F1"
                  options={null} searchOptions={productSearch}
                  value={item}
                  onPick={(o) => {
                    setItem(o);
                    setApplyItem(true);
                  }}
                  onClear={() => setItem(null)}
                  f1Opens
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
                <FilterSelect label="Department" value={department} onChange={(v) => {
                  setDepartment(v);
                  setApplyDepartment(true);
                }} options={deptOptions} />
              )}
              {dataset.supports.status && (
                <FilterSelect label="Stock status" value={status} onChange={(v) => setStatus(v as StatusFilter)} options={STATUS_OPTIONS} />
              )}
              {dataset.supports.balance && (
                <FilterSelect label="Balance" value={balance} onChange={(v) => setBalance(v as BalanceFilter)} options={BALANCE_OPTIONS} />
              )}
              {dataset.supports.paymentType && (
                <FilterSelect label="Payment type" value={paymentType} onChange={(v) => setPaymentType(v as ReceiptKindFilter)} options={RECEIPT_KIND_OPTIONS} />
              )}
              {dataset.supports.applyToggles && (
                <div className="flex min-w-[220px] flex-1 flex-wrap items-center gap-x-5 gap-y-2">
                  <label className="flex cursor-pointer items-center gap-2 text-sm text-ink2">
                    <input
                      type="checkbox"
                      checked={applyItem}
                      disabled={!item}
                      onChange={(e) => setApplyItem(e.target.checked)}
                      className="h-4 w-4 accent-emerald-600"
                    />
                    Apply Item Filter
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 text-sm text-ink2">
                    <input
                      type="checkbox"
                      checked={applyDepartment}
                      disabled={department === "all"}
                      onChange={(e) => setApplyDepartment(e.target.checked)}
                      className="h-4 w-4 accent-emerald-600"
                    />
                    Apply Department Filter
                  </label>
                  <span className="text-xs text-muted">
                    Untick to ignore that filter — the picked value stays, it just does not filter.
                  </span>
                </div>
              )}
              {dataset.supports.department && (departments ?? []).length === 0 && (
                <span className="max-w-md text-xs leading-relaxed text-muted">
                  No departments on this shop yet — the list will appear here once departments exist.
                </span>
              )}
            </PremiumFilterBar>

            <div>
              <span className="block text-xs font-bold uppercase tracking-wider text-ink">3 · Columns to show</span>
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
              <ExportButtons base={`/api/retail/exports/${dataset.exportKind}`} query={dataset.exportQuery(filters)} />
              <span className="text-xs text-muted">
                {dataset.supports.dates
                  ? `Range ${range.from} to ${range.to} — the download carries these same filters.`
                  : "Stock is always as of now — the download carries these same filters."}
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
                {rows.length} rows — showing {(resultPage - 1) * 100 + 1}–{Math.min(rows.length, resultPage * 100)}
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
                    {rows.slice((resultPage - 1) * 100, resultPage * 100).map((r, i) => (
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
              {rows.length > 100 && (
                <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
                  <button type="button" className={btnGhostCls} disabled={resultPage <= 1} onClick={() => setResultPage((pg) => Math.max(1, pg - 1))}>← Previous</button>
                  <span className="text-muted">Page {resultPage} of {Math.ceil(rows.length / 100)} — totals cover all {rows.length} rows</span>
                  <button type="button" className={btnGhostCls} disabled={resultPage >= Math.ceil(rows.length / 100)} onClick={() => setResultPage((pg) => pg + 1)}>Next →</button>
                </div>
              )}
            </>
          )}
        </Card>
      )}

      {/* Save + saved reports. */}
      <Card title="Saved custom reports">
        <div className="mb-3 flex flex-wrap items-end gap-3">
          <label className="block min-w-0 flex-1 text-xs font-semibold uppercase tracking-wider text-faint @md:col-span-2">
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
