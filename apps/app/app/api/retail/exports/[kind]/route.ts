import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  notFound,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
  forbidden,
  sessionRole,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { fetchMyPermissions, requirePermission } from "@/lib/retail-permissions";
import { exportKindPermissions } from "@/lib/retail-export-permissions";
import {
  branchLockRefused,
  fetchActorBranchLock,
  lockedBranchId,
} from "@/lib/branch-stock";
import { saleMethodDisplayLabel, splitLegsFromStored } from "@/lib/retail-split";
import { billRefForSale } from "@/lib/retail-receipt";
import { parseRetailBranchParam } from "@/lib/retail-stock";
import { fetchBillProfitExportRows } from "@/lib/retail-bill-profit-store";
import { fetchBillAuditExportRows } from "@/lib/retail-bill-audit-store";
import { isBillAuditType } from "@/lib/retail-bill-audit";
import { fetchTaxReportExportRows } from "@/lib/retail-tax-report-store";
import { isTaxBillFilter } from "@/lib/retail-tax-report";
import {
  BILL_PROFIT_PAYMENT_FILTERS,
  isBillProfitSort,
} from "@/lib/retail-bill-profit";
import { matchesCategory } from "@/lib/retail-categories";
import { isRetailExportKind, paisaToRupeesText } from "@/lib/retail-csv";
import {
  accountLedgerExportTable,
  allItemsExportTable,
  auditTrailExportTable,
  builderCustomersExportTable,
  builderSuppliersExportTable,
  bankDepositsExportTable,
  bankSummaryExportTable,
  cardBanksExportTable,
  cashPositionExportTable,
  creditExportTable,
  customerAgeingExportTable,
  customerLedgerExportTable,
  customerLedgerListExportTable,
  customerReceiptsExportTable,
  customerSalesExportTable,
  customersExportTable,
  dashboardExportTable,
  expensesExportTable,
  exportFileResponse,
  filterExportTableBySearch,
  incomeStatementExportTable,
  inventoryWorthExportTable,
  isRetailExportFormat,
  manualProfitsExportTable,
  monthlyExportTable,
  billProfitExportTable,
  billAuditExportTable,
  taxReportExportTable,
  productProfitExportTable,
  priceChangeHistoryExportTable,
  productsExportTable,
  purchasesExportTable,
  purchaseReturnsExportTable,
  receivablePayableExportTable,
  salesExportTable,
  discountedItemsExportTable,
  itemSalesReportExportTable,
  returnItemsExportTable,
  auditExportTable,
  salespersonSalesExportTable,
  salesReportExportTable,
  stockExportTable,
  deadStockExportTable,
  stockHealthExportTable,
  stockHealthSectionExportTable,
  slowStockExportTable,
  supplierLedgerExportTable,
  supplierLedgerListExportTable,
  supplierPayablesExportTable,
  supplierPaymentsExportTable,
  suppliersExportTable,
  taxExportTable,
  topSellingExportTable,
  transfersExportTable,
  headOfficeExportTable,
  receivingExportTable,
  exceptionsExportTable,
  missedSalesExportTable,
  type ExportTable,
} from "@/lib/retail-export";
import { CUSTOMER_COLUMNS } from "@/lib/customers";
import {
  attachCustomerOutstanding,
  filterCustomers,
  karachiDateOf,
  type CustomerBalanceFilter,
} from "@/lib/retail-customers-page";
import {
  filterSuppliers,
  type SupplierBalanceFilter,
} from "@/lib/retail-suppliers";
import {
  fetchBankSummary,
  fetchCardBankLegs,
  fetchCustomerAgeing,
  fetchIncomeStatement,
  fetchInventoryWorth,
  fetchReceivablePayable,
} from "@/lib/retail-reports-a-suite-store";
import {
  fetchPerBranchSupplierPayables,
  fetchSupplierDetail,
  fetchSupplierLedger,
} from "@/lib/retail-supplier-ledger-store";
import {
  fetchAccountLedger,
  fetchAuditTrail,
  fetchBankDeposits,
  fetchCashPosition,
  fetchCustomerReceipts,
  fetchCustomerSales,
  fetchDailyProductProfit,
  fetchProductProfit,
  fetchSupplierPayments,
} from "@/lib/retail-reports-c7-store";
import { formatAuditDetails } from "@/lib/retail-reports-c7";
import { fetchSalespersonSales } from "@/lib/retail-salesperson-report-store";
import { fetchDiscountedItems } from "@/lib/retail-discounted-items-store";
import { fetchReturnItems } from "@/lib/retail-return-items-store";
import { fetchAuditReport } from "@/lib/retail-audit-store";
import {
  fetchPriceChangeHistory,
  PRICE_HISTORY_FIELD_LABELS,
} from "@/lib/retail-price-history-store";
import {
  parseStoredSplitLegs,
  summarizeSplitLegs,
} from "@/lib/retail-split-legs";
import { fetchTenantName } from "@/lib/retail-report-route";
import {
  filterExportRows,
  type ExportFilterRow,
} from "@/lib/retail-consolidated";
import {
  fetchPerBranchCredit,
  fetchPerBranchStockValue,
} from "@/lib/retail-consolidated-store";
import {
  grossProfitEstimatePaisa,
  isRetailSalesGroupBy,
  summarizeRetailSales,
  type RetailReportSaleRow,
} from "@/lib/retail-dashboard";
import { fetchCreditCustomers, fetchCustomerLedger } from "@/lib/retail-credit-store";
import { fetchCustomerLedgerActivity } from "@/lib/retail-ledger-store";
import {
  inRangeBounds,
  isLedgerRange,
  ledgerPartyFilename,
  ledgerRangeLabel,
  ledgerRowStatus,
  resolveLedgerBounds,
  summarizeCustomerLedger,
  type LedgerRange,
  type RangeBounds,
} from "@/lib/retail-ledgers";
import {
  fetchManualExpenseTotalPaisa,
  fetchRetailExpenses,
} from "@/lib/retail-expenses-store";
import { fetchManualProfits } from "@/lib/retail-manual-profits-store";
import { fetchMonthlySalesProfit } from "@/lib/retail-monthly-store";
import { fetchPurchases } from "@/lib/retail-purchases-store";
import { filterPurchaseGrns, filterTopSelling } from "@/lib/retail-list-search";
import { fetchCashierExceptions } from "@/lib/retail-exceptions-store";
import { listMissedSales } from "@/lib/retail-missed-sales-store";
import { fetchPurchaseReturnReport } from "@/lib/retail-purchase-return-report-store";
import { fetchHOfficeAccounts, fetchHOfficeEntries } from "@/lib/retail-h-office-store";
import { fetchReceivingReport } from "@/lib/retail-cash-movements-store";
import {
  applyBuilderExportOptions,
  parseBuilderExportOptions,
} from "@/lib/retail-builder-export";
import {
  fetchLowStockThreshold,
  fetchStock,
  fetchSupplierProductIds,
} from "@/lib/retail-stock-store";
import { filterStockRows, type StockFilter } from "@/lib/retail-stock";
import { fetchStockHealth } from "@/lib/retail-stock-health-store";
import { parseDeadDaysParam, parseWindowDaysParam } from "@/lib/retail-stock-health";
import { fetchTopSelling } from "@/lib/retail-top-selling-store";
import {
  fetchAllItemsReport,
  type AllItemsRow,
} from "@/lib/retail-reports-custom";
import { fetchTransferReport } from "@/lib/retail-transfer-store";
import { transferLocationLabel } from "@/lib/retail-transfer";
import { resolveRetailWave1Settings, type RetailWave1SettingsRow } from "@/lib/retail-wave1-settings";
import { currentShiftDate, shiftDateSql } from "@/lib/retail-shift-time";
import { fetchShiftSettings } from "@/lib/retail-shift-settings-store";
import {
  fetchDrawerAttribution,
  manualReturnRows,
  returnedRefundElsewhereExprSql,
  voidRefundElsewhereSql,
} from "@/lib/retail-drawer-attribution-store";

const CUSTOMER_LEDGER_KIND_LABELS: Record<string, string> = {
  credit_sale: "Credit Sale",
  payment: "Payment",
  opening: "Opening Balance",
  adjustment: "Adjustment",
};

// GET /api/retail/exports/[kind]?format=csv|pdf|xlsx — server-side
// downloads (Wave 2 h6, extended Phase 5 for Xona parity).
// kind: products | stock | sales | sales-report | credit | ledgers |
// stock-health | tax | monthly | top-selling | purchases | expenses |
// manual-profits | customer-ageing | card-banks | bank-summary |
// income-statement | inventory-worth | receivable-payable |
// bank-deposits | customer-receipts | supplier-payments |
// cash-position | product-profit | audit-trail | dashboard |
// supplier-payables | customer-sales | salesperson-sales |
// discounted-items | transfers.
// format defaults to csv (the pre-Phase-5 behaviour, byte-identical);
// pdf and xlsx render the SAME table the CSV does, so the three
// formats can never disagree with each other or with the screen.
//
// Branch + department filters (Phase B/D5, spec §3.6): the sales,
// sales-report, stock and credit kinds accept ?branch=<id|all> and
// ?department=<id|general|all> (credit: branch only — a customer
// ledger has no department, so ?department on credit is a 400).
// The filters narrow the ROWS; the table shape is unchanged, so the
// three formats still agree with each other and with the screen.
//
// Each kind carries the SAME retail gate + roles as the screen it
// belongs to:
//   products, stock   → retail_catalog, owner/supervisor/cashier
//   sales             → retail_counter, owner/supervisor (+ ?from&to)
//   credit, ledgers   → udhaar, owner/supervisor/cashier
//   stock-health, tax, monthly, top-selling, purchases, expenses,
//   manual-profits    → retail_counter, owner/supervisor
type Ctx = { params: Promise<{ kind: string }> };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const YEAR_RE = /^\d{4}$/;

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

function todayInTenantTz(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function currentMonthInTenantTz(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
  }).format(new Date());
}

function isRealDate(s: string): boolean {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** A from/to range, defaulting to the current calendar month. */
function monthRange(url: URL): { from: string; to: string } | null {
  const today = currentShiftDate();
  const from = url.searchParams.get("from") ?? today.slice(0, 8) + "01";
  const to = url.searchParams.get("to") ?? today;
  if (!DATE_RE.test(from) || !isRealDate(from)) return null;
  if (!DATE_RE.test(to) || !isRealDate(to)) return null;
  if (from > to) return null;
  return { from, to };
}

export async function GET(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const { kind } = await params;
  if (!isRetailExportKind(kind)) return badRequest("Unknown export kind");

  const url = new URL(req.url);
  const formatRaw = url.searchParams.get("format") ?? "csv";
  if (!isRetailExportFormat(formatRaw)) {
    return badRequest("format must be csv, pdf, xlsx or print");
  }
  const format = formatRaw;
  // Custom Report Builder downloads (owner Dec 7, 2026) carry
  // source=builder: the builder's Customers/Suppliers tables are
  // narrower than the directory screens' tables, and its balance
  // words (outstanding/clear) differ from the directory words
  // (owing/settled/over_limit, payable/settled) — same kind, two
  // callers, each file must match its own screen.
  const isBuilderExport = url.searchParams.get("source") === "builder";

  // (Rebase fix, Dec 8: the first arm must NOT include "customers" —
  // the third arm below gates the customers export on the "customers"
  // feature, exactly as on base 19e858c. Adding customers to the
  // first arm made the third arm unreachable and tsc flagged TS2367.)
  const featureKey =
    kind === "credit" ||
    kind === "ledgers" ||
    kind === "customer-ledger" ||
    kind === "customer-ledger-list"
      ? "udhaar"
      : kind === "products" ||
          kind === "stock" ||
          kind === "all-items" ||
          kind === "suppliers" ||
          kind === "supplier-ledger" ||
          kind === "supplier-ledger-list"
        ? "retail_catalog"
        : kind === "customers"
          ? "customers"
          : "retail_counter";
  const featureDenied = await requireFeature(session, featureKey);
  if (featureDenied) return featureDenied;
  // (DoE Train B) The dashboard export is gated on the dashboard
  // module, like the dashboard screen itself — every other kind
  // stays on the reports module, as before.
  const moduleDenied = await requireRetailModule(
    session,
    kind === "dashboard" ? "dashboard" : "reports",
  );
  if (moduleDenied) return moduleDenied;
  const roles =
    kind === "sales" || kind === "sales-report" || kind === "stock-health" || kind === "tax" ||
    kind === "monthly" || kind === "top-selling" || kind === "purchases" ||
    kind === "expenses" || kind === "manual-profits" || kind === "ledgers" ||
    kind === "customer-ageing" || kind === "card-banks" || kind === "bank-summary" ||
    kind === "income-statement" || kind === "inventory-worth" || kind === "receivable-payable" ||
    kind === "bank-deposits" || kind === "customer-receipts" || kind === "supplier-payments" ||
    kind === "cash-position" || kind === "product-profit" || kind === "audit-trail" ||
    kind === "price-change-history" ||
    kind === "dashboard" || kind === "supplier-payables" || kind === "customer-sales" ||
    kind === "salesperson-sales" || kind === "discounted-items" || kind === "return-items" ||
    kind === "bill-profit" || kind === "bill-audit" || kind === "fbr-tax" || kind === "pra-tax" || kind === "account-ledger" || kind === "all-items" || kind === "suppliers" || kind === "customer-ledger" || kind === "supplier-ledger" ||
    kind === "customer-ledger-list" || kind === "supplier-ledger-list" || kind === "audit" || kind === "transfers" || kind === "purchase-returns" || kind === "head-office" || kind === "receiving" || kind === "exceptions" || kind === "missed-sales"
      ? ["owner", "supervisor", "cashier", "accountant"]
      : ["owner", "supervisor", "cashier", "accountant"];
  const denied = await requireRole(session, roles);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "export_data");
  if (permDenied) return permDenied;
  // Downloads from the hub Exports card also need its own tick
  // (matrix audit Dec 21) — screen exports do not.
  if (url.searchParams.get("via") === "exports") {
    const exportsDenied = await requirePermission(session, "report:exports");
    if (exportsDenied) return exportsDenied;
  }
  // (Mix audit Dec 17, B1) The file carries the screen's rows, so
  // it needs the screen's tick too — export_data alone let a
  // counter user download every report. Builder downloads also
  // need the Custom Reports tick.
  for (const tick of exportKindPermissions(kind, isBuilderExport)) {
    const kindDenied = await requirePermission(session, tick);
    if (kindDenied) return kindDenied;
  }
  if (
    kind === "bill-profit" || kind === "product-profit" ||
    kind === "manual-profits" || kind === "income-statement"
  ) {
    const profitDenied = await requirePermission(session, "profit_view");
    if (profitDenied) return profitDenied;
  }
  const canSeeProfit = (await fetchMyPermissions(session)).includes("profit_view");

  // Per-kind query params, validated before any DB work.
  let range: { from: string; to: string } | null = null;
  if (kind === "sales") {
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    if ((from !== null && !DATE_RE.test(from)) || (to !== null && !DATE_RE.test(to))) {
      return badRequest("from/to must be in YYYY-MM-DD format");
    }
    range = { from: from ?? "", to: to ?? "" };
  }
  if (kind === "purchases" || kind === "expenses" || kind === "manual-profits" || kind === "sales-report" ||
      kind === "card-banks" || kind === "bank-summary" || kind === "income-statement" || kind === "receivable-payable" ||
      kind === "bank-deposits" || kind === "customer-receipts" || kind === "supplier-payments" ||
      kind === "cash-position" || kind === "product-profit" || kind === "audit-trail" ||
      kind === "price-change-history" ||
      kind === "customer-sales" || kind === "salesperson-sales" || kind === "discounted-items" ||
      kind === "return-items" || kind === "account-ledger" || kind === "audit" ||
      kind === "bill-profit" || kind === "bill-audit" ||
      kind === "fbr-tax" || kind === "pra-tax" || kind === "head-office" || kind === "receiving" || kind === "exceptions" || kind === "missed-sales") {
    range = monthRange(url);
    if (!range) return badRequest("from/to must be valid dates in YYYY-MM-DD format, from on or before to");
  }
  // transfers (Dec 8, 2026): the date is OPTIONAL on the transfers
  // report — absent from/to means ALL time, not the current month
  // (monthRange above would silently narrow an All-time download
  // to this month and the file would disagree with the screen).
  // "" here means "no bound"; the builder maps it back to null.
  if (kind === "transfers" || kind === "purchase-returns") {
    const fromP = url.searchParams.get("from");
    const toP = url.searchParams.get("to");
    if (
      (fromP !== null && (!DATE_RE.test(fromP) || !isRealDate(fromP))) ||
      (toP !== null && (!DATE_RE.test(toP) || !isRealDate(toP))) ||
      (fromP !== null && toP !== null && fromP > toP)
    ) {
      return badRequest("from/to must be valid dates in YYYY-MM-DD format, from on or before to");
    }
    range = { from: fromP ?? "", to: toP ?? "" };
  }
  // stock-health (dead stock): ?from=&to= is the optional last-sold
  // date range on screen — absent means no bound, never this month.
  if (kind === "stock-health") {
    const fromP = url.searchParams.get("from");
    const toP = url.searchParams.get("to");
    if (
      (fromP !== null && fromP !== "" && (!DATE_RE.test(fromP) || !isRealDate(fromP))) ||
      (toP !== null && toP !== "" && (!DATE_RE.test(toP) || !isRealDate(toP))) ||
      (fromP && toP && fromP > toP)
    ) {
      return badRequest("from/to must be valid dates in YYYY-MM-DD format, from on or before to");
    }
    range = { from: fromP ?? "", to: toP ?? "" };
  }
  if (kind === "transfers") {
    const statusRaw = url.searchParams.get("status") ?? "all";
    if (statusRaw !== "all" && !["draft", "in_transit", "received", "cancelled"].includes(statusRaw)) {
      return badRequest("status must be one of: all, draft, in_transit, received, cancelled");
    }
    if ((url.searchParams.get("category") ?? "").length > 120) {
      return badRequest("category is too long");
    }
    if ((url.searchParams.get("q") ?? "").length > 120) {
      return badRequest("q is too long");
    }
  }
  if (kind === "purchase-returns") {
    const statusRaw = url.searchParams.get("status") ?? "all";
    if (!["all", "draft", "sent", "cancelled"].includes(statusRaw)) {
      return badRequest("status must be one of: all, draft, sent, cancelled");
    }
    const supplierRaw = url.searchParams.get("supplier_id");
    if (supplierRaw !== null && !/^[0-9a-f-]{36}$/i.test(supplierRaw)) {
      return badRequest("supplier_id must be a valid id");
    }
    if ((url.searchParams.get("q") ?? "").length > 120) {
      return badRequest("q is too long");
    }
  }
  // (Dec 7, owner order) Per-party ledger reports: ?range=<preset
  // or custom> (&from=YYYY-MM-DD&to=YYYY-MM-DD for custom) +
  // ?customer_id / ?supplier_id for the single-party kinds.
  // Default is all-time — the credit page's own nature — so a
  // plain ?customer_id=…&format=pdf still downloads the full
  // specific report.
  let ledgerBounds: RangeBounds | null = null;
  let ledgerLabel = "All Time";
  let ledgerPartyId: string | null = null;
  let ledgerPartyMissing = false;
  // The range the per-party filename carries (below) — hoisted so
  // the table branches can name the file after the party + range.
  let ledgerRangeRaw: LedgerRange = "all-time";
  let ledgerFrom: string | undefined;
  let ledgerTo: string | undefined;
  if (
    kind === "customer-ledger" ||
    kind === "supplier-ledger" ||
    kind === "customer-ledger-list" ||
    kind === "supplier-ledger-list"
  ) {
    const rangeRaw = url.searchParams.get("range") ?? "all-time";
    if (!isLedgerRange(rangeRaw)) return badRequest("Unknown ledger range");
    ledgerRangeRaw = rangeRaw;
    const from = url.searchParams.get("from") ?? undefined;
    const to = url.searchParams.get("to") ?? undefined;
    ledgerFrom = from;
    ledgerTo = to;
    if (rangeRaw === "custom" && resolveLedgerBounds("custom", from, to) === null) {
      return badRequest("from/to must be valid dates in YYYY-MM-DD format, from on or before to");
    }
    ledgerBounds = resolveLedgerBounds(rangeRaw, from, to);
    ledgerLabel = ledgerRangeLabel(rangeRaw, from, to);
    const partyParam = url.searchParams.get(
      kind.startsWith("customer") ? "customer_id" : "supplier_id",
    );
    if (kind === "customer-ledger" || kind === "supplier-ledger") {
      if (!partyParam) return badRequest("customer_id (or supplier_id) is required");
      if (!isUuid(partyParam)) return badRequest("Unknown customer or supplier");
    } else if (partyParam !== null && !isUuid(partyParam)) {
      return badRequest("Unknown customer or supplier");
    }
    ledgerPartyId = partyParam;
  }
  let asOf = todayInTenantTz();
  if (kind === "customer-ageing") {
    const asOfParam = url.searchParams.get("asOf");
    if (asOfParam !== null && (!DATE_RE.test(asOfParam) || !isRealDate(asOfParam))) {
      return badRequest("asOf must be in YYYY-MM-DD format");
    }
    asOf = asOfParam ?? asOf;
  }
  let month = currentMonthInTenantTz();
  if (kind === "tax") {
    const monthParam = url.searchParams.get("month");
    if (monthParam !== null && !MONTH_RE.test(monthParam)) {
      return badRequest("month must be in YYYY-MM format");
    }
    month = monthParam ?? month;
  }
  let year = Number(todayInTenantTz().slice(0, 4));
  if (kind === "monthly") {
    const yearParam = url.searchParams.get("year");
    if (yearParam !== null && (!YEAR_RE.test(yearParam) || Number(yearParam) < 2000 || Number(yearParam) > 2100)) {
      return badRequest("year must be a four-digit year between 2000 and 2100");
    }
    year = yearParam === null ? year : Number(yearParam);
  }
  let days = 30;
  let limit = 20;
  // Top Selling date filter (owner Dec 17, 2026): an exact
  // From/To window wins over days, exactly as the screen sends it,
  // so the download always matches the ranking on screen.
  let topSellingRange: { from: string; to: string } | null = null;
  if (kind === "top-selling") {
    const daysRaw = url.searchParams.get("days") ?? "30";
    if (!["7", "30", "90"].includes(daysRaw)) return badRequest("days must be 7, 30 or 90");
    days = Number(daysRaw);
    const fromP = url.searchParams.get("from");
    const toP = url.searchParams.get("to");
    if (
      (fromP === null) !== (toP === null) ||
      (fromP !== null && (!DATE_RE.test(fromP) || !isRealDate(fromP))) ||
      (toP !== null && (!DATE_RE.test(toP) || !isRealDate(toP))) ||
      (fromP !== null && toP !== null && fromP > toP)
    ) {
      return badRequest("from/to must be valid dates in YYYY-MM-DD format, from on or before to");
    }
    if (fromP !== null && toP !== null) topSellingRange = { from: fromP, to: toP };
    const limitRaw = url.searchParams.get("limit") ?? "20";
    limit = Number(limitRaw);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      return badRequest("limit must be between 1 and 100");
    }
  }

  // Premium filters (owner Dec 7, 2026): the item/customer/
  // department filters the screen applies are threaded through the
  // export too, so the downloaded file can never disagree with
  // the screen. Validated here, before any DB work.
  const premiumProductId = url.searchParams.get("product_id");
  if (premiumProductId !== null && !isUuid(premiumProductId)) {
    return badRequest("product_id must be a valid id");
  }
  const premiumCustomerId = url.searchParams.get("customer_id");
  if (premiumCustomerId !== null && !isUuid(premiumCustomerId)) {
    return badRequest("customer_id must be a valid id");
  }
  // Custom Report Builder datasets (owner Dec 7, 2026): one
  // supplier (Item sales, Purchases, Supplier payments, All items),
  // one receipt kind (Receipts), one balance filter (Customers,
  // Suppliers) and one stock status (All items, Stock).
  // Nimbus filters (owner Dec 7, 2026): one supplier — the
  // sales-report export narrows to bills carrying an item from it.
  const premiumSupplierId = url.searchParams.get("supplier_id");
  if (premiumSupplierId !== null && !isUuid(premiumSupplierId)) {
    return badRequest("supplier_id must be a valid id");
  }
  const premiumReceiptKind = url.searchParams.get("kind_filter");
  if (
    premiumReceiptKind !== null &&
    premiumReceiptKind !== "all" &&
    premiumReceiptKind !== "credit_sale" &&
    premiumReceiptKind !== "payment" &&
    premiumReceiptKind !== "opening" &&
    premiumReceiptKind !== "adjustment"
  ) {
    return badRequest(
      "kind_filter must be all, credit_sale, payment, opening or adjustment",
    );
  }
  const premiumBalance = url.searchParams.get("balance");
  if (
    premiumBalance !== null &&
    premiumBalance !== "all" &&
    premiumBalance !== "outstanding" &&
    premiumBalance !== "clear"
  ) {
    return badRequest("balance must be all, outstanding or clear");
  }
  const premiumStatus = url.searchParams.get("status");
  if (
    premiumStatus !== null &&
    premiumStatus !== "all" &&
    premiumStatus !== "in" &&
    premiumStatus !== "low" &&
    premiumStatus !== "out"
  ) {
    return badRequest("status must be all, in, low or out");
  }
  const premiumDepartment = url.searchParams.get("department");
  if (
    premiumDepartment !== null &&
    premiumDepartment !== "general" &&
    premiumDepartment !== "all" &&
    !isUuid(premiumDepartment)
  ) {
    return badRequest("department must be a valid id or 'general'");
  }
  const premiumDepartmentId =
    premiumDepartment === null || premiumDepartment === "all"
      ? null
      : premiumDepartment;
  // Fast moving items (owner Dec 8, 2026): the Top Selling
  // screen's category filter threads through its export too, so
  // the file matches the filtered screen.
  const premiumCategoryRaw = url.searchParams.get("category");
  const premiumCategory =
    premiumCategoryRaw === null ? null : premiumCategoryRaw.trim();
  if (premiumCategory !== null && (premiumCategory.length === 0 || premiumCategory.length > 120)) {
    return badRequest("category must be between 1 and 120 characters");
  }
  const premiumItemId = url.searchParams.get("itemId");
  if (premiumItemId !== null && premiumItemId.length > 128) {
    return badRequest("itemId must be at most 128 characters");
  }
  const premiumAccountId = url.searchParams.get("account_id");
  if (premiumAccountId !== null && !isUuid(premiumAccountId)) {
    return badRequest("account_id must be a valid id");
  }
  // Stock Nimbus filter (owner Dec 7, 2026): the Stock screen's
  // item/supplier/status/text filters thread through the stock
  // export too, so the file matches the filtered screen. Department
  // + branch already flow through deptFilter/branchFilter below.
  const stockSupplierId = url.searchParams.get("supplier_id");
  if (kind === "stock" && stockSupplierId !== null && !isUuid(stockSupplierId)) {
    return badRequest("supplier_id must be a valid id");
  }
  // Category filter (owner Dec 8, 2026): the Stock screen's
  // category picker rides the download, so the file is the
  // filtered screen. Same rule as the stock API: "" =
  // uncategorised, a name = exact trimmed match.
  const stockCategory = url.searchParams.get("category");
  if (
    (kind === "stock" || kind === "products") &&
    stockCategory !== null &&
    stockCategory.length > 120
  ) {
    return badRequest("category must be at most 120 characters");
  }
  const stockStatusRaw = url.searchParams.get("status");
  const stockStatus: StockFilter | null =
    kind === "stock" && stockStatusRaw !== null && stockStatusRaw !== "all"
      ? (stockStatusRaw as StockFilter)
      : null;
  if (
    kind === "stock" &&
    stockStatusRaw !== null &&
    !["all", "in_stock", "low", "out", "expired"].includes(stockStatusRaw)
  ) {
    return badRequest("status must be all, in_stock, low, out or expired");
  }
  const stockQ = url.searchParams.get("q");
  if (kind === "stock" && stockQ !== null && stockQ.length > 128) {
    return badRequest("q must be at most 128 characters");
  }
  // Store Wise (owner Dec 7, 2026): the sales-report export also
  // groups by store or counter — validated here, before any DB
  // work, so the handler below never returns a response object
  // from inside the table builder. Nimbus Report Type "Items"
  // (owner Dec 7, 2026) groups by product instead — handled by
  // its own branch below, never through summarizeRetailSales.
  const groupByRaw = url.searchParams.get("groupBy") ?? "day";
  if (
    kind === "sales-report" &&
    groupByRaw !== "item" &&
    !isRetailSalesGroupBy(groupByRaw)
  ) {
    return badRequest(`groupBy must be day, branch, counter or item, got "${groupByRaw}"`);
  }

  // Directory exports (owner Dec 7, 2026): the Customers /
  // Suppliers screens' filters, threaded through the download so
  // the file matches the filtered screen. Validated here, before
  // any DB work.
  const dirQuery = url.searchParams.get("q") ?? "";
  if (dirQuery.length > 128) return badRequest("q must be at most 128 characters");
  const dirGroup = url.searchParams.get("group") ?? "";
  if (dirGroup.length > 80) return badRequest("group must be at most 80 characters");
  const dirType = url.searchParams.get("type") ?? "";
  if (dirType !== "" && !isUuid(dirType)) return badRequest("type must be a valid id");
  const dirBalanceRaw = url.searchParams.get("balance") ?? "all";
  const dirCustomerBalance: CustomerBalanceFilter =
    dirBalanceRaw === "owing" || dirBalanceRaw === "settled" || dirBalanceRaw === "over_limit"
      ? dirBalanceRaw
      : "all";
  const dirSupplierBalance: SupplierBalanceFilter =
    dirBalanceRaw === "payable" || dirBalanceRaw === "settled" ? dirBalanceRaw : "all";
  if (
    !isBuilderExport &&
    (kind === "customers" || kind === "suppliers") &&
    dirBalanceRaw !== "all" &&
    ((kind === "customers" &&
      !["owing", "settled", "over_limit"].includes(dirBalanceRaw)) ||
      (kind === "suppliers" && !["payable", "settled"].includes(dirBalanceRaw)))
  ) {
    return badRequest("balance is not a valid filter for this directory");
  }
  // Added-on date range (directory screens): both ends optional,
  // each a real date, from on or before to.
  const dirFrom = url.searchParams.get("from") ?? "";
  const dirTo = url.searchParams.get("to") ?? "";
  if (
    !isBuilderExport &&
    (kind === "customers" || kind === "suppliers") &&
    ((dirFrom !== "" && (!DATE_RE.test(dirFrom) || !isRealDate(dirFrom))) ||
      (dirTo !== "" && (!DATE_RE.test(dirTo) || !isRealDate(dirTo))) ||
      (dirFrom !== "" && dirTo !== "" && dirFrom > dirTo))
  ) {
    return badRequest("from/to must be valid dates in YYYY-MM-DD format, from on or before to");
  }

  // (Phase B/D5) Branch + department filters for the kinds that
  // carry them. Validated here, before any DB work, so an unknown
  // branch/department is a 400 and never an empty file.
  const filterable =
    kind === "sales" || kind === "sales-report" || kind === "stock" || kind === "credit" || kind === "ledgers" ||
    kind === "dashboard" || kind === "supplier-payables" || kind === "audit" || kind === "top-selling" ||
    kind === "bank-deposits" || kind === "transfers" || kind === "purchase-returns" || kind === "head-office" || kind === "receiving" || kind === "stock-health" || kind === "bill-profit" || kind === "bill-audit" || kind === "fbr-tax" || kind === "pra-tax" || kind === "purchases";
  let branchFilter: string | null = null;
  let mainBranchId: string | null = null;
  let deptFilter: string | null = null;
  // (Mix audit Dec 17, B1) Branch lock on EVERY kind, not only
  // the filterable ones: bound staff download only their own
  // branch's rows (handlers below thread branchFilter into
  // their stores); an explicit other branch / "all" is refused.
  // Owner absent/"all" stays chain-wide (branchFilter null).
  {
    const branchParam = url.searchParams.get("branch");
    const parsedBranch = parseRetailBranchParam(branchParam);
    if ("error" in parsedBranch) return badRequest(parsedBranch.error);
    const branchRole = await sessionRole(session);
    const branchLock = await withTenant(session.tenantId, (client) =>
      fetchActorBranchLock(client, session.tenantId, session.userId, branchRole),
    );
    const branchRefused = branchLockRefused(branchLock, branchParam);
    if (branchRefused) return forbidden(branchRefused);
    branchFilter = lockedBranchId(branchLock, branchParam);
    mainBranchId = branchLock.mainBranchId;
  }
  if (filterable) {
    const deptParam = url.searchParams.get("department");
    deptFilter = deptParam === null || deptParam === "all" ? null : deptParam;
    if ((kind === "credit" || kind === "ledgers" || kind === "dashboard" || kind === "supplier-payables" || kind === "bank-deposits" || kind === "transfers" || kind === "purchase-returns" || kind === "head-office" || kind === "receiving" || kind === "bill-profit" || kind === "bill-audit" || kind === "fbr-tax" || kind === "pra-tax" || kind === "purchases") && deptFilter !== null) {
      return badRequest("department does not apply to this export");
    }
    if (branchFilter !== null || deptFilter !== null) {
      const meta = await withTenant(session.tenantId, async (client) => {
        const branchesRes = await client.query<{ id: string }>(
          "SELECT id FROM branches WHERE is_active = true",
        );
        const departmentsRes = await client.query<{ id: string }>(
          "SELECT id FROM departments WHERE is_active = true",
        );
        return {
          branchIds: branchesRes.rows.map((b) => b.id),
          departmentIds: departmentsRes.rows.map((d) => d.id),
        };
      });
      if (branchFilter !== null && !meta.branchIds.includes(branchFilter)) {
        return badRequest("Unknown branch");
      }
      if (
        deptFilter !== null &&
        deptFilter !== "general" &&
        !meta.departmentIds.includes(deptFilter)
      ) {
        return badRequest("Unknown department");
      }
    }
  }

  // (Dec 8) One party's specific report is named after the party +
  // range, so the downloaded file identifies itself; every other
  // kind keeps the generic kind filename.
  let exportName: string = kind;
  // (Dec 12, 2026) The tenant name, for the premium PDF header
  // band — captured here so EVERY kind gets it, not only the arms
  // that call withShopName below.
  let shopName: string | null = null;
  const table: ExportTable | null = await withTenant(session.tenantId, async (client) => {
    if (ledgerRangeRaw !== null) {
      ledgerBounds = resolveLedgerBounds(
        ledgerRangeRaw, ledgerFrom, ledgerTo, await fetchShiftSettings(client),
      );
    }
    // (175, Candela C6) The formal A-suite files carry the shop
    // name in their header — same header as the screen.
    const businessName = await fetchTenantName(client, session.tenantId);
    shopName = businessName;
    const withShopName = (t: ExportTable): ExportTable =>
      businessName ? { ...t, shopName: businessName } : t;
    if (kind === "products") {
      // Category filter (owner Dec 8, 2026): the Products list
      // Export CSV carries the active category, so the file is the
      // filtered screen — same rule as the products API.
      const productValues: unknown[] = [];
      const productWhere: string[] = [];
      if (stockCategory !== null) {
        productValues.push(stockCategory.trim());
        productWhere.push(
          `COALESCE(NULLIF(TRIM(category), ''), '') = $${productValues.length}`,
        );
      }
      const products = await client.query(
        `SELECT id, sku, barcode, name, brand, category, base_unit,
                cost_paisa, retail_price_paisa, wholesale_price_paisa, is_active
           FROM products ${productWhere.length ? `WHERE ${productWhere.join(" AND ")}` : ""}
          ORDER BY name`,
        productValues,
      );
      const units = await client.query(
        `SELECT product_id, unit_name, factor_to_base, barcode,
                retail_price_paisa, wholesale_price_paisa
           FROM product_units ORDER BY factor_to_base`,
      );
      const unitText = new Map<string, string[]>();
      for (const u of units.rows) {
        const list = unitText.get(u.product_id as string) ?? [];
        list.push(`${u.unit_name} (x${num(u.factor_to_base)})`);
        unitText.set(u.product_id as string, list);
      }
      return productsExportTable(
        products.rows.map((p) => ({
          sku: p.sku as string,
          barcode: (p.barcode as string | null) ?? null,
          name: p.name as string,
          brand: (p.brand as string | null) ?? null,
          category: (p.category as string | null) ?? null,
          base_unit: p.base_unit as string,
          units: (unitText.get(p.id as string) ?? []).join("; "),
          cost_paisa: num(p.cost_paisa),
          retail_price_paisa: num(p.retail_price_paisa),
          wholesale_price_paisa: num(p.wholesale_price_paisa),
          is_active: Boolean(p.is_active),
        })),
      );
    }
    if (kind === "stock") {
      const mainRes = await client.query<{ id: string }>(
        "SELECT id FROM branches ORDER BY created_at, name LIMIT 1",
      );
      const mainBranchId = mainRes.rows[0]?.id ?? null;
      // Stock Nimbus filter (owner Dec 7, 2026): the file carries
      // only the products the filtered screen shows. The batch rows
      // are per-batch, so the screen filters are applied at product
      // level (fetchStock + the same status/text rules the screen
      // uses), then batch rows are restricted to those products.
      // Branch/department stay with filterExportRows below.
      const stockFilterActive =
        premiumProductId !== null ||
        stockSupplierId !== null ||
        stockStatus !== null ||
        stockQ !== null ||
        stockCategory !== null;
      let allowedProductIds: Set<string> | null = null;
      if (stockFilterActive) {
        const threshold = await fetchLowStockThreshold(client, session.tenantId);
        let stockRows = await fetchStock(client, undefined, threshold);
        if (premiumProductId !== null) {
          stockRows = stockRows.filter((r) => r.product_id === premiumProductId);
        }
        if (stockCategory !== null) {
          stockRows = stockRows.filter((r) => matchesCategory(r.category, stockCategory));
        }
        if (stockStatus !== null) {
          stockRows = filterStockRows(stockRows, stockStatus, threshold);
        }
        if (stockQ !== null) {
          const needle = stockQ.trim().toLowerCase();
          if (needle) {
            stockRows = stockRows.filter(
              (r) =>
                r.name.toLowerCase().includes(needle) ||
                r.sku.toLowerCase().includes(needle) ||
                (r.barcode ?? "").toLowerCase().includes(needle),
            );
          }
        }
        if (stockSupplierId !== null) {
          const ids = await fetchSupplierProductIds(client, stockSupplierId);
          stockRows = stockRows.filter((r) => ids.has(r.product_id));
        }
        allowedProductIds = new Set(stockRows.map((r) => r.product_id));
      }
      const res = await client.query(
        `SELECT p.id AS product_id, p.sku, p.name, p.department_id, b.batch_no, b.expiry_date::text AS expiry_date,
                b.qty_on_hand, b.cost_paisa, l.name AS location_name,
                COALESCE(l.branch_id, $1) AS branch_id, b.bin_code
           FROM stock_batches b
           JOIN products p ON p.id = b.product_id
           LEFT JOIN stock_locations l ON l.id = b.location_id
          ORDER BY p.name, b.expiry_date NULLS LAST, b.received_at`,
        [mainBranchId],
      );
      const rows: (ExportFilterRow & { row: Record<string, unknown>; product_id: string })[] =
        res.rows.map((r) => ({
          branch_id: (r.branch_id as string | null) ?? null,
          department_ids: [(r.department_id as string | null) ?? null],
          product_id: r.product_id as string,
          row: r,
        }));
      const inScope =
        allowedProductIds === null
          ? rows
          : rows.filter((r) => allowedProductIds.has(r.product_id));
      let kept = filterExportRows(inScope, {
        branchId: branchFilter,
        departmentId: deptFilter,
      });
      // Custom Report Builder (owner Dec 7, 2026): ?itemId=<SKU>
      // keeps only that product's batches (same substring rule as
      // the sales export); ?status=in|low|out keeps only products
      // in that stock state, from the batch totals.
      if (premiumItemId) {
        const needle = premiumItemId.trim().toLowerCase();
        kept = kept.filter(({ row: r }) =>
          String(r.sku).toLowerCase().includes(needle),
        );
      }
      if (premiumStatus && premiumStatus !== "all") {
        const totals = new Map<string, number>();
        for (const { row: r } of kept) {
          totals.set(
            r.sku as string,
            (totals.get(r.sku as string) ?? 0) + num(r.qty_on_hand),
          );
        }
        const thresholds = await client.query<{
          sku: string;
          low_stock_alert: number | null;
        }>(`SELECT sku, low_stock_alert FROM products`);
        const thresholdBySku = new Map(
          thresholds.rows.map((t) => [t.sku, t.low_stock_alert]),
        );
        const tenantThreshold = await fetchLowStockThreshold(
          client,
          session.tenantId,
        );
        kept = kept.filter(({ row: r }) => {
          const qty = totals.get(r.sku as string) ?? 0;
          const effective =
            thresholdBySku.get(r.sku as string) ?? tenantThreshold;
          const status =
            qty <= 0 ? "out" : qty <= effective ? "low" : "in";
          return status === premiumStatus;
        });
      }
      return stockExportTable(
        kept.map(({ row: r }) => ({
          sku: r.sku as string,
          name: r.name as string,
          batch_no: (r.batch_no as string | null) ?? null,
          expiry_date: (r.expiry_date as string | null) ?? null,
          qty_on_hand: num(r.qty_on_hand),
          cost_paisa: num(r.cost_paisa),
          location_name: (r.location_name as string | null) ?? null,
          bin_code: (r.bin_code as string | null) ?? null,
        })),
      );
    }
    // Custom Report Builder datasets (owner Dec 7, 2026) — the same
    // fetchers the builder screen uses, so file and screen agree.
    if (kind === "all-items") {
      const items = await fetchAllItemsReport(client, session.tenantId, {
        itemId: premiumProductId ?? null,
        supplierId: premiumSupplierId ?? null,
        departmentId: premiumDepartmentId,
        status: (premiumStatus as "all" | "in" | "low" | "out" | null) ?? null,
        branchId: branchFilter,
      });
      return withShopName(allItemsExportTable(
        items.map((r) => ({
          sku: r.sku,
          barcode: r.barcode,
          name: r.name,
          department_name: r.department_name,
          supplier_name: r.supplier_name,
          base_unit: r.base_unit,
          cost_paisa: r.cost_paisa,
          average_cost_paisa: r.average_cost_paisa,
          retail_price_paisa: r.retail_price_paisa,
          wholesale_price_paisa: r.wholesale_price_paisa,
          total_qty: r.total_qty,
          stock_value_paisa: r.stock_value_paisa,
          profit_loss_paisa: r.profit_loss_paisa,
          status:
            r.status === "in"
              ? "In stock"
              : r.status === "low"
                ? "Low stock"
                : "Out of stock",
        })),
      ));
    }
    if (kind === "customers" && isBuilderExport) {
      let customers = await fetchCreditCustomers(client, branchFilter);
      if (premiumCustomerId) {
        customers = customers.filter((c) => c.id === premiumCustomerId);
      }
      if (premiumBalance && premiumBalance !== "all") {
        customers = customers.filter((c) =>
          premiumBalance === "outstanding"
            ? c.outstanding_paisa > 0
            : c.outstanding_paisa <= 0,
        );
      }
      return withShopName(builderCustomersExportTable(
        customers.map((c) => ({
          name: c.name,
          phone: c.phone,
          customer_type: c.customer_type,
          salesman_name: c.salesman_name,
          credit_limit_paisa: c.credit_limit_paisa,
          outstanding_paisa: c.outstanding_paisa,
          last_purchase_at: c.last_purchase_at,
          last_payment_at: c.last_payment_at,
        })),
      ));
    }
    if (kind === "suppliers" && isBuilderExport) {
      let suppliers = (await fetchSupplierLedger(client, null, { branchId: branchFilter })).map((s) => ({
        id: s.id,
        name: s.name,
        phone: s.phone,
        contact_name: s.contact_name,
        purchased_paisa: s.summary.totalPaisa,
        paid_paisa: s.summary.manualPaidPaisa,
        payable_paisa: s.summary.remainingBalancePaisa,
      }));
      if (premiumSupplierId) {
        suppliers = suppliers.filter((s) => s.id === premiumSupplierId);
      }
      if (premiumBalance && premiumBalance !== "all") {
        suppliers = suppliers.filter((s) =>
          premiumBalance === "outstanding"
            ? s.payable_paisa > 0
            : s.payable_paisa <= 0,
        );
      }
      return withShopName(builderSuppliersExportTable(suppliers));
    }
    if (kind === "sales") {
      const values: unknown[] = [];
      const where: string[] = [];
      if (range?.from) { values.push(range.from); where.push(`${shiftDateSql("s.created_at")} >= $${values.length}::date`); }
      if (range?.to) { values.push(range.to); where.push(`${shiftDateSql("s.created_at")} <= $${values.length}::date`); }
      // Premium filters (owner Dec 7, 2026): ?itemId=<SKU> keeps only
      // bills containing that item — the same rule the Sales list
      // uses, so the file matches the filtered screen.
      if (premiumItemId) {
        values.push(premiumItemId.trim());
        where.push(
          `EXISTS (SELECT 1 FROM retail_sale_items i2
                      JOIN products p2 ON p2.id = i2.product_id
                     WHERE i2.sale_id = s.id
                       AND (POSITION(LOWER($${values.length}) IN LOWER(p2.sku)) > 0
                            OR POSITION(LOWER($${values.length}) IN LOWER(COALESCE(p2.barcode, ''))) > 0))`,
        );
      }
      const res = await client.query(
        `SELECT s.id, s.branch_id, s.created_at, s.counter_no, u.full_name AS cashier_name,
                c.name AS customer_name, s.status, s.payment_method, s.split_legs, s.rate_type,
                s.subtotal_paisa, s.discount_paisa, s.scheme_discount_paisa,
                s.loyalty_redeem_paisa, s.total_paisa,
                (SELECT count(*) FROM retail_sale_items i WHERE i.sale_id = s.id)::int AS item_count,
                (SELECT array_agg(DISTINCT i.department_id) FROM retail_sale_items i WHERE i.sale_id = s.id) AS department_ids
           FROM retail_sales s
           LEFT JOIN users u ON u.id = s.cashier_user_id
           LEFT JOIN customers c ON c.id = s.customer_id
          ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
          ORDER BY s.created_at`,
        values,
      );
      const rows: (ExportFilterRow & { row: Record<string, unknown> })[] =
        res.rows.map((r) => ({
          branch_id: (r.branch_id as string | null) ?? null,
          department_ids: Array.isArray(r.department_ids)
            ? (r.department_ids as (string | null)[])
            : [],
          row: r,
        }));
      const kept = filterExportRows(rows, {
        branchId: branchFilter,
        departmentId: deptFilter,
      });
      return salesExportTable(
        kept.map(({ row: r }) => ({
          id: r.id as string,
          created_at: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
          counter_no: num(r.counter_no),
          cashier_name: (r.cashier_name as string | null) ?? "",
          customer_name: (r.customer_name as string | null) ?? "",
          status: r.status as string,
          payment_method: r.payment_method as string,
          split_legs: splitLegsFromStored(r.split_legs),
          rate_type: r.rate_type as string,
          item_count: num(r.item_count),
          subtotal_paisa: num(r.subtotal_paisa),
          discount_paisa: num(r.discount_paisa),
          scheme_discount_paisa: num(r.scheme_discount_paisa ?? 0),
          loyalty_redeem_paisa: num(r.loyalty_redeem_paisa ?? 0),
          total_paisa: num(r.total_paisa),
        })),
      );
    }
    if (kind === "credit" || kind === "ledgers") {
      // Ledgers (Phase 4's hook, in practice): the credit-ledger
      // store is the ledger source — xona-p4-ledgers sits at the
      // same base commit, so no Phase 4 hook exists to wire; this
      // export reads the same fetchCreditCustomers the ledger
      // screen uses, so the download matches the screen.
      // (Phase B/D5) ?branch=<id> narrows to customers with a
      // credit sale at that branch — the only branch signal a
      // customer ledger carries (payments carry no branch).
      const customers = await fetchCreditCustomers(client, branchFilter);
      let kept = customers;
      if (branchFilter !== null) {
        const atBranch = await client.query<{ customer_id: string }>(
          `SELECT DISTINCT t.customer_id
             FROM credit_transactions t
             JOIN retail_sales s ON s.id = t.sale_id
            WHERE t.kind = 'credit_sale' AND s.branch_id = $1`,
          [branchFilter],
        );
        const ids = new Set(atBranch.rows.map((r) => r.customer_id));
        kept = customers.filter((c) => ids.has(c.id));
      }
      return creditExportTable(
        kept.map((c) => ({
          name: c.name,
          phone: c.phone,
          customer_type: c.customer_type,
          salesman_name: c.salesman_name,
          credit_limit_paisa: c.credit_limit_paisa,
          outstanding_paisa: c.outstanding_paisa,
          usage_percent: c.usage_percent,
          aging0to30: c.aging.days0to30,
          aging31to60: c.aging.days31to60,
          agingOver60: c.aging.over60,
          last_purchase_at: c.last_purchase_at,
          last_payment_at: c.last_payment_at,
        })),
      );
    }
    if (kind === "customer-ledger-list") {
      // (Dec 7, owner order) The Customer Ledger screen's own
      // table as a file — same rows the screen shows for the same
      // range, so the download can never disagree with it.
      const [customers, activity] = await Promise.all([
        fetchCreditCustomers(client, branchFilter),
        fetchCustomerLedgerActivity(client, ledgerBounds, branchFilter),
      ]);
      return withShopName(
        customerLedgerListExportTable(
          customers.map((c) => {
            const act = activity.get(c.id) ?? {
              salesPaisa: 0,
              manualPaisa: 0,
              paidPaisa: 0,
            };
            return {
              name: c.name,
              phone: c.phone,
              customer_type: c.customer_type,
              total_billed_paisa: act.salesPaisa + act.manualPaisa,
              sales_pending_paisa: act.salesPaisa,
              manual_pending_paisa: act.manualPaisa,
              manual_paid_paisa: act.paidPaisa,
              remaining_balance_paisa: c.outstanding_paisa,
              status: ledgerRowStatus(c.outstanding_paisa, c.credit_limit_paisa),
            };
          }),
          ledgerLabel,
        ),
      );
    }
    if (kind === "supplier-ledger-list") {
      // (Dec 7, owner order) The Supplier Ledger screen's own
      // table as a file — same rows the screen shows for the range.
      const rows = await fetchSupplierLedger(client, ledgerBounds, { branchId: branchFilter });
      return withShopName(
        supplierLedgerListExportTable(
          rows.map((r) => ({
            name: r.name,
            phone: r.phone,
            total_paisa: r.summary.totalPaisa,
            purchase_pending_paisa: r.summary.purchasePendingPaisa,
            manual_pending_paisa: r.summary.manualPendingPaisa,
            manual_paid_paisa: r.summary.manualPaidPaisa,
            remaining_balance_paisa: r.summary.remainingBalancePaisa,
            status: ledgerRowStatus(r.summary.remainingBalancePaisa),
          })),
          ledgerLabel,
        ),
      );
    }
    if (kind === "customer-ledger") {
      // (Dec 7, owner order) ONE customer's specific report: the
      // entries in the range with the running balance. The balance
      // is computed over every entry (all-time) before the range
      // filter, so it reconciles exactly with the Credit Ledger.
      const detail = await fetchCustomerLedger(client, ledgerPartyId as string, branchFilter);
      if (!detail) {
        ledgerPartyMissing = true;
        return null;
      }
      const summary = summarizeCustomerLedger(detail.entries, ledgerBounds);
      exportName = ledgerPartyFilename(
        "customer-ledger",
        detail.name,
        ledgerRangeRaw,
        ledgerFrom,
        ledgerTo,
      );
      return withShopName(
        customerLedgerExportTable(
          { name: detail.name, phone: detail.phone ?? "" },
          {
            totalBilledPaisa: summary.totalBilledPaisa,
            salesPendingPaisa: summary.salesPendingPaisa,
            manualPendingPaisa: summary.manualPendingPaisa,
            manualPaidPaisa: summary.manualPaidPaisa,
            remainingBalancePaisa: summary.remainingBalancePaisa,
          },
          detail.entries
            .filter((e) => inRangeBounds(e.created_at, ledgerBounds))
            .map((e) => ({
              created_at: e.created_at,
              kind: e.kind,
              label: CUSTOMER_LEDGER_KIND_LABELS[e.kind] ?? e.kind,
              pay_mode:
                e.kind === "payment"
                  ? `${saleMethodDisplayLabel(e.payment_method ?? "cash")}${e.bank_name ? ` · ${e.bank_name}` : ""}`
                  : e.kind === "credit_sale"
                    ? "Credit"
                    : "—",
              ref: e.sale_id ? billRefForSale(e.sale_id) : "",
              description: e.note ?? "",
              amount_paisa: e.amount_paisa,
              balance_after_paisa: e.balance_after_paisa,
            })),
          ledgerLabel,
        ),
      );
    }
    if (kind === "supplier-ledger") {
      // (Dec 7, owner order) ONE supplier's specific report: the
      // entries in the range with the running balance (all-time
      // computation, range filter only for display — same rule as
      // the customer side).
      const detail = await fetchSupplierDetail(
        client,
        ledgerPartyId as string,
        ledgerBounds,
        { branchId: branchFilter },
      );
      if (!detail) {
        ledgerPartyMissing = true;
        return null;
      }
      exportName = ledgerPartyFilename(
        "supplier-ledger",
        detail.name,
        ledgerRangeRaw,
        ledgerFrom,
        ledgerTo,
      );
      return withShopName(
        supplierLedgerExportTable(
          { name: detail.name, phone: detail.phone ?? "" },
          {
            totalBilledPaisa: detail.summary.totalPaisa,
            salesPendingPaisa: detail.summary.purchasePendingPaisa,
            manualPendingPaisa: detail.summary.manualPendingPaisa,
            manualPaidPaisa: detail.summary.manualPaidPaisa,
            remainingBalancePaisa: detail.summary.remainingBalancePaisa,
          },
          detail.entries
            .filter((e) => inRangeBounds(e.created_at, ledgerBounds))
            .map((e) => ({
              created_at: e.created_at,
              kind: e.kind,
              label: e.label,
              pay_mode:
                e.kind === "payment"
                  ? `${saleMethodDisplayLabel(e.payment_method ?? "cash")}${e.bank_name ? ` · ${e.bank_name}` : ""}`
                  : e.kind === "purchase"
                    ? "Credit"
                    : "—",
              ref: e.ref ?? "",
              description: e.note ?? "",
              amount_paisa: e.amount_paisa,
              balance_after_paisa: e.balance_after_paisa,
            })),
          ledgerLabel,
        ),
      );
    }
    if (kind === "tax") {
      // Sales-tax export (Wave 3 i3): one row per completed sale in
      // the month (?month=YYYY-MM, default current) that carries
      // stored tax — the same stored figures the tax report totals.
      const res = await client.query(
        `SELECT s.id, s.created_at, s.tax_authority, s.tax_rate_percent,
                s.tax_inclusive,
                CASE WHEN s.tax_inclusive THEN s.total_paisa
                     ELSE s.total_paisa - s.tax_paisa END AS taxable_paisa,
                s.tax_paisa, s.total_paisa
           FROM retail_sales s
          WHERE s.status = 'completed' AND s.tax_paisa > 0
            AND to_char(s.created_at AT TIME ZONE 'Asia/Karachi', 'YYYY-MM') = $1
            AND ($2::uuid IS NULL OR s.branch_id = $2)
          ORDER BY s.created_at`,
        [month, branchFilter],
      );
      return taxExportTable(
        res.rows.map((r) => ({
          id: r.id as string,
          created_at: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
          tax_authority: r.tax_authority as string,
          tax_rate_percent: num(r.tax_rate_percent),
          tax_inclusive: Boolean(r.tax_inclusive),
          taxable_paisa: num(r.taxable_paisa),
          tax_paisa: num(r.tax_paisa),
          total_paisa: num(r.total_paisa),
        })),
      );
    }
    if (kind === "monthly") {
      const months = await fetchMonthlySalesProfit(client, year, branchFilter);
      return monthlyExportTable(
        canSeeProfit ? months : months.map((m) => ({ ...m, cost_paisa: null, profit_paisa: null })),
        year,
      );
    }
    if (kind === "top-selling") {
      const report = await fetchTopSelling(client, {
        tenantId: session.tenantId,
        days,
        limit,
        departmentId: premiumDepartmentId,
        category: premiumCategory,
        branchId: branchFilter,
        from: topSellingRange?.from ?? null,
        to: topSellingRange?.to ?? null,
      });
      // Search / picked item (Dec 17, 2026): the screen narrows
      // the ranking by product name — the file shows the same rows.
      const qFilter = (url.searchParams.get("q") ?? "").slice(0, 120);
      return topSellingExportTable(
        filterTopSelling(report.rows, qFilter).map((r) =>
          canSeeProfit ? r : { ...r, profit_paisa: null },
        ),
        report.days,
        topSellingRange
          ? topSellingRange.from === topSellingRange.to
            ? topSellingRange.from
            : `${topSellingRange.from} to ${topSellingRange.to}`
          : undefined,
      );
    }
    if (kind === "purchases") {
      const { grns, purchase_returns } = await fetchPurchases(client, {
        ...(range as { from: string; to: string }),
        supplierId: premiumSupplierId ?? null,
        // Branch (Dec 17, 2026): the Purchases screen list + cards
        // follow the header branch switcher; the download must too.
        branchId: branchFilter,
        mainBranchId,
      });
      const statusFilter = url.searchParams.get("status") ?? "all";
      // Search text (Dec 17, 2026): the screen narrows the list by
      // GRN no / supplier / status — the file must show the same
      // rows, never the unsearched range.
      const qFilter = (url.searchParams.get("q") ?? "").slice(0, 120);
      const searchedGrns = filterPurchaseGrns(grns, qFilter);
      const visibleGrns = statusFilter === "all" ? searchedGrns : searchedGrns.filter((g) => g.status === statusFilter);
      return purchasesExportTable(visibleGrns, (range as { from: string; to: string }).from, (range as { from: string; to: string }).to, statusFilter === "all" && qFilter.trim() === "" ? purchase_returns : []);
    }
    if (kind === "expenses") {
      // manual=1 (the Expenses page footer): AUTO categories are
      // excluded, so the file's total matches the page's footer
      // total for the same range. Without it the export keeps the
      // Reports view (every category), unchanged.
      const manualOnly = url.searchParams.get("manual") === "1";
      const { expenses: allExpenses } = await fetchRetailExpenses(client, {
        ...(range as { from: string; to: string }),
        manualOnly,
        branchId: branchFilter,
      });
      // Builder category filter (owner Dec 14, 2026): one expense
      // category only, exact name — the preview filters the same.
      const expenseCategory = url.searchParams.get("category");
      const expenses = (expenseCategory
        ? allExpenses.filter((e) => e.category_name === expenseCategory)
        : allExpenses
      ).filter((e) => !isBuilderExport || e.status !== "voided");
      return expensesExportTable(expenses, (range as { from: string; to: string }).from, (range as { from: string; to: string }).to);
    }
    if (kind === "manual-profits") {
      const records = await fetchManualProfits(client, range as { from: string; to: string }, branchFilter);
      return manualProfitsExportTable(records, (range as { from: string; to: string }).from, (range as { from: string; to: string }).to);
    }
    if (kind === "sales-report") {
      // The grouped day report (GET /api/retail/reports/sales,
      // groupBy=day): the same summarizeRetailSales aggregation the
      // screen uses, so the file matches the screen row for row.
      // (Phase B/D5) ?branch / ?department narrow the rows first,
      // with the same "a sale counts when any line carries the
      // department" rule as the sales report route.
      // (Premium filters, Dec 7, 2026) ?groupBy=branch|counter
      // groups the same rows by store or counter instead — the
      // Store Wise Sale Summary download. Branch keys are printed
      // as branch NAMES, not ids. Validated above (groupByRaw).
      const { from, to } = range as { from: string; to: string };
      // Nimbus Report Type "Items" (owner Dec 7, 2026): group the
      // range by product, straight from the sale lines — the same
      // aggregation as the report route, so file and screen agree.
      if (groupByRaw === "item") {
        const itemValues: unknown[] = [from, to];
        let itemWhere = "";
        if (branchFilter !== null) {
          itemValues.push(branchFilter);
          itemWhere += ` AND s.branch_id = $${itemValues.length}`;
        }
        if (deptFilter !== null) {
          if (deptFilter === "general") {
            itemWhere += ` AND i.department_id IS NULL`;
          } else {
            itemValues.push(deptFilter);
            itemWhere += ` AND i.department_id = $${itemValues.length}`;
          }
        }
        if (premiumCustomerId !== null) {
          itemValues.push(premiumCustomerId);
          itemWhere += ` AND s.customer_id = $${itemValues.length}`;
        }
        if (premiumProductId !== null) {
          itemValues.push(premiumProductId);
          itemWhere += ` AND i.product_id = $${itemValues.length}`;
        }
        if (premiumSupplierId !== null) {
          itemValues.push(premiumSupplierId);
          itemWhere += ` AND p.supplier_id = $${itemValues.length}`;
        }
        const itemRes = await client.query(
          `SELECT i.product_id, p.name AS product_name, p.sku,
                  COUNT(DISTINCT s.id) AS bills,
                  COALESCE(SUM(i.base_qty), 0) AS qty,
                  COALESCE(SUM(i.line_total_paisa + i.discount_paisa), 0) AS gross_paisa,
                  COALESCE(SUM(i.discount_paisa + i.scheme_discount_paisa), 0) AS discount_paisa,
                  COALESCE(SUM(i.line_total_paisa - i.scheme_discount_paisa), 0) AS total_paisa
             FROM retail_sale_items i
             JOIN retail_sales s ON s.id = i.sale_id
             JOIN products p ON p.id = i.product_id
            WHERE s.status = 'completed'
              AND ${shiftDateSql("s.created_at")} >= $1::date
              AND ${shiftDateSql("s.created_at")} <= $2::date${itemWhere}
            GROUP BY i.product_id, p.name, p.sku
            ORDER BY total_paisa DESC, p.name ASC`,
          itemValues,
        );
        const itemRows = itemRes.rows.map((r) => ({
          product_id: r.product_id as string,
          product_name: r.product_name as string,
          sku: r.sku as string,
          bills: num(r.bills),
          qty: Number(r.qty),
          gross_paisa: num(r.gross_paisa),
          discount_paisa: num(r.discount_paisa),
          total_paisa: num(r.total_paisa),
        }));
        const itemTotals = {
          bills: itemRows.reduce((s, r) => s + r.bills, 0),
          qty: itemRows.reduce((s, r) => s + r.qty, 0),
          gross_paisa: itemRows.reduce((s, r) => s + r.gross_paisa, 0),
          discount_paisa: itemRows.reduce((s, r) => s + r.discount_paisa, 0),
          total_paisa: itemRows.reduce((s, r) => s + r.total_paisa, 0),
        };
        return itemSalesReportExportTable(itemRows, itemTotals);
      }
      // Nimbus filters (owner Dec 7, 2026): one customer, one item,
      // one supplier — the same rules as the sales report route.
      const saleValues: unknown[] = [from, to];
      let saleWhere = "";
      if (premiumCustomerId !== null) {
        saleValues.push(premiumCustomerId);
        saleWhere += ` AND s.customer_id = $${saleValues.length}`;
      }
      if (premiumProductId !== null) {
        saleValues.push(premiumProductId);
        saleWhere += ` AND EXISTS (SELECT 1 FROM retail_sale_items i WHERE i.sale_id = s.id AND i.product_id = $${saleValues.length})`;
      }
      if (premiumSupplierId !== null) {
        saleValues.push(premiumSupplierId);
        saleWhere += ` AND EXISTS (SELECT 1 FROM retail_sale_items i JOIN products p ON p.id = i.product_id WHERE i.sale_id = s.id AND p.supplier_id = $${saleValues.length})`;
      }
      const res = await client.query(
        `SELECT s.branch_id, b.name AS branch_name,
                s.counter_no, s.cashier_user_id,
                u.full_name AS cashier_name,
                s.status, s.payment_method, s.split_legs,
                s.subtotal_paisa, s.discount_paisa, s.total_paisa,
                s.amount_received_paisa,
                s.returned_paisa, s.returned_refund_paisa,
                s.returned_credit_paisa, s.returned_gross_paisa,
                s.returned_discount_paisa, s.return_offset_paisa,
                ${returnedRefundElsewhereExprSql(await fetchShiftSettings(client))} AS returned_refund_elsewhere_paisa,
                ${voidRefundElsewhereSql(await fetchShiftSettings(client))},
                ${shiftDateSql("s.created_at")}::text AS sale_date,
                (SELECT array_agg(DISTINCT i.department_id) FROM retail_sale_items i WHERE i.sale_id = s.id) AS department_ids
           FROM retail_sales s
           LEFT JOIN branches b ON b.id = s.branch_id
           LEFT JOIN users u ON u.id = s.cashier_user_id
          WHERE ${shiftDateSql("s.created_at")} >= $1::date
            AND ${shiftDateSql("s.created_at")} <= $2::date${saleWhere}
          ORDER BY s.created_at ASC, s.id ASC`,
        saleValues,
      );
      const filterRows: ExportFilterRow[] = res.rows.map((r) => ({
        branch_id: (r.branch_id as string | null) ?? null,
        department_ids: Array.isArray(r.department_ids)
          ? (r.department_ids as (string | null)[])
          : [],
      }));
      const keptIdx = new Set(
        filterExportRows(
          filterRows.map((f, idx) => ({ ...f, idx })),
          { branchId: branchFilter, departmentId: deptFilter },
        ).map((f) => (f as ExportFilterRow & { idx: number }).idx),
      );
      const rows: RetailReportSaleRow[] = res.rows
        .filter((_r, idx) => keptIdx.has(idx))
        .map((r) => ({
        counter_no: num(r.counter_no),
        cashier_user_id: r.cashier_user_id as string,
        cashier_name: (r.cashier_name as string | null) ?? null,
        status: r.status as string,
        payment_method: r.payment_method as string,
        split_legs: splitLegsFromStored(r.split_legs),
        subtotal_paisa: num(r.subtotal_paisa),
        discount_paisa: num(r.discount_paisa),
        total_paisa: num(r.total_paisa),
        amount_received_paisa: num(r.amount_received_paisa),
        returned_paisa: num(r.returned_paisa),
        returned_refund_paisa: num(r.returned_refund_paisa),
        returned_refund_elsewhere_paisa: num(r.returned_refund_elsewhere_paisa ?? 0),
        void_refund_elsewhere_paisa: num(r.void_refund_elsewhere_paisa ?? 0),
        returned_credit_paisa: num(r.returned_credit_paisa),
        returned_gross_paisa: num(r.returned_gross_paisa),
        returned_discount_paisa: num(r.returned_discount_paisa),
        return_offset_paisa: num(r.return_offset_paisa),
        branch_id: r.branch_id as string,
        branch_name: (r.branch_name as string | null) ?? null,
        sale_date: r.sale_date as string,
      }));
      const split_breakdown = summarizeSplitLegs(
        res.rows
          .filter((_r, idx) => keptIdx.has(idx))
          .filter((r) => r.status === "completed" && r.payment_method === "split")
          .map((r) => parseStoredSplitLegs(r.split_legs)),
      );
      const keyLabels: Record<string, string> = {};
      if (groupByRaw === "branch") {
        for (const r of rows) keyLabels[r.branch_id] = r.branch_name ?? "No branch";
      }
      // Validated above, so the guard only narrows the type here.
      const groupBy = isRetailSalesGroupBy(groupByRaw) ? groupByRaw : "day";
      const unfiltered =
        deptFilter === null && premiumCustomerId === null &&
        premiumProductId === null && premiumSupplierId === null;
      const manual = unfiltered
        ? manualReturnRows(
            await fetchDrawerAttribution(client, from, to, branchFilter),
          )
        : [];
      const grouped = summarizeRetailSales(rows, groupBy, manual);
      const totalsLabel = groupBy === "branch" ? "Store" : groupBy === "counter" ? "Counter" : "Day";
      // (Owner Dec 30, 2026) The screen's optional Profit /
      // Margin / Loss columns (by-day view only) ride the
      // download through ?profit_cols=profit,margin,loss — only
      // the ticked ones, only for a user who may see profit, so
      // the file matches the screen exactly.
      const profitColsRaw = (url.searchParams.get("profit_cols") ?? "")
        .split(",")
        .map((c) => c.trim());
      const profitOpts =
        groupBy === "day" && canSeeProfit && profitColsRaw.some((c) => c === "profit" || c === "margin" || c === "loss")
          ? await (async () => {
              const daily = await fetchDailyProductProfit(client, from, to, {
                productId: premiumProductId,
                departmentId: deptFilter,
                customerId: premiumCustomerId,
                supplierId: premiumSupplierId,
                branchId: branchFilter,
                shift: await fetchShiftSettings(client),
              });
              return {
                cols: {
                  profit: profitColsRaw.includes("profit"),
                  margin: profitColsRaw.includes("margin"),
                  loss: profitColsRaw.includes("loss"),
                },
                byDay: new Map(daily.days.map((d) => [d.date, d])),
                totals: daily.totals,
              };
            })()
          : undefined;
      return salesReportExportTable(
        { ...grouped, split_breakdown },
        {
          keyLabels: groupBy === "branch" ? keyLabels : undefined,
          keyHeader: totalsLabel,
          title:
            groupBy === "branch"
              ? "Store Wise Sale Summary"
              : groupBy === "counter"
                ? "Sales Report by Counter"
                : undefined,
          profit: profitOpts,
        },
      );
    }
    // Candela C6 (175) — the formal A-suite exports: the same
    // store functions the report routes use, so the file can never
    // disagree with the Reports screen.
    if (kind === "customer-ageing") {
      const ageing = await fetchCustomerAgeing(client, new Date(`${asOf}T00:00:00Z`), branchFilter);
      const bucket = (row: (typeof ageing.rows)[number], key: string) =>
        row.buckets.find((b) => b.key === key)?.amountPaisa ?? 0;
      return withShopName(customerAgeingExportTable(
        ageing.rows.map((r) => ({
          name: r.name,
          phone: r.phone,
          credit_limit_paisa: r.credit_limit_paisa,
          outstanding_paisa: r.outstanding_paisa,
          current_paisa: bucket(r, "current"),
          days31to60_paisa: bucket(r, "31_60"),
          days61to90_paisa: bucket(r, "61_90"),
          over90_paisa: bucket(r, "over_90"),
          last_payment_at: r.last_payment_at,
        })),
        asOf,
      ));
    }
    if (kind === "card-banks") {
      const { from, to } = range as { from: string; to: string };
      const grouped = await fetchCardBankLegs(client, from, to, branchFilter);
      return withShopName(cardBanksExportTable(
        grouped.by_day.map((d) => ({
          date: d.date,
          banks: d.banks.map((b) => ({ date: d.date, bank_name: b.bank_name, method: b.method === "card" ? "Card" : "Bank Transfer", amount_paisa: b.amount_paisa, bills: b.bills })),
        })),
        grouped.by_bank.map((b) => ({ date: "", bank_name: b.bank_name, method: b.method === "card" ? "Card" : "Bank Transfer", amount_paisa: b.amount_paisa, bills: b.bills })),
        from,
        to,
      ));
    }
    if (kind === "bank-summary") {
      const { from, to } = range as { from: string; to: string };
      const summary = await fetchBankSummary(client, from, to, branchFilter);
      const rows = summary.by_day.flatMap((d) =>
        d.banks.map((b) => ({
          date: d.date,
          bank_name: b.bank_name,
          card_paisa: b.card_paisa,
          bank_transfer_paisa: b.bank_transfer_paisa,
          deposit_paisa: b.deposit_paisa,
          customer_receipt_paisa: b.customer_receipt_paisa,
          supplier_payment_paisa: b.supplier_payment_paisa,
          card_customer_receipt_paisa: b.card_customer_receipt_paisa,
          card_supplier_payment_paisa: b.card_supplier_payment_paisa,
          expense_payment_paisa: b.expense_payment_paisa,
          card_expense_payment_paisa: b.card_expense_payment_paisa,
          receiving_bank_transfer_paisa: b.receiving_bank_transfer_paisa,
          receiving_card_paisa: b.receiving_card_paisa,
          head_office_payment_paisa: b.head_office_payment_paisa,
          card_head_office_payment_paisa: b.card_head_office_payment_paisa,
          card_total_paisa: b.card_total_paisa,
          bank_total_paisa: b.bank_total_paisa,
          total_paisa: b.total_paisa,
        })),
      );
      return withShopName(bankSummaryExportTable(rows, from, to));
    }
    if (kind === "income-statement") {
      const { from, to } = range as { from: string; to: string };
      const { statement } = await fetchIncomeStatement(client, from, to, branchFilter);
      return withShopName(incomeStatementExportTable(statement.lines, from, to));
    }
    if (kind === "inventory-worth") {
      // Category/search follow the A-02 screen (owner Dec 13, 2026);
      // no filter = the full report as before.
      const category = (url.searchParams.get("category") ?? "").trim();
      const q = (url.searchParams.get("q") ?? "").trim();
      const worth = await fetchInventoryWorth(client, { q, category, branchId: branchFilter });
      const notes = [
        category !== "" ? `Category: ${category}.` : "",
        q !== "" ? `Search: ${q}.` : "",
      ].filter(Boolean).join(" ");
      return withShopName(inventoryWorthExportTable(worth.lines, notes || undefined));
    }
    if (kind === "receivable-payable") {
      const { from, to } = range as { from: string; to: string };
      const report = await fetchReceivablePayable(client, from, to, branchFilter);
      return withShopName(receivablePayableExportTable(report.customers, report.suppliers, from, to));
    }
    if (kind === "bank-deposits") {
      const { from, to } = range as { from: string; to: string };
      const { entries } = await fetchBankDeposits(client, from, to, branchFilter);
      return withShopName(bankDepositsExportTable(
        entries.map((e) => ({
          date: e.date,
          bank_name: e.bank_name ?? "Unassigned (no bank recorded)",
          amount_paisa: e.amount_paisa,
          source_label:
            e.source === "card_bill"
              ? "Card bill"
              : e.source === "split_card"
                ? "Card — split bill (card part)"
                : e.source === "supplier_card_payment"
                  ? "Card — supplier payment (out)"
                  : e.source === "customer_card_receipt"
                    ? "Card — customer receipt (in)"
                    : e.source === "bank_bill"
                      ? "Bank bill"
                      : e.source === "split_bank"
                        ? "Split bill (bank part)"
                        : e.source === "supplier_bank_payment"
                          ? "Supplier payment (out)"
                          : e.source === "customer_bank_receipt"
                            ? "Customer receipt (in)"
                            : e.source === "expense_bank_payment"
                              ? "Expense (out)"
                              : e.source === "expense_card_payment"
                                ? "Card — expense (out)"
                                : e.source === "receiving_bank"
                                  ? "Receiving (in)"
                                  : e.source === "receiving_card"
                                    ? "Card — receiving (in)"
                                    : e.source === "head_office_bank_payment"
                                      ? "Head Office (out)"
                                      : e.source === "head_office_card_payment"
                                        ? "Card — Head Office (out)"
                                        : "Drawer deposit",
          customer_name: e.customer_name,
          branch_name: e.branch_name,
          note: e.note,
          counter_no: e.counter_no,
          created_by_name: e.created_by_name,
        })),
        from,
        to,
      ));
    }
    if (kind === "customer-receipts") {
      const { from, to } = range as { from: string; to: string };
      const report = await fetchCustomerReceipts(client, from, to, premiumCustomerId ?? null, branchFilter);
      // Custom Report Builder "Receipts" (owner Dec 7, 2026): one
      // customer and/or one entry kind — the rows are filtered the
      // same way the builder screen filters them. A customer filter
      // also recomputes the opening balance for THAT customer, and
      // the running balance is rebuilt from the filtered rows, so
      // the file's balances stay true (the unfiltered values are
      // shop-wide and would be wrong for one customer).
      let opening = report.totals.opening_balance_paisa;
      let rows = report.rows;
      if (premiumCustomerId) {
        rows = rows.filter((r) => r.customer_id === premiumCustomerId);
        const openingRes = await client.query(
          `SELECT COALESCE(SUM(t.amount_paisa), 0) AS balance_paisa
             FROM credit_transactions t
             LEFT JOIN retail_sales s ON s.id = t.sale_id
            WHERE t.customer_id = $1
              AND ${shiftDateSql("t.created_at")} < $2::date
              AND ($3::uuid IS NULL OR COALESCE(s.branch_id, t.branch_id) = $3)`,
          [premiumCustomerId, from, branchFilter],
        );
        opening = num(openingRes.rows[0]?.balance_paisa ?? 0);
      }
      let running = opening;
      const withBalance = rows.map((r) => {
        running += r.amount_paisa;
        return { ...r, balance_paisa: running };
      });
      const shown =
        premiumReceiptKind && premiumReceiptKind !== "all"
          ? withBalance.filter((r) => r.kind === premiumReceiptKind)
          : withBalance;
      return withShopName(customerReceiptsExportTable(
        shown.map((r) => ({
          date: r.date,
          customer_name: r.customer_name,
          kind: r.kind,
          amount_paisa: r.amount_paisa,
          balance_paisa: r.balance_paisa,
          note: r.note,
        })),
        from,
        to,
        opening,
      ));
    }
    if (kind === "supplier-payments") {
      const { from, to } = range as { from: string; to: string };
      const report = await fetchSupplierPayments(
        client,
        from,
        to,
        premiumSupplierId ?? null,
        branchFilter,
      );
      return withShopName(supplierPaymentsExportTable(
        report.rows.map((r) => ({
          date: r.date,
          supplier_name: r.supplier_name,
          amount_paisa: r.amount_paisa,
          note: r.note,
          created_by_name: r.created_by_name,
        })),
        from,
        to,
      ));
    }
    if (kind === "cash-position") {
      const { from, to } = range as { from: string; to: string };
      const report = await fetchCashPosition(client, from, to, branchFilter);
      return withShopName(cashPositionExportTable(report.days, from, to));
    }
    if (kind === "bill-profit") {
      const { from, to } = range as { from: string; to: string };
      const customerId = url.searchParams.get("customer_id");
      const cashierId = url.searchParams.get("cashier_id");
      const payment = url.searchParams.get("payment");
      const status = url.searchParams.get("status") ?? "completed";
      const sortRaw = url.searchParams.get("sort") ?? "date_desc";
      const bound = (name: string) => {
        const raw = url.searchParams.get(name);
        if (raw === null || raw === "") return null;
        const rupees = Number(raw);
        return Number.isFinite(rupees) ? Math.round(rupees * 100) : null;
      };
      const report = await fetchBillProfitExportRows(client, {
        from,
        to,
        branchId: branchFilter,
        customerId: customerId && isUuid(customerId) ? customerId : null,
        cashierId: cashierId && isUuid(cashierId) ? cashierId : null,
        paymentMethod:
          payment &&
          (BILL_PROFIT_PAYMENT_FILTERS as readonly string[]).includes(payment)
            ? payment
            : null,
        status: ["completed", "void", "all"].includes(status) ? status : "completed",
        q: url.searchParams.get("q"),
        profitMinPaisa: bound("profit_min"),
        profitMaxPaisa: bound("profit_max"),
        sort: isBillProfitSort(sortRaw) ? sortRaw : "date_desc",
      });
      return withShopName(billProfitExportTable(report.rows, report.totals, from, to));
    }
    // (Deleted/Edited Bill Audit, owner Dec 9, 2026) Same rows +
    // filters as the report screen, branch lock included.
    if (kind === "bill-audit") {
      const { from, to } = range as { from: string; to: string };
      const cashierId = url.searchParams.get("cashier_id");
      const actorId = url.searchParams.get("actor_id");
      const typeRaw = url.searchParams.get("type");
      const report = await fetchBillAuditExportRows(client, {
        tenantId: session.tenantId,
        from,
        to,
        branchId: branchFilter,
        cashierId: cashierId && isUuid(cashierId) ? cashierId : null,
        actorId: actorId && isUuid(actorId) ? actorId : null,
        type: typeRaw && isBillAuditType(typeRaw) ? typeRaw : null,
        q: url.searchParams.get("q"),
      });
      return withShopName(billAuditExportTable(report.rows, report.totals, from, to));
    }
    // (FBR/PRA tax reports, owner Dec 9, 2026) Same rows + filters
    // as the report screen, branch lock included. Structure only —
    // nothing is submitted to FBR or PRA.
    if (kind === "fbr-tax" || kind === "pra-tax") {
      const { from, to } = range as { from: string; to: string };
      const billsRaw = url.searchParams.get("bills") ?? "all";
      const payment = url.searchParams.get("payment");
      const report = await fetchTaxReportExportRows(client, {
        authority: kind === "fbr-tax" ? "FBR" : "PRA",
        from,
        to,
        branchId: branchFilter,
        billFilter: isTaxBillFilter(billsRaw) ? billsRaw : "all",
        paymentMethod:
          payment && ["cash", "card", "credit", "split", "bank", "wallet"].includes(payment)
            ? payment
            : null,
        q: url.searchParams.get("q"),
      });
      return withShopName(
        taxReportExportTable(
          kind === "fbr-tax" ? "FBR" : "PRA",
          report.rows,
          report.totals,
          from,
          to,
        ),
      );
    }
    if (kind === "product-profit") {
      const { from, to } = range as { from: string; to: string };
      const report = await fetchProductProfit(client, from, to, {
        productId: premiumProductId ?? null,
        departmentId: premiumDepartmentId,
        customerId: premiumCustomerId ?? null,
        supplierId: premiumSupplierId ?? null,
        branchId: branchFilter,
      });
      return withShopName(productProfitExportTable(report.lines, from, to));
    }
    if (kind === "customer-sales") {
      const { from, to } = range as { from: string; to: string };
      const report = await fetchCustomerSales(client, from, to, premiumCustomerId ?? null, premiumDepartmentId, branchFilter);
      return withShopName(customerSalesExportTable(report.customers, from, to));
    }
    if (kind === "salesperson-sales") {
      const { from, to } = range as { from: string; to: string };
      const report = await fetchSalespersonSales(client, from, to, {
        departmentId: premiumDepartmentId,
        branchId: branchFilter,
      });
      return withShopName(salespersonSalesExportTable(report.salespersons, from, to));
    }
    if (kind === "discounted-items") {
      const { from, to } = range as { from: string; to: string };
      const report = await fetchDiscountedItems(client, from, to, premiumDepartmentId, premiumProductId ?? null, branchFilter);
      return withShopName(discountedItemsExportTable(report.rows, from, to));
    }
    if (kind === "return-items") {
      const { from, to } = range as { from: string; to: string };
      const report = await fetchReturnItems(
        client,
        from,
        to,
        url.searchParams.get("q"),
        premiumDepartmentId,
        branchFilter,
      );
      return withShopName(returnItemsExportTable(report.rows, from, to));
    }
    if (kind === "audit") {
      const { from, to } = range as { from: string; to: string };
      const report = await fetchAuditReport(client, {
        from,
        to,
        branchId: branchFilter,
        q: url.searchParams.get("q"),
      });
      return withShopName(auditExportTable(
        report.rows.map((r) => ({
          audit_date: r.audit_date ?? "",
          counted_by: r.counted_by ?? "",
          branch_name: r.branch_name ?? "",
          sku: r.sku,
          product_name: r.name,
          expected_qty: r.expected_qty,
          counted_qty: r.counted_qty,
          variance_qty: r.variance_qty,
          value_paisa: r.value_paisa,
          count_type: r.count_type,
          applied: r.applied,
        })),
        from,
        to,
      ));
    }
    if (kind === "account-ledger") {
      const { from, to } = range as { from: string; to: string };
      const report = await fetchAccountLedger(client, from, to, premiumAccountId ?? null, branchFilter);
      return withShopName(
        accountLedgerExportTable(report.accounts, report.lines, from, to),
      );
    }
    if (kind === "audit-trail") {
      const { from, to } = range as { from: string; to: string };
      const action = url.searchParams.get("action");
      const actor = url.searchParams.get("actor");
      const report = await fetchAuditTrail(client, session.tenantId, from, to, {
        action: action ?? null,
        actorId: actor ?? null,
        branchId: branchFilter,
      });
      return withShopName(auditTrailExportTable(
        report.rows.map((r) => ({
          created_at: r.created_at,
          actor_name: r.actor_name,
          action: r.action,
          entity_type: r.entity_type,
          entity_id: r.entity_id,
          details: formatAuditDetails(r.details),
        })),
        from,
        to,
        report.total,
      ));
    }
    // (Price change history, owner Dec 8, 2026) Same rows as the
    // report screen — old vs new side by side — so the file can
    // never disagree with it.
    if (kind === "price-change-history") {
      const { from, to } = range as { from: string; to: string };
      const productId = url.searchParams.get("product_id");
      const actor = url.searchParams.get("actor");
      const source = url.searchParams.get("source");
      const report = await fetchPriceChangeHistory(client, session.tenantId, from, to, {
        productId: productId ?? null,
        actorId: actor ?? null,
        source:
          source === "product-form" || source === "bulk" || source === "batch-cost" || source === "markdown"
            ? source
            : null,
        branchId: branchFilter,
      });
      const money = (paisa: number | null): string =>
        paisa === null ? "—" : `Rs ${paisaToRupeesText(paisa)}`;
      return withShopName(priceChangeHistoryExportTable(
        report.rows.map((r) => ({
          created_at: r.at,
          sku: r.sku,
          name: r.name,
          change:
            r.field === "markdown" && r.old_percent !== null && r.new_percent !== null
              ? `Markdown ${r.old_percent}% → ${r.new_percent}%`
              : PRICE_HISTORY_FIELD_LABELS[r.field],
          old_price: money(r.old_paisa),
          new_price: money(r.new_paisa),
          change_amount:
            r.old_paisa === null || r.new_paisa === null
              ? "—"
              : r.new_paisa === r.old_paisa
                ? "Rs 0.00"
                : `${r.new_paisa > r.old_paisa ? "+" : "−"}Rs ${paisaToRupeesText(Math.abs(r.new_paisa - r.old_paisa))}`,
          actor_name: r.actor_name,
          source: r.source,
        })),
        from,
        to,
        report.total,
      ));
    }
    // (DoE Train B) The dashboard export: the same figures as the
    // Retail Dashboard screen for the same day and branch — today's
    // sales rows (the dashboard route's own SELECT), the branch
    // summary, the gross-profit estimate, stock value, credit
    // outstanding, suppliers to give and this month's Xona figures.
    // A ?branch=<id> narrows the sales figures to that branch, as
    // on the screen; the month expense stays chain-wide (expenses
    // carry no branch), as on the screen.
    if (kind === "dashboard") {
      const date = currentShiftDate();
      const monthStart = `${date.slice(0, 8)}01`;
      const branchesRes = await client.query<{ id: string; name: string }>(
        "SELECT id, name FROM branches WHERE is_active = true ORDER BY name",
      );
      const branches = branchesRes.rows;
      const branchLabel = branchFilter
        ? (branches.find((b) => b.id === branchFilter)?.name ?? "Unknown branch")
        : "All branches";
      const branchSql = (values: unknown[], alias = "s"): string => {
        if (!branchFilter) return "";
        values.push(branchFilter);
        return ` AND ${alias}.branch_id = $${values.length}`;
      };
      const todayParams: unknown[] = [date];
      const todayBranchSql = branchSql(todayParams);
      const salesRes = await client.query(
        `SELECT s.id, s.branch_id, b.name AS branch_name,
                s.counter_no, s.cashier_user_id,
                u.full_name AS cashier_name,
                s.status, s.payment_method, s.split_legs,
                s.subtotal_paisa, s.discount_paisa, s.total_paisa,
                s.amount_received_paisa,
                s.returned_paisa, s.returned_refund_paisa,
                s.returned_credit_paisa, s.returned_gross_paisa,
                s.returned_discount_paisa, s.return_offset_paisa,
                ${returnedRefundElsewhereExprSql(await fetchShiftSettings(client))} AS returned_refund_elsewhere_paisa,
                ${voidRefundElsewhereSql(await fetchShiftSettings(client))},
                s.created_at
           FROM retail_sales s
           LEFT JOIN branches b ON b.id = s.branch_id
           LEFT JOIN users u ON u.id = s.cashier_user_id
          WHERE ${shiftDateSql("s.created_at")} = $1::date${todayBranchSql}
          ORDER BY s.created_at ASC, s.id ASC`,
        todayParams,
      );
      const rows: RetailReportSaleRow[] = salesRes.rows.map((r) => ({
        counter_no: num(r.counter_no),
        cashier_user_id: r.cashier_user_id as string,
        cashier_name: (r.cashier_name as string | null) ?? null,
        status: r.status as string,
        payment_method: r.payment_method as string,
        split_legs: splitLegsFromStored(r.split_legs),
        subtotal_paisa: num(r.subtotal_paisa),
        discount_paisa: num(r.discount_paisa),
        total_paisa: num(r.total_paisa),
        amount_received_paisa: num(r.amount_received_paisa),
        returned_paisa: num(r.returned_paisa),
        returned_refund_paisa: num(r.returned_refund_paisa),
        returned_refund_elsewhere_paisa: num(r.returned_refund_elsewhere_paisa ?? 0),
        void_refund_elsewhere_paisa: num(r.void_refund_elsewhere_paisa ?? 0),
        returned_credit_paisa: num(r.returned_credit_paisa),
        returned_gross_paisa: num(r.returned_gross_paisa),
        returned_discount_paisa: num(r.returned_discount_paisa),
        return_offset_paisa: num(r.return_offset_paisa),
        branch_id: r.branch_id as string,
        branch_name: (r.branch_name as string | null) ?? null,
        sale_date: date,
      }));
      const byBranch = summarizeRetailSales(
        rows,
        "branch",
        manualReturnRows(
          await fetchDrawerAttribution(client, date, date, branchFilter),
        ),
      );
      const totals = byBranch.totals;
      const itemsParams: unknown[] = [date];
      const itemsBranchSql = branchSql(itemsParams);
      const itemsRes = await client.query(
        `SELECT i.base_qty, p.cost_paisa
           FROM retail_sale_items i
           JOIN retail_sales s ON s.id = i.sale_id
           JOIN products p ON p.id = i.product_id
          WHERE s.status = 'completed'
            AND ${shiftDateSql("s.created_at")} = $1::date${itemsBranchSql}`,
        itemsParams,
      );
      const grossProfitEstimate = grossProfitEstimatePaisa(
        totals.total_paisa,
        itemsRes.rows.map((r) => ({
          base_qty: num(r.base_qty),
          cost_paisa: num(r.cost_paisa),
        })),
      );
      const stockByBranch = await fetchPerBranchStockValue(client, branches);
      const stockValue = branchFilter
        ? (stockByBranch.find((s) => s.branch_id === branchFilter)?.stock_value_paisa ?? 0)
        : stockByBranch.reduce((s, x) => s + x.stock_value_paisa, 0);
      const creditByBranch = await fetchPerBranchCredit(client, branches);
      const creditOutstanding = branchFilter
        ? (creditByBranch.per_branch.find((c) => c.branch_id === branchFilter)?.outstanding_paisa ?? 0)
        : creditByBranch.total_outstanding_paisa;
      const creditRes = await client.query(
        `SELECT c.id, COALESCE(SUM(t.amount_paisa), 0) AS outstanding_paisa
           FROM customers c
           JOIN credit_transactions t ON t.customer_id = c.id
           LEFT JOIN retail_sales s ON s.id = t.sale_id
          WHERE ($1::uuid IS NULL OR COALESCE(s.branch_id, t.branch_id) = $1)
          GROUP BY c.id`,
        [branchFilter],
      );
      let customersToGet = 0;
      for (const r of creditRes.rows) {
        const outstanding = num(r.outstanding_paisa);
        if (outstanding > 0) customersToGet += outstanding;
      }
      const supplierLedger = await fetchSupplierLedger(
        client,
        null,
        branchFilter ? { branchId: branchFilter } : undefined,
      );
      let suppliersToGive = 0;
      for (const s of supplierLedger) {
        if (s.summary.remainingBalancePaisa > 0) {
          suppliersToGive += s.summary.remainingBalancePaisa;
        }
      }
      const monthParams: unknown[] = [monthStart, date];
      const monthBranchSql = branchSql(monthParams, "retail_sales");
      const monthSalesRes = await client.query(
        `SELECT total_paisa - returned_paisa AS total_paisa FROM retail_sales
          WHERE status = 'completed'
            AND ${shiftDateSql("created_at")} >= $1::date
            AND ${shiftDateSql("created_at")} <= $2::date${monthBranchSql}`,
        monthParams,
      );
      const monthManual = manualReturnRows(
        await fetchDrawerAttribution(client, monthStart, date, branchFilter),
      ).filter((mr) => !mr.cash_only);
      const monthSale =
        monthSalesRes.rows.reduce((s, r) => s + num(r.total_paisa), 0) -
        monthManual.reduce((s, mr) => s + mr.total_paisa, 0);
      const monthItemsParams: unknown[] = [monthStart, date];
      const monthItemsBranchSql = branchSql(monthItemsParams, "s");
      const monthItemsRes = await client.query(
        `SELECT i.base_qty, p.cost_paisa, i.line_total_paisa
           FROM retail_sale_items i
           JOIN retail_sales s ON s.id = i.sale_id
           JOIN products p ON p.id = i.product_id
          WHERE s.status = 'completed'
            AND ${shiftDateSql("s.created_at")} >= $1::date
            AND ${shiftDateSql("s.created_at")} <= $2::date${monthItemsBranchSql}`,
        monthItemsParams,
      );
      const monthProfit = grossProfitEstimatePaisa(
        monthSale,
        monthItemsRes.rows.map((r) => ({
          base_qty: num(r.base_qty),
          cost_paisa: num(r.cost_paisa),
        })),
      );
      const monthExpense = await fetchManualExpenseTotalPaisa(client, {
        from: monthStart,
        to: date,
        branchId: branchFilter,
      });
      const recentSales = [...salesRes.rows]
        .slice(-10)
        .reverse()
        .map((r) => ({
          id: r.id as string,
          created_at:
            r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
          branch_name: (r.branch_name as string | null) ?? null,
          counter_no: num(r.counter_no),
          cashier_name: (r.cashier_name as string | null) ?? null,
          payment_method: r.payment_method as string,
          split_legs: splitLegsFromStored(r.split_legs),
          total_paisa: num(r.total_paisa),
        }));
      return withShopName(
        dashboardExportTable({
          date,
          branch_label: branchLabel,
          today_bills: totals.bills,
          today_total_paisa: totals.total_paisa,
          today_gross_paisa: totals.gross_paisa,
          today_discount_paisa: totals.discount_paisa,
          today_cash_paisa: totals.cash_paisa,
          today_card_paisa: totals.card_paisa,
          today_credit_paisa: totals.credit_paisa,
          today_split_paisa: totals.split_paisa,
          gross_profit_estimate_paisa: canSeeProfit ? grossProfitEstimate : null,
          month_total_sale_paisa: monthSale,
          month_total_profit_estimate_paisa: canSeeProfit ? monthProfit : null,
          month_total_expense_paisa: monthExpense,
          customers_to_get_paisa: customersToGet,
          suppliers_to_give_paisa: suppliersToGive,
          stock_value_paisa: canSeeProfit ? stockValue : null,
          credit_outstanding_paisa: creditOutstanding,
          by_branch: byBranch.rows.map((r) => ({
            branch_id: r.branch_id,
            branch_name: r.branch_name,
            bills: r.bills,
            total_paisa: r.total_paisa,
            cash_paisa: r.cash_paisa,
          })),
          recent_sales: recentSales,
        }),
      );
    }
    // (DoE Train B) Per-branch supplier payables: the same
    // fetchPerBranchSupplierPayables the Reports "Supplier Payables
    // by Branch" section reads, so the file can never disagree with
    // the screen.
    if (kind === "supplier-payables") {
      const full = await fetchPerBranchSupplierPayables(client);
      const branches =
        branchFilter === null
          ? full.branches
          : full.branches.filter((b) => b.branch_id === branchFilter);
      return withShopName(
        supplierPayablesExportTable(
          branches,
          full.consolidated_total_paisa,
          full.unattributed_paisa,
        ),
      );
    }
    // Directory exports (owner Dec 7, 2026): the SAME rows the
    // directory screens read, after the SAME filters the screens
    // apply — profiles from the shared customer core / the ONE
    // suppliers master table, live outstanding / payable from the
    // credit / supplier ledger stores, filtered by the pure
    // directory filters, so the file can never disagree with the
    // filtered screen.
    if (kind === "customers") {
      const profiles = await client.query(
        `SELECT ${CUSTOMER_COLUMNS} FROM customers c
          WHERE c.merged_into_id IS NULL AND c.is_active = true
          ORDER BY c.name`,
      );
      const credit = await fetchCreditCustomers(client, branchFilter);
      const rows = attachCustomerOutstanding(
        profiles.rows.map((p) => ({
          id: p.id as string,
          name: p.name as string,
          phone: p.phone as string,
          phone2: (p.phone2 as string | null) ?? null,
          email: (p.email as string | null) ?? null,
          address: (p.address as string | null) ?? null,
          notes: (p.notes as string | null) ?? null,
          credit_limit_paisa: num(p.credit_limit_paisa),
          customer_type: p.customer_type as string,
          date_of_birth: (p.date_of_birth as string | null) ?? null,
          customer_type_id: (p.customer_type_id as string | null) ?? null,
          discount_percent: (p.discount_percent as number | string | null) ?? null,
          type_discount_percent: (p.type_discount_percent as number | string | null) ?? null,
          customer_type_name: (p.customer_type_name as string | null) ?? null,
          group_name: (p.group_name as string | null) ?? null,
          card_no: (p.card_no as string | null) ?? null,
          created_at: (p.created_at as Date | string | null) ?? null,
        })),
        credit.map((c) => ({ id: c.id, outstanding_paisa: c.outstanding_paisa, over_limit: c.over_limit })),
      );
      const kept = filterCustomers(rows, dirQuery, dirGroup || undefined, {
        typeId: dirType || undefined,
        balance: dirCustomerBalance,
        from: dirFrom || undefined,
        to: dirTo || undefined,
      });
      return withShopName(
        customersExportTable(
          kept.map((r) => ({
            name: r.name,
            phone: r.phone,
            phone2: r.phone2 ?? null,
            email: r.email ?? null,
            address: r.address ?? null,
            group_name: r.group_name ?? null,
            customer_type_name: r.customer_type_name ?? null,
            customer_type: r.customer_type,
            credit_limit_paisa: r.credit_limit_paisa ?? 0,
            outstanding_paisa: r.outstanding_paisa,
            over_limit: r.over_limit,
            card_no: r.card_no ?? null,
            added_on: r.created_at ? karachiDateOf(r.created_at) : "",
          })),
        ),
      );
    }
    if (kind === "suppliers") {
      const master = await client.query(
        `SELECT id, name, contact_name, phone, email, address, notes, is_active, created_at, updated_at
           FROM suppliers WHERE is_active = true ORDER BY name`,
      );
      const ledger = await fetchSupplierLedger(client, null, { branchId: branchFilter });
      const payableById = new Map(
        ledger.map((r) => [r.id, r.summary.remainingBalancePaisa]),
      );
      const rows = master.rows.map((s) => ({
        id: s.id as string,
        name: s.name as string,
        contact_name: (s.contact_name as string | null) ?? null,
        phone: (s.phone as string | null) ?? null,
        email: (s.email as string | null) ?? null,
        address: (s.address as string | null) ?? null,
        notes: (s.notes as string | null) ?? null,
        is_active: Boolean(s.is_active),
        created_at: s.created_at as string,
      }));
      const kept = filterSuppliers(rows, dirQuery, {
        balance: dirSupplierBalance,
        payableById,
        from: dirFrom || undefined,
        to: dirTo || undefined,
      });
      return withShopName(
        suppliersExportTable(
          kept.map((r) => ({
            name: r.name,
            contact_name: r.contact_name ?? null,
            phone: r.phone ?? null,
            email: r.email ?? null,
            address: r.address ?? null,
            payable_paisa: payableById.get(r.id) ?? 0,
            added_on: karachiDateOf(r.created_at),
          })),
        ),
      );
    }
    // transfers (Dec 8, 2026, owner order): the Branch Transfers
    // Report — the same item-level rows the Reports screen and the
    // Stock tab show, so the file can never disagree with them.
    // (Trap to keep in mind: the stock-health block below is the
    // fallthrough for any kind with no branch above — a transfers
    // branch here is what keeps this kind from silently returning
    // a stock-health file.)
    if (kind === "transfers") {
      const { from, to } = range as { from: string; to: string };
      const report = await fetchTransferReport(client, {
        branchId: branchFilter,
        from: from === "" ? null : from,
        to: to === "" ? null : to,
        status: url.searchParams.get("status") ?? "all",
        category: url.searchParams.get("category") ?? "all",
        q: (url.searchParams.get("q") ?? "").trim(),
      });
      return withShopName(
        transfersExportTable(
          report.rows.map((r) => ({
            transfer_no: r.transfer_no,
            created_date: r.created_date,
            from_name: transferLocationLabel(r.from_location_id, r.from_location_name, r.from_branch_name),
            to_name: transferLocationLabel(r.to_location_id, r.to_location_name, r.to_branch_name),
            status: r.status,
            product_name: r.product_name,
            sku: r.sku,
            category: r.category,
            qty: r.qty,
            unit_cost_paisa: r.unit_cost_paisa,
            value_paisa: r.value_paisa,
          })),
          from === "" ? null : from,
          to === "" ? null : to,
        ),
      );
    }
    // purchase-returns (Dec 13, 2026, owner order): the Purchase
    // Return Report — the same rows/totals the Reports screen
    // shows, full filtered set (no pagination in the file).
    if (kind === "purchase-returns") {
      const { from, to } = range as { from: string; to: string };
      const report = await fetchPurchaseReturnReport(client, {
        from: from === "" ? null : from,
        to: to === "" ? null : to,
        supplierId: url.searchParams.get("supplier_id"),
        status: url.searchParams.get("status") ?? "all",
        q: (url.searchParams.get("q") ?? "").trim(),
        branchId: branchFilter,
        mainBranchId,
        pageSize: null,
      });
      const supplierId = url.searchParams.get("supplier_id");
      let supplierName: string | null = report.rows[0]?.supplier_name ?? null;
      if (supplierId && !supplierName) {
        const nameRes = await client.query(
          "SELECT name FROM suppliers WHERE id = $1",
          [supplierId],
        );
        supplierName = (nameRes.rows[0]?.name as string | undefined) ?? null;
      }
      const prRows =
        isBuilderExport && url.searchParams.get("group_by")
          ? report.rows.map((r) =>
              r.status === "sent" ? r : { ...r, total_claim_paisa: 0 },
            )
          : report.rows;
      return withShopName(
        purchaseReturnsExportTable(
          prRows,
          from === "" ? null : from,
          to === "" ? null : to,
          {
            supplierName: supplierId ? supplierName : null,
            status: url.searchParams.get("status") ?? "all",
            q: (url.searchParams.get("q") ?? "").trim(),
          },
        ),
      );
    }

    // head-office / receiving (Dec 14, 2026, owner order): Custom
    // Report Builder datasets — same rows as their report screens,
    // branch lock already resolved into branchFilter above.
    if (kind === "head-office") {
      const { from, to } = range as { from: string; to: string };
      const accounts = await fetchHOfficeAccounts(client, branchFilter);
      const rows = [];
      for (const account of accounts) {
        const ledger = await fetchHOfficeEntries(client, account.id, from, to, branchFilter);
        rows.push({
          account_name: account.name,
          opening_balance_paisa: account.opening_balance_paisa,
          received_paisa: ledger.received_paisa,
          paid_out_paisa: ledger.paid_out_paisa,
          balance_paisa: account.balance_paisa,
        });
      }
      return withShopName(headOfficeExportTable(rows, from, to));
    }
    if (kind === "receiving") {
      const { from, to } = range as { from: string; to: string };
      const rows = await fetchReceivingReport(client, from, to, branchFilter);
      return withShopName(receivingExportTable(rows, from, to));
    }
    if (kind === "exceptions") {
      const { from, to } = range as { from: string; to: string };
      const rows = await fetchCashierExceptions(client, from, to, null, branchFilter);
      return withShopName(exceptionsExportTable(rows, from, to));
    }
    if (kind === "missed-sales") {
      const { from, to } = range as { from: string; to: string };
      const rows = await listMissedSales(client, { from, to, limit: 1000, branchId: branchFilter });
      return withShopName(missedSalesExportTable(rows, from, to));
    }
    // stock-health: reuse the Wave 1 report builder so the file can
    // never disagree with the Reports screen. The dead-stock
    // filters ride along (dead_days / category / q) so the file
    // matches the filtered list on screen; movers, ageing and
    // reorder are the whole catalog either way.
    const settingsRes = await client.query(
      "SELECT retail_dead_stock_days, retail_forecast_lead_days FROM tenant_settings LIMIT 1",
    );
    const settings = resolveRetailWave1Settings((settingsRes.rows[0] ?? null) as RetailWave1SettingsRow | null);
    const deadDays = parseDeadDaysParam(
      url.searchParams.get("dead_days"),
      settings.retail_dead_stock_days,
    );
    const report = await fetchStockHealth(client, settings, undefined, {
      deadDays,
      category: url.searchParams.get("category") ?? "",
      q: url.searchParams.get("q") ?? "",
      lastSoldFrom: range?.from ?? "",
      lastSoldTo: range?.to ?? "",
      windowDays: parseWindowDaysParam(url.searchParams.get("window_days")),
      branchId: branchFilter,
      mainBranchId,
    });
    const sectionParam = url.searchParams.get("section");
    if (sectionParam === "slowstock") {
      return withShopName(slowStockExportTable(report.slow_stock, report.window_days));
    }
    if (sectionParam === "reorder" || sectionParam === "fast" || sectionParam === "slow" || sectionParam === "ageing") {
      return withShopName(stockHealthSectionExportTable(sectionParam, report));
    }
    if (sectionParam === "dead") {
      const notes = [
        `No sale in ${deadDays} days.`,
        (url.searchParams.get("category") ?? "") !== "" ? `Category: ${url.searchParams.get("category")}.` : "",
        (url.searchParams.get("q") ?? "") !== "" ? `Search: ${url.searchParams.get("q")}.` : "",
        range?.from ? `Last sold ${range.from} to ${range.to}.` : "",
      ].filter(Boolean).join(" ");
      return withShopName(deadStockExportTable(report, notes));
    }
    return stockHealthExportTable(report);
  });
  if (table === null) {
    if (ledgerPartyMissing) return notFound("Customer or supplier not found");
    return badRequest("from/to must be in YYYY-MM-DD format");
  }
  // Every kind leaves with the shop name for the PDF header band,
  // even arms that never call withShopName.
  const withShop = shopName && !table.shopName ? { ...table, shopName } : table;
  // Custom Report Builder downloads (owner Dec 14, 2026): the
  // ticked columns, group-by, sort and search from the builder
  // screen shape the file, and the header carries only the
  // report title + date/filter line — no description, no cards.
  // Specific-slice search (owner Dec 14, 2026): ?q= narrows any
  // report download/print to the searched product / supplier /
  // customer / category rows, totals recomputed, filter stated in
  // the header. Kinds whose fetcher already applies q server-side
  // (stock, directories, inventory-worth, bill-profit/audit, tax,
  // audit, transfers, purchase-returns, stock-health) are exempt —
  // their table is already the filtered slice.
  const Q_AWARE_KINDS = new Set([
    "stock", "products", "customers", "suppliers", "inventory-worth",
    "bill-profit", "bill-audit", "fbr-tax", "pra-tax", "audit",
    "transfers", "purchase-returns", "stock-health",
  ]);
  const searchQ = (url.searchParams.get("q") ?? "").trim();
  const searched =
    !isBuilderExport && searchQ && !Q_AWARE_KINDS.has(kind)
      ? filterExportTableBySearch(withShop, searchQ)
      : withShop;
  const shaped = isBuilderExport
    ? applyBuilderExportOptions(withShop, parseBuilderExportOptions(url.searchParams))
    : searched;
  return await exportFileResponse(shaped, exportName, format);
}
