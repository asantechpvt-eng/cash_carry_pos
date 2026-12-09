// Retail list search (10 Nov 2026, owner order: a search field
// belongs wherever a list should be searchable) — the pure filter
// predicates for the /retail/* lists that gained a search box.
// Same style as filterCustomers / filterSuppliers: trim the query,
// lowercase it, match it against the row's searchable fields joined
// into one haystack. A blank query returns every row.
//
// The two server-capped lists (transfers, day-close sales) do NOT
// use these — their search runs on the server before the cap, so a
// client filter over the loaded page would lie. See
// fetchTransferList ({ q }) and the day-close route (?q=).
import type { RetailCategoryRow } from "./retail-categories";
import type { PurchaseReportGrn } from "./retail-purchases-store";

/** True when the query appears anywhere in the joined fields. */
export function matchesQuery(
  fields: readonly (string | null | undefined)[],
  query: string,
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return fields
    .map((f) => f ?? "")
    .join(" ")
    .toLowerCase()
    .includes(q);
}

function filterRows<T>(
  rows: readonly T[],
  query: string,
  pick: (row: T) => readonly (string | null | undefined)[],
): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...rows];
  return rows.filter((r) => matchesQuery(pick(r), q));
}

export interface BranchSearchRow {
  name: string;
  code: string | null;
  address: string | null;
  phone: string | null;
}

/** Branches table: name / code / address / phone. */
export function filterBranches<T extends BranchSearchRow>(
  rows: readonly T[],
  query: string,
): T[] {
  return filterRows(rows, query, (r) => [r.name, r.code, r.address, r.phone]);
}

/** Categories table: category name (label or raw name). */
export function filterCategories<T extends RetailCategoryRow>(
  rows: readonly T[],
  query: string,
): T[] {
  return filterRows(rows, query, (r) => [r.label, r.category]);
}

export interface DepartmentSearchRow {
  name: string;
  code: string | null;
  branch_name: string | null;
  manager_name: string | null;
}

/** Departments table: name / code / branch / manager. */
export function filterDepartments<T extends DepartmentSearchRow>(
  rows: readonly T[],
  query: string,
): T[] {
  return filterRows(rows, query, (r) => [
    r.name,
    r.code,
    r.branch_name,
    r.manager_name,
  ]);
}

export interface ExpenseSearchRow {
  note: string | null;
  category_name: string;
  account_name?: string;
}

/** Expenses list: detail (note) / expense head. The KPIs and the
 * footer total stay the date-filter totals — search only narrows
 * the visible list. */
export function filterExpenses<T extends ExpenseSearchRow>(
  rows: readonly T[],
  query: string,
): T[] {
  return filterRows(rows, query, (r) => [
    r.note,
    r.category_name,
    r.account_name,
  ]);
}

export interface ManualProfitSearchRow {
  source: string;
  note: string | null;
  created_by_name: string | null;
}

/** Manual profits table: source / note / recorded-by. */
export function filterManualProfits<T extends ManualProfitSearchRow>(
  rows: readonly T[],
  query: string,
): T[] {
  return filterRows(rows, query, (r) => [r.source, r.note, r.created_by_name]);
}

/** Purchases (GRN) table: GRN no / supplier / status. */
export function filterPurchaseGrns<T extends PurchaseReportGrn>(
  rows: readonly T[],
  query: string,
): T[] {
  return filterRows(rows, query, (r) => [r.grn_no, r.supplier_name, r.status]);
}

export interface TopSellingSearchRow {
  product_name: string;
}

/** Top-selling ranking: product name. */
export function filterTopSelling<T extends TopSellingSearchRow>(
  rows: readonly T[],
  query: string,
): T[] {
  return filterRows(rows, query, (r) => [r.product_name]);
}

export interface SchemeSearchRow {
  id: string;
  name: string;
  typeLabel: string;
  ruleText: string;
  is_active: boolean;
}

/** Schemes table: name / type label / rule text / active-or-off. */
export function filterSchemes<T extends SchemeSearchRow>(
  rows: readonly T[],
  query: string,
): T[] {
  return filterRows(rows, query, (r) => [
    r.name,
    r.typeLabel,
    r.ruleText,
    r.is_active ? "active" : "off",
  ]);
}

export interface StockAdjustmentSearchRow {
  product_name: string;
  product_sku: string;
  reason_label: string;
  note: string | null;
}

/** Stock adjustments history: product / SKU / reason / note. */
export function filterStockAdjustments<T extends StockAdjustmentSearchRow>(
  rows: readonly T[],
  query: string,
): T[] {
  return filterRows(rows, query, (r) => [
    r.product_name,
    r.product_sku,
    r.reason_label,
    r.note,
  ]);
}

export interface PurchaseReturnSearchRow {
  return_no: string;
  supplier_name: string;
  status: string;
  /** (211) Searchable too: reason + linked GRN. */
  reason?: string | null;
  grn_no?: string | null;
}

/** Purchase returns history: return no / supplier / status / reason / GRN. */
export function filterPurchaseReturns<T extends PurchaseReturnSearchRow>(
  rows: readonly T[],
  query: string,
): T[] {
  return filterRows(rows, query, (r) => [
    r.return_no,
    r.supplier_name,
    r.status,
    r.reason ?? "",
    r.grn_no ?? "",
  ]);
}

export interface LedgerCustomerSearchRow {
  name: string;
  phone: string;
}

/** Customer ledgers table (Reports): customer name / phone. */
export function filterLedgerCustomers<T extends LedgerCustomerSearchRow>(
  rows: readonly T[],
  query: string,
): T[] {
  return filterRows(rows, query, (r) => [r.name, r.phone]);
}

export interface ReportExpenseSearchRow {
  category_name: string;
  note: string | null;
  account_name: string;
  branch_name: string;
}

/** Reports expenses list: category / note / account / branch. */
export function filterReportExpenses<T extends ReportExpenseSearchRow>(
  rows: readonly T[],
  query: string,
): T[] {
  return filterRows(rows, query, (r) => [
    r.category_name,
    r.note,
    r.account_name,
    r.branch_name,
  ]);
}
