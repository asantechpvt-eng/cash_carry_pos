// Retail Data Reset — pure definitions (owner order Nov 29, 2026:
// "data reset krny ka optin b add kro setttig m"; extended owner
// order Dec 14, 2026: tick options choose what to reset — unticked
// products/stock stay — including Products, Customers, Suppliers,
// Purchase Returns, Receiving/Head Office and Audit Log ticks).
//
// Each category is a list of table steps in INSERT order (parents
// first). The store (lib/retail-data-reset-store.ts) snapshots the
// rows in canonical category order, deletes in the REVERSE order
// (children / transactional first, master data last, FK-safe), and
// restores in canonical order again. A step is either a ROOT (rows
// chosen by the reset's date/branch scope) or a CHILD (rows chosen
// by their parent's ids, so a child always follows its parent).
//
// Master-data ticks (products / customers / suppliers) ignore the
// date range — master rows have no business date — and cannot be
// branch-scoped (they are shared by every branch). Products cannot
// be deleted while bills/purchases still reference them, so ticking
// Products automatically also ticks Sales, Purchases/GRNs,
// Purchase Returns and Stock (stated in the UI, enforced here).
//
// Category side-effects handled by the store:
//   * stock — zeroes stock_batches.qty_on_hand (batch rows stay
//     unless Products is also ticked, which deletes them);
//   * grns — purchase records only; stock quantities are NEVER
//     changed by a GRN reset (owner Dec 21, 2026: Products aur
//     Stock delete nahi, baaki data 0 — unticked Stock stays
//     exactly as it is; tick Stock to zero quantities);
//   * expenses — journal entries are reversed, never deleted.

/** Roles allowed to run / restore a data reset. Owner order
 *  Dec 14, 2026: Data Reset is for the owner only (supersedes the
 *  Nov 29 owner+manager gate). Every Data Reset surface gates on
 *  this one list; PIN + type-RESET confirmation is separate. */
export const DATA_RESET_ROLES = ["owner"] as const;

export type ResetCategoryKey =
  | "products"
  | "credit"
  | "supplier"
  | "sales"
  | "purchase_returns"
  | "grns"
  | "stock"
  | "expenses"
  | "cash"
  | "loyalty"
  | "held"
  | "audit";

export interface ResetTableStep {
  table: string;
  /** Root steps: the column the date scope filters on. Master-data
   *  roots have no date column and are always all-time. */
  dateColumn?: string;
  /** 'timestamptz' columns are compared as Asia/Karachi dates. */
  dateKind?: "timestamptz" | "date";
  /** Root steps: branch column for the branch scope, if any. */
  branchColumn?: string;
  /** Root steps: extra fixed predicate (no parameters). */
  extraWhere?: string;
  /** Child steps: rows whose parentColumn is one of the parent
   *  table's in-scope ids. */
  parentColumn?: string;
  parentTable?: string;
}

export interface ResetCategory {
  key: ResetCategoryKey;
  label: string;
  hint: string;
  /** Master data: all-time, all-branches only. */
  master?: boolean;
  tables: ResetTableStep[];
}

/** Canonical order = restore insert order (master parents first,
 *  then transactional). Deletes run in the exact reverse. */
export const RESET_CATEGORIES: ResetCategory[] = [
  {
    key: "products",
    label: "Products",
    hint: "Whole catalog with barcodes, child items, schemes and batches. Also ticks Sales, Purchases, Purchase Returns and Stock — bills cannot stay without their products.",
    master: true,
    tables: [
      { table: "products" },
      { table: "product_units", parentColumn: "product_id", parentTable: "products" },
      { table: "product_barcodes", parentColumn: "product_id", parentTable: "products" },
      { table: "retail_schemes" },
      { table: "stock_batches", parentColumn: "product_id", parentTable: "products" },
      { table: "retail_branch_prices", parentColumn: "product_id", parentTable: "products" },
      { table: "retail_price_tiers", parentColumn: "product_id", parentTable: "products" },
      { table: "retail_product_bom", parentColumn: "product_id", parentTable: "products" },
      { table: "retail_purchase_order_items", parentColumn: "product_id", parentTable: "products" },
      { table: "retail_missed_sales", parentColumn: "product_id", parentTable: "products" },
    ],
  },
  {
    key: "credit",
    label: "Customers + Credit",
    hint: "Customer list with credit ledger, openings and reminders. Bills stay, without a customer name.",
    master: true,
    tables: [
      { table: "customers" },
      { table: "credit_transactions", parentColumn: "customer_id", parentTable: "customers" },
      { table: "khata_entries", parentColumn: "customer_id", parentTable: "customers" },
      { table: "khata_reminders", parentColumn: "customer_id", parentTable: "customers" },
      { table: "retail_customer_prices", parentColumn: "customer_id", parentTable: "customers" },
    ],
  },
  {
    key: "supplier",
    label: "Suppliers + Payments",
    hint: "Supplier list with payments, openings and adjustments. Purchase records stay, with the supplier name kept on them.",
    master: true,
    tables: [
      { table: "suppliers" },
      { table: "supplier_transactions", parentColumn: "supplier_id", parentTable: "suppliers" },
    ],
  },
  {
    key: "sales",
    label: "Sales / Bills",
    hint: "All bills, bill lines, batch deductions and sale returns.",
    tables: [
      { table: "retail_sales", dateColumn: "sale_date", dateKind: "date", branchColumn: "branch_id" },
      { table: "retail_sale_items", parentColumn: "sale_id", parentTable: "retail_sales" },
      { table: "retail_sale_batches", parentColumn: "sale_item_id", parentTable: "retail_sale_items" },
      { table: "retail_sale_returns", parentColumn: "sale_id", parentTable: "retail_sales" },
      // Manual (open) returns have no sale — collect them too, or a
      // Products reset nulls their product_id and breaks the anchor check.
      { table: "retail_sale_returns", dateColumn: "created_at", dateKind: "timestamptz", extraWhere: "sale_id IS NULL" },
      { table: "retail_sale_return_items", parentColumn: "return_id", parentTable: "retail_sale_returns" },
      { table: "retail_sale_return_batches", parentColumn: "return_item_id", parentTable: "retail_sale_return_items" },
      { table: "retail_sale_schemes", parentColumn: "sale_id", parentTable: "retail_sales" },
      { table: "retail_fbr_queue", parentColumn: "sale_id", parentTable: "retail_sales" },
    ],
  },
  {
    key: "purchase_returns",
    label: "Purchase Returns",
    hint: "Supplier return records and lines. Stock is not put back — tick Stock to zero quantities.",
    tables: [
      { table: "retail_purchase_returns", dateColumn: "created_at", dateKind: "timestamptz", branchColumn: "branch_id" },
      { table: "retail_purchase_return_lines", parentColumn: "return_id", parentTable: "retail_purchase_returns" },
    ],
  },
  {
    key: "grns",
    label: "Purchases / GRNs",
    hint: "Goods Received Notes, purchase orders and branch stock transfers with their lines. Stock quantities stay exactly as they are — tick Stock to zero them.",
    tables: [
      { table: "retail_purchase_orders", dateColumn: "created_at", dateKind: "timestamptz", branchColumn: "branch_id" },
      { table: "retail_purchase_order_items", parentColumn: "po_id", parentTable: "retail_purchase_orders" },
      { table: "retail_grns", dateColumn: "created_at", dateKind: "timestamptz", branchColumn: "branch_id" },
      { table: "retail_grn_items", parentColumn: "grn_id", parentTable: "retail_grns" },
      { table: "retail_grn_vendor_benefits", parentColumn: "grn_id", parentTable: "retail_grns" },
      { table: "stock_transfers", dateColumn: "created_at", dateKind: "timestamptz" },
      { table: "stock_transfer_items", parentColumn: "transfer_id", parentTable: "stock_transfers" },
      { table: "stock_transfer_batches", parentColumn: "transfer_item_id", parentTable: "stock_transfer_items" },
    ],
  },
  {
    key: "stock",
    label: "Stock Quantities",
    hint: "Zeroes every batch quantity on hand and clears stock counts, adjustments and opening stock. Products stay.",
    tables: [
      { table: "retail_opening_stock", dateColumn: "created_at", dateKind: "timestamptz" },
      { table: "retail_opening_stock_lines", parentColumn: "opening_id", parentTable: "retail_opening_stock" },
      { table: "retail_stock_counts", dateColumn: "created_at", dateKind: "timestamptz", branchColumn: "branch_id" },
      { table: "retail_stock_count_lines", parentColumn: "count_id", parentTable: "retail_stock_counts" },
      { table: "retail_stock_adjustments", dateColumn: "created_at", dateKind: "timestamptz" },
    ],
  },
  {
    key: "expenses",
    label: "Expenses / Receiving / Head Office",
    hint: "Expense records (journals reversed), receiving and Head Office cash entries, Other Income and Head Office accounts.",
    tables: [
      { table: "h_office_accounts" },
      { table: "expenses", dateColumn: "expense_date", dateKind: "date", branchColumn: "branch_id" },
      { table: "retail_manual_profits", dateColumn: "profit_date", dateKind: "date", branchColumn: "branch_id" },
      {
        table: "retail_cash_movements",
        dateColumn: "business_date",
        dateKind: "date",
        branchColumn: "branch_id",
        extraWhere: "kind IN ('receiving', 'owner_cash_out')",
      },
    ],
  },
  {
    key: "cash",
    label: "Day Close / Sessions",
    hint: "Cash counts, safe drops, bank deposits, counter sessions and closed months.",
    tables: [
      { table: "retail_cash_counts", dateColumn: "business_date", dateKind: "date", branchColumn: "branch_id" },
      { table: "retail_cash_movements", dateColumn: "business_date", dateKind: "date", branchColumn: "branch_id" },
      { table: "till_sessions", dateColumn: "opened_at", dateKind: "timestamptz", branchColumn: "branch_id" },
      { table: "retail_closed_months", dateColumn: "closed_at", dateKind: "timestamptz" },
    ],
  },
  {
    key: "loyalty",
    label: "Loyalty Points",
    hint: "Points earned, redeemed and adjusted.",
    tables: [
      { table: "retail_loyalty_transactions", dateColumn: "created_at", dateKind: "timestamptz" },
    ],
  },
  {
    key: "held",
    label: "Held Receipts",
    hint: "Bills parked on Receipt Holding.",
    tables: [
      { table: "retail_held_receipts", dateColumn: "created_at", dateKind: "timestamptz", branchColumn: "branch_id" },
    ],
  },
  {
    key: "audit",
    label: "Audit Log",
    hint: "Activity history. This reset itself is recorded, so one new entry remains.",
    tables: [
      { table: "audit_log", dateColumn: "created_at", dateKind: "timestamptz", branchColumn: "branch_id" },
    ],
  },
];

/** Owner Dec 21, 2026 zero-start: "Products aur Stock delete
 *  nahi karne, baaki data 0 karna hai taake Cash & Carry walay 0
 *  se kaam start kar saken." Every category except Products and
 *  Stock Quantities — customers, suppliers, sales, purchases,
 *  returns, expenses/receiving/Head Office, day close/sessions,
 *  loyalty, held receipts and audit all clear; products, stock
 *  quantities/value, users, settings and branches stay. */
export const ZERO_START_CATEGORIES: ResetCategoryKey[] = RESET_CATEGORIES
  .map((c) => c.key)
  .filter((key) => key !== "products" && key !== "stock");

const CATEGORY_BY_KEY = new Map(RESET_CATEGORIES.map((c) => [c.key, c]));

export function resetCategory(key: string): ResetCategory | null {
  return CATEGORY_BY_KEY.get(key as ResetCategoryKey) ?? null;
}

/** Categories that must also be ticked when a category is ticked
 *  (referential integrity — bills/purchases reference products). */
export const RESET_DEPENDENCIES: Partial<Record<ResetCategoryKey, ResetCategoryKey[]>> = {
  products: ["sales", "purchase_returns", "grns", "stock"],
};

/** Expand a tick list with its dependencies (order preserved). */
export function expandResetCategories(
  categories: ResetCategoryKey[],
): ResetCategoryKey[] {
  const out = [...categories];
  for (const key of categories) {
    for (const dep of RESET_DEPENDENCIES[key] ?? []) {
      if (!out.includes(dep)) out.push(dep);
    }
  }
  return out;
}

/** Tables that must NEVER be deleted by a reset — pinned by tests.
 *  Products/customers/suppliers left this list Dec 14, 2026 when
 *  the owner ordered them as tick options; users, settings and
 *  branches still can never be reset. */
export const MASTER_TABLES_NEVER_RESET = [
  "users",
  "user_credentials",
  "roles",
  "tenants",
  "tenant_settings",
  "branches",
  "departments",
  "retail_banks",
  "expense_categories",
  "accounts",
  "stock_locations",
  "journal_entries",
  "journal_lines",
] as const;

export type ResetScope =
  | { type: "all" }
  | { type: "range"; from: string; to: string };

export interface ParsedDataReset {
  categories: ResetCategoryKey[];
  scope: ResetScope;
  /** Branch scope; null = all branches. Master ticks need null. */
  branchId: string | null;
  password: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRealDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function parseResetScope(
  rawScope: unknown,
): ResetScope | { error: string } {
  if (!rawScope || typeof rawScope !== "object" || Array.isArray(rawScope)) {
    return { error: "Choose a date range or All data" };
  }
  const scopeObj = rawScope as Record<string, unknown>;
  if (scopeObj.type === "all") return { type: "all" };
  if (scopeObj.type === "range") {
    const from = scopeObj.from;
    const to = scopeObj.to;
    if (typeof from !== "string" || !isRealDate(from)) {
      return { error: "From date must be a valid date (YYYY-MM-DD)" };
    }
    if (typeof to !== "string" || !isRealDate(to)) {
      return { error: "To date must be a valid date (YYYY-MM-DD)" };
    }
    if (from > to) return { error: "From date must be on or before To date" };
    return { type: "range", from, to };
  }
  return { error: "Choose a date range or All data" };
}

/**
 * Validate the POST /api/retail/data-reset body. The typed RESET
 * confirmation and the PIN are checked here for shape only — the
 * PIN itself is verified against the DB in the route.
 */
export function parseDataResetBody(
  body: Record<string, unknown>,
): ParsedDataReset | { error: string } {
  const rawCategories = body.categories;
  if (!Array.isArray(rawCategories) || rawCategories.length === 0) {
    return { error: "Select at least one data category to reset" };
  }
  const ticked: ResetCategoryKey[] = [];
  for (const raw of rawCategories) {
    if (typeof raw !== "string" || !resetCategory(raw)) {
      return { error: `Unknown data category: ${String(raw)}` };
    }
    const key = raw as ResetCategoryKey;
    if (!ticked.includes(key)) ticked.push(key);
  }
  const categories = expandResetCategories(ticked);

  const scope = parseResetScope(body.scope);
  if ("error" in scope) return scope;

  let branchId: string | null = null;
  if (body.branchId !== undefined && body.branchId !== null && body.branchId !== "") {
    if (typeof body.branchId !== "string" || !UUID_RE.test(body.branchId)) {
      return { error: "Choose a valid branch or All branches" };
    }
    branchId = body.branchId;
  }
  const master = categories
    .map((k) => resetCategory(k)!)
    .find((c) => c.master);
  if (master && scope.type === "range") {
    return {
      error: `${master.label} reset is all-time — choose All data, or untick ${master.label}`,
    };
  }
  if (branchId && master) {
    return {
      error: `${master.label} reset is for all branches — choose All branches, or untick ${master.label}`,
    };
  }

  if (body.confirm !== "RESET") {
    return { error: 'Type RESET to confirm the data reset' };
  }
  const password = body.password;
  if (typeof password !== "string" || password.length === 0) {
    return { error: "Enter your password to confirm the data reset" };
  }
  return { categories, scope, branchId, password };
}

/** Human line for audit details / UI notices. */
export function describeScope(scope: ResetScope): string {
  return scope.type === "all"
    ? "all data"
    : `${scope.from} to ${scope.to}`;
}
