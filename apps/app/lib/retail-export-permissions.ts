// Export permission mapping (mix audit Dec 17, slice B1).
//
// An export file carries the SAME rows as its screen, so it needs
// the SAME tick as its screen — on top of the generic
// "Export / download" (export_data) tick. Before this map the
// export route checked export_data only, and the counter role
// held export_data by legacy default, so a counter user with no
// report ticks could download every report (income statement,
// audit trail, ledgers…) straight from the API.
//
// Every export kind maps to exactly one screen tick:
//   * report kinds   -> that report's own `report:<id>` tick
//     (the Dec 15 per-report breakdown — unticking a report in
//     Users now also stops its download);
//   * directory kinds -> the tick that opens that directory
//     (products/stock = See stock, customers = Add customers,
//     suppliers = Supplier Ledgers report tick is NOT used here:
//     the Suppliers directory is purchase work);
//   * dashboard      -> See reports (the dashboard figures tick);
//   * receiving      -> See reports (its report route's gate).
// The Custom Report Builder (source=builder) additionally needs
// the Custom Reports report tick, so builder datasets cannot be
// pulled by a user the owner kept out of the builder.
// The owner always holds every tick (retail-permissions-core),
// so owner downloads are unchanged.
import type { RetailExportKind } from "./retail-csv.ts";

export const EXPORT_KIND_PERMISSION: Record<RetailExportKind, string> = {
  products: "stock_view",
  stock: "stock_view",
  sales: "report:sales-by-day",
  credit: "report:customer-ledgers",
  "stock-health": "report:stock-health",
  tax: "report:sales-tax",
  monthly: "report:sales-by-day",
  "top-selling": "report:top-selling",
  purchases: "report:purchases",
  expenses: "report:expenses",
  "manual-profits": "report:manual-profits",
  ledgers: "report:customer-ledgers",
  "sales-report": "report:sales-by-day",
  "customer-ageing": "report:customer-ageing",
  "card-banks": "report:card-banks",
  "bank-summary": "report:bank-summary",
  "income-statement": "report:income-statement",
  "inventory-worth": "report:inventory-worth",
  "receivable-payable": "report:receivable-payable",
  "bank-deposits": "report:bank-deposits",
  "customer-receipts": "report:customer-receipts",
  "supplier-payments": "report:supplier-payments",
  "cash-position": "report:cash-position",
  "product-profit": "report:product-profit",
  "audit-trail": "report:audit-trail",
  dashboard: "reports_view",
  "supplier-payables": "report:supplier-payables",
  "customer-sales": "report:customer-sales",
  "salesperson-sales": "report:salesperson-sales",
  "discounted-items": "report:discounted-items",
  "return-items": "report:return-items",
  "account-ledger": "report:account-ledger",
  customers: "customers_manage",
  suppliers: "purchase",
  "customer-ledger": "report:customer-ledgers",
  "supplier-ledger": "report:supplier-ledgers",
  "customer-ledger-list": "report:customer-ledgers",
  "supplier-ledger-list": "report:supplier-ledgers",
  "all-items": "report:inventory-snapshot",
  audit: "report:audit",
  "price-change-history": "report:price-change-history",
  transfers: "report:branch-transfers",
  "bill-profit": "report:bill-profit",
  "bill-audit": "report:bill-audit",
  "fbr-tax": "report:fbr-sales-tax",
  "pra-tax": "report:pra-sales-tax",
  "purchase-returns": "report:purchase-returns",
  "head-office": "report:h-office",
  receiving: "reports_view",
  exceptions: "report:cashier-exceptions",
  "missed-sales": "report:missed-sales",
};

/** Ticks an export download needs, beyond export_data itself. */
export function exportKindPermissions(
  kind: RetailExportKind,
  isBuilderExport: boolean,
): string[] {
  const ticks = [EXPORT_KIND_PERMISSION[kind]];
  if (isBuilderExport && !ticks.includes("report:custom-reports")) {
    ticks.push("report:custom-reports");
  }
  return ticks;
}
