// Retail-family role / permission matrix (Phase 4, migration 168).
//
// A user gets a ROLE, the role carries the permissions — the shape the
// market uses everywhere (POS Beast / Arriver staff guide, QuidPOS,
// Formonix, SYEZPOS, Upsenso, vBill POS): change the role once and
// everyone on it changes. The grid is modules × allowed — the simpler
// form the owner asked for: full access for now, restrictions later.
//
// SAFETY — today's access never changes on deploy:
//   * retail_roles_enabled defaults false. With it OFF, the gate is a
//     no-op and every user keeps exactly what they can do today.
//   * With it ON but no matrix rows, everyone is still allowed (no
//     row = allowed). The shipped defaults are all allowed.
//   * The owner role is never restricted: the server ignores the
//     matrix for owners, and the Roles page shows the owner as
//     "Always full access" (not editable).
//
// The matrix covers the 8 retail-family roles. Restaurant roles
// (kitchen, waiter, rider, section_staff) are not in it — their
// access is governed by the existing gates and the matrix leaves
// them untouched.
//
// Enforcement is server-side (lib/retail-roles.ts): every
// /api/retail/* and /api/bakery/* route calls requireRetailModule
// after its feature check. The sidebar hiding denied entries is
// cosmetic only — a denied module still 403s when called directly.


// ---------------------------------------------------------------------------
// Modules — one per retail-family screen (nav hrefs in AppShell NAV).
// ---------------------------------------------------------------------------

export const RETAIL_MODULES = [
  { key: "dashboard", label: "Dashboard", href: "/retail/dashboard" },
  { key: "counter", label: "Sale And Return", href: "/retail/counter" },
  { key: "day_close", label: "Day Close", href: "/retail/day-close" },
  { key: "credit", label: "Customer Ledger", href: "/retail/credit" },
  { key: "expenses", label: "Expenses", href: "/retail/expenses" },
  { key: "sales", label: "Sales", href: "/retail/sales" },
  { key: "top_selling", label: "Top Selling", href: "/retail/top-selling" },
  { key: "manual_profits", label: "Manual Profits", href: "/retail/manual-profits" },
  { key: "ledgers", label: "Customer Ledger", href: "/retail/ledgers/customers" },
  { key: "customers", label: "Customers", href: "/retail/customers" },
  { key: "suppliers", label: "Supplier", href: "/retail/suppliers" },
  { key: "products", label: "Product Definition", href: "/retail/products" },
  { key: "departments", label: "Departments", href: "/retail/departments" },
  { key: "branches", label: "Branches", href: "/retail/branches" },
  { key: "karkhana", label: "Karkhana", href: "/bakery/karkhana" },
  { key: "raw_materials", label: "Raw Materials", href: "/bakery/raw-materials" },
  { key: "production", label: "Production", href: "/bakery/production" },
  { key: "recipes", label: "Recipes", href: "/bakery/recipes" },
  // 169 — departments-as-sections: Sections (departments as
  // production teams), Demands, Section Stock, My Section (karigar).
  // NOTE the order: section_stock shares the Sections page's href
  // (/bakery/sections — the stock view lives on that page), and
  // AppShell builds NAV_MODULES from this list with last-wins, so
  // "sections" must come AFTER "section_stock" or the sidebar entry
  // would be gated by the wrong module.
  { key: "section_stock", label: "Section Stock", href: "/bakery/sections" },
  { key: "sections", label: "Sections", href: "/bakery/sections" },
  { key: "demands", label: "Demands", href: "/bakery/demands" },
  { key: "my_section", label: "My Section", href: "/bakery/my-section" },
  { key: "advance_orders", label: "Advance Orders", href: "/bakery/advance-orders" },
  { key: "categories", label: "Categories", href: "/retail/categories" },
  { key: "prices", label: "Product Price", href: "/retail/prices" },
  { key: "branch_prices", label: "Branch Prices", href: "/retail/branch-prices" },
  { key: "stock", label: "Stock", href: "/retail/stock" },
  { key: "purchases", label: "Purchases", href: "/retail/purchases" },
  { key: "transfers", label: "Transfers", href: "/retail/transfers" },
  { key: "settings", label: "System Configuration", href: "/retail/settings" },
  { key: "roles", label: "Security Users", href: "/retail/roles" },
  // Owner user management (Dec 3 2026): the owner adds users with
  // roles himself. Its own module so the matrix can restrict it
  // like every other screen (default allowed; the API's role gates
  // — owner/supervisor manage, owner-only role change — apply
  // regardless of the matrix switch).
  { key: "users", label: "Users", href: "/retail/users" },
  { key: "reports", label: "Reports", href: "/retail/reports" },
  { key: "schemes", label: "Promotion", href: "/retail/schemes" },
] as const;

export type RetailModuleKey = (typeof RETAIL_MODULES)[number]["key"];

export const RETAIL_MODULE_KEYS = RETAIL_MODULES.map((m) => m.key);

export function isRetailModuleKey(value: unknown): value is RetailModuleKey {
  return (
    typeof value === "string" &&
    (RETAIL_MODULE_KEYS as readonly string[]).includes(value)
  );
}

export function retailModuleLabel(key: string): string {
  return RETAIL_MODULES.find((m) => m.key === key)?.label ?? key;
}

export function retailModuleHref(key: string): string | null {
  return RETAIL_MODULES.find((m) => m.key === key)?.href ?? null;
}

// ---------------------------------------------------------------------------
// Matrix roles — the 8 retail-family roles. Owner is listed for the
// UI but can never be restricted (see roleModuleAllowed).
// ---------------------------------------------------------------------------

export const RETAIL_MATRIX_ROLES = [
  "owner",
  "supervisor",
  "cashier",
  "salesman",
  "stock_keeper",
  "karigar",
  "accountant",
  "purchaser",
] as const;

export type RetailMatrixRole = (typeof RETAIL_MATRIX_ROLES)[number];

export const RETAIL_MATRIX_ROLE_LABELS: Record<RetailMatrixRole, string> = {
  owner: "Owner",
  supervisor: "Manager / Supervisor",
  cashier: "Cashier",
  salesman: "Salesman",
  stock_keeper: "Stock Keeper",
  karigar: "Karigar",
  accountant: "Accountant",
  purchaser: "Purchase Officer",
};

/** Roles the owner may restrict (everyone except the owner). */
export const RETAIL_RESTRICTABLE_ROLES = RETAIL_MATRIX_ROLES.filter(
  (r) => r !== "owner",
) as readonly string[];

export function isRetailMatrixRole(value: unknown): value is RetailMatrixRole {
  return (
    typeof value === "string" &&
    (RETAIL_MATRIX_ROLES as readonly string[]).includes(value)
  );
}

// ---------------------------------------------------------------------------
// Pure decision — no DB, no server imports beyond the gate below.
// ---------------------------------------------------------------------------

export interface RolePermissionRow {
  role: string;
  module: string;
  allowed: boolean;
}

/** Denied set the gate and the sidebar share: "role:module" pairs
 *  whose stored row says allowed = false. */
export function buildDeniedSet(
  rows: readonly RolePermissionRow[],
): Set<string> {
  const denied = new Set<string>();
  for (const row of rows) {
    if (row.allowed === false) denied.add(`${row.role}:${row.module}`);
  }
  return denied;
}

/**
 * May this role use this module? rolesEnabled OFF → always yes
 * (today's behaviour). Owner → always yes (never restricted).
 * Unknown / null role → yes (fail-open for a role the matrix does
 * not know; the existing gates still apply). Otherwise the matrix
 * row decides; no row = allowed.
 */
export function roleModuleAllowed(args: {
  rolesEnabled: boolean;
  role: string | null | undefined;
  module: string;
  denied: ReadonlySet<string>;
}): boolean {
  if (!args.rolesEnabled) return true;
  const role = args.role ?? null;
  if (!role) return true;
  if (role === "owner") return true;
  return !args.denied.has(`${role}:${args.module}`);
}

// ---------------------------------------------------------------------------
// Request-body parsing (PUT /api/retail/roles)
// ---------------------------------------------------------------------------

export function parseRolePermissionsBody(
  body: Record<string, unknown>,
): { permissions: RolePermissionRow[] } | { error: string } {
  if (!Array.isArray(body.permissions)) {
    return { error: "permissions must be an array" };
  }
  if (body.permissions.length > 500) {
    return { error: "The matrix cannot have more than 500 rows" };
  }
  const permissions: RolePermissionRow[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < body.permissions.length; i++) {
    const raw = body.permissions[i] as Record<string, unknown>;
    const label = `Row ${i + 1}`;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { error: `${label}: each row must be an object` };
    }
    const role = raw.role;
    if (typeof role !== "string" || !isRetailMatrixRole(role)) {
      return { error: `${label}: role must be a retail role` };
    }
    if (role === "owner") {
      return { error: `${label}: the owner always has full access and cannot be restricted` };
    }
    const module = raw.module;
    if (typeof module !== "string" || !isRetailModuleKey(module)) {
      return { error: `${label}: module is not a known retail module` };
    }
    if (typeof raw.allowed !== "boolean") {
      return { error: `${label}: allowed must be a boolean` };
    }
    const key = `${role}:${module}`;
    if (seen.has(key)) {
      return { error: `${label}: duplicate row for the same role and module` };
    }
    seen.add(key);
    permissions.push({ role, module, allowed: raw.allowed });
  }
  return { permissions };
}

