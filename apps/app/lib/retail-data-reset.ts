// Retail Data Reset — pure definitions (owner order Nov 29, 2026:
// "data reset krny ka optin b add kro setttig m").
//
// The reset wipes TRANSACTIONAL data only, category by category,
// for a date range or all time. MASTER DATA IS NEVER IN ANY PLAN:
// products, customers, suppliers, users, settings, branches,
// departments, banks, recipes, expense categories and accounts do
// not appear below and cannot be deleted by this feature.
//
// Each category is a list of table steps in INSERT order (parents
// first). The store (lib/retail-data-reset-store.ts) snapshots the
// rows in this order, deletes in the REVERSE order (children
// first, FK-safe), and restores in this order again. A step is
// either a ROOT (rows chosen by the reset's date scope on its own
// date column) or a CHILD (rows chosen by their parent's ids, so a
// child always follows its parent in or out of scope).
//
// Two categories carry extra, non-delete effects handled by the
// store and documented there:
//   * stock — zeroes stock_batches.qty_on_hand (batch rows are
//     never deleted: sale batch records RESTRICT-reference them);
//     the prior quantities ride in the snapshot for restore.
//   * grns — deleting a POSTED GRN reverses its quantities out of
//     stock_batches (subtract, clamped at 0, shortfall audited) so
//     on-hand can never silently keep stock whose purchase record
//     is gone. If Stock is also selected the batches are zeroed
//     anyway and the reversal is a no-op.
//   * expenses — the shared `expenses` rows carry journal entries
//     whose lines a deferred trigger protects from deletion, so
//     the reset posts a reversal journal per expense (ledger nets
//     to zero) and deletes only the expense rows. Restore re-posts
//     a fresh expense journal from the snapshotted lines.

/** Roles allowed to run / restore a data reset (owner order Nov 29,
 *  2026: Data Reset access = owner + manager). "supervisor" is the
 *  Manager / Supervisor role (lib/retail-roles-core.ts labels).
 *  Every Data Reset surface (GET snapshot info, POST reset, POST
 *  restore) gates on this one list so they can never disagree;
 *  Month Closing keeps its own owner-only gate. PIN verification
 *  (type-RESET + PIN) is separate and unchanged. */
export const DATA_RESET_ROLES = ["owner", "supervisor"] as const;

export type ResetCategoryKey =
  | "sales"
  | "credit"
  | "supplier"
  | "grns"
  | "stock"
  | "expenses"
  | "cash"
  | "loyalty"
  | "held";

export interface ResetTableStep {
  table: string;
  /** Root steps: the column the date scope filters on. */
  dateColumn?: string;
  /** 'timestamptz' columns are compared as Asia/Karachi dates. */
  dateKind?: "timestamptz" | "date";
  /** Child steps: rows whose parentColumn is one of the parent
   *  table's in-scope ids. */
  parentColumn?: string;
  parentTable?: string;
}

export interface ResetCategory {
  key: ResetCategoryKey;
  label: string;
  hint: string;
  tables: ResetTableStep[];
}

export const RESET_CATEGORIES: ResetCategory[] = [
  {
    key: "sales",
    label: "Sales & Returns",
    hint: "All bills, bill lines, batch deductions and sale returns.",
    tables: [
      { table: "retail_sales", dateColumn: "sale_date", dateKind: "date" },
      { table: "retail_sale_items", parentColumn: "sale_id", parentTable: "retail_sales" },
      { table: "retail_sale_batches", parentColumn: "sale_item_id", parentTable: "retail_sale_items" },
      { table: "retail_sale_returns", parentColumn: "sale_id", parentTable: "retail_sales" },
      { table: "retail_sale_return_items", parentColumn: "return_id", parentTable: "retail_sale_returns" },
      { table: "retail_sale_return_batches", parentColumn: "return_item_id", parentTable: "retail_sale_return_items" },
    ],
  },
  {
    key: "credit",
    label: "Customer Credit",
    hint: "Customer outstanding ledger — credit sales, payments, openings.",
    tables: [
      { table: "credit_transactions", dateColumn: "created_at", dateKind: "timestamptz" },
    ],
  },
  {
    key: "supplier",
    label: "Supplier Ledgers & Payments",
    hint: "Supplier payments, openings and adjustments (GRN purchases stay unless Purchases is also selected).",
    tables: [
      { table: "supplier_transactions", dateColumn: "created_at", dateKind: "timestamptz" },
    ],
  },
  {
    key: "grns",
    label: "Purchases / GRNs",
    hint: "Goods Received Notes and their lines. Posted GRN quantities are taken back out of stock.",
    tables: [
      { table: "retail_grns", dateColumn: "created_at", dateKind: "timestamptz" },
      { table: "retail_grn_items", parentColumn: "grn_id", parentTable: "retail_grns" },
      { table: "retail_grn_vendor_benefits", parentColumn: "grn_id", parentTable: "retail_grns" },
    ],
  },
  {
    key: "stock",
    label: "Stock",
    hint: "Zeroes every batch quantity on hand and clears stock counts and adjustments. Products stay.",
    tables: [
      { table: "retail_stock_counts", dateColumn: "created_at", dateKind: "timestamptz" },
      { table: "retail_stock_count_lines", parentColumn: "count_id", parentTable: "retail_stock_counts" },
      { table: "retail_stock_adjustments", dateColumn: "created_at", dateKind: "timestamptz" },
    ],
  },
  {
    key: "expenses",
    label: "Expenses",
    hint: "Expense records (their journals are reversed so the books stay balanced).",
    tables: [
      { table: "expenses", dateColumn: "expense_date", dateKind: "date" },
    ],
  },
  {
    key: "cash",
    label: "Cash Counts & Day-Close Records",
    hint: "Blind cash counts, safe drops and bank deposits.",
    tables: [
      { table: "retail_cash_counts", dateColumn: "business_date", dateKind: "date" },
      { table: "retail_cash_movements", dateColumn: "business_date", dateKind: "date" },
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
      { table: "retail_held_receipts", dateColumn: "created_at", dateKind: "timestamptz" },
    ],
  },
];

const CATEGORY_BY_KEY = new Map(RESET_CATEGORIES.map((c) => [c.key, c]));

export function resetCategory(key: string): ResetCategory | null {
  return CATEGORY_BY_KEY.get(key as ResetCategoryKey) ?? null;
}

/** Tables that must NEVER be deleted by a reset — pinned by tests. */
export const MASTER_TABLES_NEVER_RESET = [
  "products",
  "product_units",
  "customers",
  "suppliers",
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
  "stock_batches",
  "stock_locations",
] as const;

export type ResetScope =
  | { type: "all" }
  | { type: "range"; from: string; to: string };

export interface ParsedDataReset {
  categories: ResetCategoryKey[];
  scope: ResetScope;
  pin: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isRealDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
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
  const categories: ResetCategoryKey[] = [];
  for (const raw of rawCategories) {
    if (typeof raw !== "string" || !resetCategory(raw)) {
      return { error: `Unknown data category: ${String(raw)}` };
    }
    const key = raw as ResetCategoryKey;
    if (!categories.includes(key)) categories.push(key);
  }

  const rawScope = body.scope;
  if (!rawScope || typeof rawScope !== "object" || Array.isArray(rawScope)) {
    return { error: "Choose a date range or All data" };
  }
  const scopeObj = rawScope as Record<string, unknown>;
  let scope: ResetScope;
  if (scopeObj.type === "all") {
    scope = { type: "all" };
  } else if (scopeObj.type === "range") {
    const from = scopeObj.from;
    const to = scopeObj.to;
    if (typeof from !== "string" || !isRealDate(from)) {
      return { error: "From date must be a valid date (YYYY-MM-DD)" };
    }
    if (typeof to !== "string" || !isRealDate(to)) {
      return { error: "To date must be a valid date (YYYY-MM-DD)" };
    }
    if (from > to) return { error: "From date must be on or before To date" };
    scope = { type: "range", from, to };
  } else {
    return { error: "Choose a date range or All data" };
  }

  if (body.confirm !== "RESET") {
    return { error: 'Type RESET to confirm the data reset' };
  }
  const pin = body.pin;
  if (typeof pin !== "string" || !/^\d{4,6}$/.test(pin)) {
    return { error: "Enter your PIN to confirm the data reset" };
  }
  return { categories, scope, pin };
}

/** Human line for audit details / UI notices. */
export function describeScope(scope: ResetScope): string {
  return scope.type === "all"
    ? "all data"
    : `${scope.from} to ${scope.to}`;
}
