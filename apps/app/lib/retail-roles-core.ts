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
  { key: "day_close", label: "Shift Close", href: "/retail/day-close" },
  { key: "credit", label: "Customer Ledger", href: "/retail/credit" },
  { key: "expenses", label: "Expenses", href: "/retail/expenses" },
  { key: "sales", label: "Sales", href: "/retail/sales" },
  { key: "top_selling", label: "Top Selling", href: "/retail/top-selling" },
  { key: "manual_profits", label: "Other Income", href: "/retail/manual-profits" },
  { key: "accounts", label: "Accounts", href: "/retail/accounts/transactions" },
  { key: "ledgers", label: "Customer Ledger (A-03)", href: "/retail/ledgers/customers" },
  { key: "customers", label: "Customer", href: "/retail/customers" },
  { key: "suppliers", label: "Supplier", href: "/retail/suppliers" },
  { key: "products", label: "Product Definition", href: "/retail/products" },
  { key: "departments", label: "Departments", href: "/retail/departments" },
  { key: "branches", label: "Branches", href: "/retail/branches" },
  { key: "karkhana", label: "Production Dashboard", href: "/bakery/karkhana" },
  { key: "raw_materials", label: "Raw Materials", href: "/bakery/raw-materials" },
  { key: "production", label: "Production Orders", href: "/bakery/production" },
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
  // (164, Bakery P1 + Demo Bakery Dec 22, 2026) the remaining
  // bakery screens get their own matrix tick, English labels.
  { key: "bake_plan", label: "Bake Plan", href: "/bakery/bake-plan" },
  { key: "cakes", label: "Cakes", href: "/bakery/cakes" },
  { key: "deliveries", label: "Deliveries", href: "/bakery/deliveries" },
  { key: "leftovers", label: "Leftovers", href: "/bakery/leftovers" },
  { key: "bakery_performance", label: "Baker Performance", href: "/bakery/performance" },
  { key: "bakery_settings", label: "Bakery Settings", href: "/bakery/settings" },
  { key: "categories", label: "Categories", href: "/retail/categories" },
  { key: "prices", label: "Product Price", href: "/retail/prices" },
  { key: "branch_prices", label: "Branch Prices", href: "/retail/branch-prices" },
  { key: "stock", label: "Stock", href: "/retail/stock" },
  { key: "purchases", label: "Purchases", href: "/retail/purchases" },
  { key: "transfers", label: "Transfers", href: "/retail/transfers" },
  { key: "settings", label: "System Configuration", href: "/retail/settings" },
  { key: "roles", label: "Users", href: "/retail/users" },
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
  "counter",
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
  counter: "Counter",
  salesman: "Salesman",
  stock_keeper: "Stock Keeper",
  karigar: "Baker",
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

/** Owner Dec 15: counters hi cashier hain — the Cashier role is gone,
 *  replaced by Counter. Legacy stored "cashier" rows read as counter. */
export function normalizeRetailRole(
  role: string | null | undefined,
): string | null {
  if (!role) return null;
  return role === "cashier" ? "counter" : role;
}

// ---------------------------------------------------------------------------
// No-bakery sweep (owner order, Dec 7 2026: "cash and carry pr bakery
// ka kuch ni show krvana ... cash and carry pr sirf cash carry ka e
// ho") — which modules / roles a business type may see at all. The
// sidebar allowlist (lib/business-type.ts) already hides the bakery
// NAV entries for a retail tenant, but the Roles matrix, the Users
// role lists and the server-side creatable-roles list all render
// from RETAIL_MODULES / RETAIL_MATRIX_ROLES directly, so a retail
// owner still saw Karkhana / Production / Recipes / Advance Orders
// columns, a Karigar row, and a Karigar role to assign. These
// helpers are the single source for that filtering:
//   * retail           → retail modules only (no bakery keys, no
//                         departments; branches ONLY when the tenant's
//                         `multi_branch` feature is on — Dec 8 2026
//                         owner order: Cash & Carry runs Branch 1 /
//                         Branch 2, so Branches is a retail module
//                         for a multi-branch retail tenant; a plain
//                         single-branch retail tenant still sees no
//                         branches) and no karigar
//   * bakery           → everything except branches (single-shop)
//   * department_store → retail modules + departments + branches,
//                         no bakery keys, no karigar
//   * anything else / unresolved → the retail set (fail closed —
//     an unknown type can never gain a bakery module or role).
// A bakery tenant's view is byte-identical to before (all bakery
// modules + karigar stay).
// ---------------------------------------------------------------------------

/** Module keys that belong to the bakery (karkhana) family. */
export const BAKERY_MODULE_KEYS = [
  "karkhana",
  "raw_materials",
  "production",
  "recipes",
  "section_stock",
  "sections",
  "demands",
  "my_section",
  "advance_orders",
] as const;

/** Module keys that belong to the department-store family. */
export const DEPARTMENT_MODULE_KEYS = [
  "departments",
  "branches",
] as const;

/** The retail-family modules this business type may see.
 *  `opts.multiBranch` — pass the tenant's effective `multi_branch`
 *  feature (from /api/me) for retail: a multi-branch retail tenant
 *  sees the Branches module (Dec 8 2026 branch order); without it
 *  (or false) retail fails closed to no branches, as before.
 *  `opts.departments` — pass the tenant's effective `departments`
 *  feature (from /api/me) for retail: a retail tenant with the
 *  departments feature sees the Departments module (Dec 8 2026
 *  parent decision A — departments are a retail concept, not
 *  bakery); without it (or false) retail fails closed to no
 *  departments, as before. */
export function retailModulesForBusinessType(
  businessType: string | null | undefined,
  opts?: { multiBranch?: boolean; departments?: boolean },
): (typeof RETAIL_MODULES)[number][] {
  if (businessType === "bakery") {
    return RETAIL_MODULES.filter((m) => m.key !== "branches");
  }
  if (businessType === "department_store") {
    return RETAIL_MODULES.filter(
      (m) => !(BAKERY_MODULE_KEYS as readonly string[]).includes(m.key),
    );
  }
  // retail + anything unresolved: fail closed. Departments only
  // when the departments feature is effectively on (Dec 8 2026
  // parent decision A); branches only when multi_branch is
  // effectively on (Dec 8 2026 branch order).
  return RETAIL_MODULES.filter((m) => {
    if ((BAKERY_MODULE_KEYS as readonly string[]).includes(m.key)) return false;
    if (m.key === "departments" && !opts?.departments) return false;
    if (m.key === "branches" && !opts?.multiBranch) return false;
    return true;
  });
}

/** The retail-family roles this business type may use. The karigar
 *  exists only for a bakery (his whole world is the karkhana) — a
 *  retail or department-store tenant never sees, creates or assigns
 *  one. */
export function retailMatrixRolesForBusinessType(
  businessType: string | null | undefined,
): RetailMatrixRole[] {
  if (businessType === "bakery") return [...RETAIL_MATRIX_ROLES];
  return RETAIL_MATRIX_ROLES.filter((r) => r !== "karigar");
}

/** May this business type use this matrix role at all? Single-role
 *  counterpart of retailMatrixRolesForBusinessType, for the server
 *  routes (user create + role change) that must refuse a karigar
 *  for a non-bakery tenant even when called directly. */
export function isRetailMatrixRoleAllowedForBusinessType(
  role: string | null | undefined,
  businessType: string | null | undefined,
): boolean {
  if (!isRetailMatrixRole(role)) return false;
  if (role === "karigar") return businessType === "bakery";
  return true;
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
    if (row.allowed === false) denied.add(`${normalizeRetailRole(row.role)}:${row.module}`);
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
  const role = normalizeRetailRole(args.role);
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
    const role = normalizeRetailRole(typeof raw.role === "string" ? raw.role : null);
    if (!role || !isRetailMatrixRole(role)) {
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

