// Per-user permission ticks (owner Dec 9, 2026 "han bna do" —
// Nimbus copy 3/5: granular permissions).
//
// A user has a ROLE and, on top of it, their own permission ticks.
// The owner ticks/unticks per user in Users; every tick maps to a
// real server gate (lib/retail-permissions requirePermission) —
// there are no decorative ticks.
//
// SAFETY — nobody loses or gains access silently on deploy:
//   * A user with NO stored rows keeps exactly today's access:
//     their effective set is the LEGACY set for their role (what
//     the role gates allowed before this feature). The Users
//     screen shows those ticks as "role access, not changed yet".
//   * Saving ticks stores one row per permission (allowed true /
//     false), so an untick is explicit and a future new tick with
//     no row falls back to the legacy set instead of locking the
//     user out.
//   * A NEW user created from the Users screen starts from the
//     role PRESET (sensible starting ticks) which the owner can
//     change before saving. API callers that send no ticks keep
//     the old behaviour (legacy role access, no rows).
//   * The owner always has every tick and can never be restricted
//     or lock himself out. A supervisor can never grant a tick he
//     does not himself have, and only the owner can grant the
//     Settings tick. Branch lock is untouched and independent.
//
// Ceilings: some ticks stay with senior roles whatever is ticked
// (delete product / profit = owner + supervisor; users / branches
// / promotions = owner + supervisor; settings = owner, or a
// supervisor the owner explicitly ticked). The Users screen shows
// ceiling-locked ticks greyed with the reason, and the server
// refuses to store them for a role that cannot hold them.

import { allReports } from "@/lib/retail-reports-hub";

export const PERMISSION_GROUPS = [
  { key: "counter", label: "Counter" },
  { key: "stock", label: "Stock & Products" },
  { key: "reports", label: "Reports" },
  { key: "money", label: "Money" },
  { key: "admin", label: "Admin" },
] as const;

export type PermissionGroupKey = (typeof PERMISSION_GROUPS)[number]["key"];

export interface PermissionDef {
  key: string;
  group: PermissionGroupKey;
  label: string;
  meaning: string;
  /** Roles that may hold this tick at all (the ceiling). */
  roles: readonly string[];
  /** Roles that have it today with no stored rows (legacy access). */
  legacyRoles: readonly string[];
}

const COUNTER_ROLES = ["owner", "supervisor", "cashier", "salesman"] as const;
const SENIOR = ["owner", "supervisor"] as const;

const BASE_PERMISSIONS: readonly PermissionDef[] = [
  // Counter
  { key: "sell", group: "counter", label: "Make sales", meaning: "Open the counter and complete bills.", roles: COUNTER_ROLES, legacyRoles: ["owner", "supervisor", "cashier"] },
  { key: "discount", group: "counter", label: "Give discount", meaning: "Type a line or bill discount, coupon or loyalty points at the counter.", roles: COUNTER_ROLES, legacyRoles: ["owner", "supervisor", "cashier"] },
  { key: "price_change", group: "counter", label: "Change price at counter", meaning: "Type a different rate on a bill (including the wholesale typed price).", roles: COUNTER_ROLES, legacyRoles: ["owner", "supervisor", "cashier"] },
  { key: "hold_bills", group: "counter", label: "Hold & retrieve bills", meaning: "Park a bill and bring it back later.", roles: COUNTER_ROLES, legacyRoles: ["owner", "supervisor", "cashier"] },
  { key: "returns", group: "counter", label: "Take returns", meaning: "Process customer returns and refunds.", roles: COUNTER_ROLES, legacyRoles: ["owner", "supervisor", "cashier"] },
  { key: "void_bill", group: "counter", label: "Void a bill", meaning: "Cancel a completed bill.", roles: COUNTER_ROLES, legacyRoles: ["owner", "supervisor", "cashier"] },
  { key: "credit_sale", group: "counter", label: "Credit sale", meaning: "Sell on customer credit — unpaid or part-paid bills.", roles: COUNTER_ROLES, legacyRoles: ["owner", "supervisor", "cashier"] },
  // Printer settings (owner Dec 22): this PC's own printer —
  // counter logins hold it by default so a counter can set its
  // own POS-80; untick in Users to lock it. Shop-wide default
  // printer names stay owner-only (server gate).
  { key: "printer_settings", group: "counter", label: "Printer settings (this PC)", meaning: "Open Printers and set this computer's bill, label and A4 printers, slip design and test prints. Saved on this PC only.", roles: ["owner", "supervisor", "cashier", "salesman", "accountant"], legacyRoles: ["owner", "supervisor", "cashier"] },
  { key: "customers_manage", group: "counter", label: "Add customers", meaning: "Create customer records for bills and ledgers.", roles: ["owner", "supervisor", "cashier", "salesman", "accountant"], legacyRoles: ["owner", "supervisor", "cashier"] },
  // Stock & products
  { key: "stock_view", group: "stock", label: "See stock", meaning: "Open Stock and see quantities and movement.", roles: ["owner", "supervisor", "cashier", "salesman", "stock_keeper", "accountant", "purchaser", "karigar"], legacyRoles: ["owner", "supervisor"] },
  { key: "purchase", group: "stock", label: "Purchase / GRN", meaning: "Create and post purchases (GRN), purchase orders, purchase returns and suppliers.", roles: ["owner", "supervisor", "cashier", "stock_keeper", "purchaser"], legacyRoles: ["owner", "supervisor"] },
  { key: "stock_adjust", group: "stock", label: "Adjust stock", meaning: "Stock adjustments, counts, audit, opening stock and branch transfers.", roles: ["owner", "supervisor", "cashier", "stock_keeper"], legacyRoles: ["owner", "supervisor"] },
  { key: "products_manage", group: "stock", label: "Add / edit products", meaning: "Create and edit products, categories, prices and barcodes.", roles: ["owner", "supervisor", "cashier", "stock_keeper", "purchaser"], legacyRoles: ["owner", "supervisor"] },
  { key: "delete_product", group: "stock", label: "Delete product", meaning: "Permanently delete a product (old bills stay). Owner / Manager only.", roles: SENIOR, legacyRoles: SENIOR },
  { key: "labels", group: "stock", label: "Print labels", meaning: "Print price / barcode labels and use label templates.", roles: ["owner", "supervisor", "cashier", "salesman", "stock_keeper", "purchaser"], legacyRoles: ["owner", "supervisor"] },
  // Reports
  { key: "reports_view", group: "reports", label: "See reports", meaning: "Open Reports and the dashboard figures.", roles: ["owner", "supervisor", "cashier", "accountant"], legacyRoles: SENIOR },
  { key: "profit_view", group: "reports", label: "F6 cost / F8 profit", meaning: "See cost with F6 and profit with F8 at the counter, and profit reports. Counter gets it by default (owner Dec 21); untick to switch F6/F8 off.", roles: ["owner", "supervisor", "accountant", "cashier"], legacyRoles: ["owner", "supervisor", "cashier"] },
  // (Mix audit Dec 17, B1) Counter legacy export access removed:
  // a counter user with no report ticks could download every
  // report file. The owner may still tick Export for a counter
  // user in Users (roles ceiling unchanged), and each export kind
  // also needs its own screen tick (retail-export-permissions).
  { key: "export_data", group: "reports", label: "Export / download", meaning: "Download lists and reports as Excel / PDF / CSV.", roles: ["owner", "supervisor", "cashier", "accountant"], legacyRoles: ["owner", "supervisor"] },
  // Money
  { key: "day_close", group: "money", label: "Day close & cash session", meaning: "Open / close the cash session, count cash and close the day.", roles: ["owner", "supervisor", "cashier", "accountant"], legacyRoles: ["owner", "supervisor", "cashier"] },
  { key: "expenses", group: "money", label: "Expenses & Receiving", meaning: "See and add shop expenses, and add till Expense / Receiving at the counter (owner Dec 10: counter money in/out hits the drawer).", roles: ["owner", "supervisor", "cashier", "accountant"], legacyRoles: ["owner", "supervisor", "cashier", "accountant"] },
  { key: "supplier_payment", group: "money", label: "Pay supplier", meaning: "Record a payment to a supplier.", roles: ["owner", "supervisor", "cashier", "accountant", "purchaser"], legacyRoles: ["owner", "supervisor", "cashier"] },
  { key: "customer_receipt", group: "money", label: "Receive customer payment", meaning: "Record money received from a credit customer.", roles: ["owner", "supervisor", "cashier", "salesman", "accountant"], legacyRoles: ["owner", "supervisor", "cashier"] },
  { key: "banks_manage", group: "money", label: "Bank accounts", meaning: "Add / edit the shop bank accounts used for card and transfer payments.", roles: ["owner", "supervisor", "cashier", "accountant"], legacyRoles: ["owner", "supervisor"] },
  { key: "accounts_view", group: "money", label: "Accounts (journal)", meaning: "Open Accounts: the account transactions screen. Payments are recorded in Customer Ledger / Supplier Ledger. Owner / Manager only.", roles: SENIOR, legacyRoles: SENIOR },
  // Admin
  { key: "users_manage", group: "admin", label: "Manage users", meaning: "Add / edit users, salespersons and their permissions. Owner / Manager only.", roles: SENIOR, legacyRoles: SENIOR },
  { key: "settings_manage", group: "admin", label: "Change settings", meaning: "Change shop settings. Owner only, unless the owner ticks this for a manager.", roles: SENIOR, legacyRoles: ["owner"] },
  { key: "payroll_manage", group: "admin", label: "Payroll & HR", meaning: "Salaries, attendance, advances and payroll runs.", roles: ["owner", "supervisor", "accountant"], legacyRoles: ["owner", "supervisor", "accountant"] },
  { key: "branches_manage", group: "admin", label: "Manage branches", meaning: "Add / edit branches and departments. Changing a staff member's branch stays owner-only.", roles: SENIOR, legacyRoles: SENIOR },
  { key: "promotions_manage", group: "admin", label: "Promotions", meaning: "Create and edit discount schemes, coupons and product default discounts. Owner / Manager only.", roles: SENIOR, legacyRoles: SENIOR },
  // Sync connection popup (owner Dec 16, 2026): default OWNER only.
  // Counter / baaki roles see just the header Sync + Connected
  // badge, no popup and no Sync settings click. The owner may tick
  // this for any role in Users; only then does that user open the
  // popup. Registration itself stays live-owner-credential only on
  // the server, tick or no tick.
  { key: "sync_popup", group: "admin", label: "Sync connection popup", meaning: "Open the header Sync popup (connect / reconnect the main computer, Sync Now, auto-sync settings). Owner only by default — tick to give another role access.", roles: ["owner", "supervisor", "cashier", "salesman", "stock_keeper", "karigar", "accountant", "purchaser"], legacyRoles: ["owner"] },
  // Branch change (owner Dec 16, 2026): default OWNER only.
  // Counter bilkul nahi — a counter/staff user sees only their
  // own branch pill, no dropdown, and the server refuses any
  // other branch. Tick to give a role branch switching.
  { key: "branch_switch", group: "admin", label: "Change branch", meaning: "Switch between Branch 1, Branch 2 and All branches from the header. Owner only by default — tick to give another role access.", roles: ["owner", "supervisor", "salesman", "stock_keeper", "karigar", "accountant", "purchaser"], legacyRoles: ["owner"] },
] as const;


/** One tick per hub report (owner Dec 15: reports andar kn kn c
 *  reports access deni — fully breakdown). Legacy: supervisor +
 *  accountant (they had See reports) keep every report; cashier
 *  gets none until ticked, so Counter defaults are unchanged. */
export const REPORT_PERMISSION_KEYS: readonly string[] = allReports().map(
  (r) => `report:${r.id}`,
);
const REPORT_PERMISSIONS: readonly PermissionDef[] = allReports().map((r) => ({
  key: `report:${r.id}`,
  group: "reports" as const,
  label: r.title,
  meaning: r.title,
  roles: ["owner", "supervisor", "cashier", "accountant"],
  legacyRoles: ["owner", "supervisor", "accountant"],
}));
export const RETAIL_PERMISSIONS: readonly PermissionDef[] = [
  ...BASE_PERMISSIONS,
  ...REPORT_PERMISSIONS,
];

export type RetailPermissionKey = (typeof RETAIL_PERMISSIONS)[number]["key"];

// Permission breakdown by main tab (owner Dec 15, 2026): the
// access matrix columns are the sidebar tab names. Clicking a
// tab opens its inner options; each inner option is one of the
// permission ticks above, so the server gates stay exactly the
// same. Main tick ON (any inner ticked) = the tab shows in that
// user's sidebar with only the ticked inner work open; main tick
// OFF (no inner ticked) = the tab does not show at all. A tick
// can belong to more than one tab (e.g. See reports opens
// Reports, Sales and Dashboard) — the popup says so plainly.
export interface PermissionTab {
  key: string;
  label: string;
  href: string;
  inner: readonly string[];
  /** Ticks that actually show this tab in the sidebar (nav gate).
   *  Inner work ticks alone (e.g. discount on Sale And Return,
   *  labels on Stock) do not open the tab — main tick ON must
   *  match the sidebar exactly (matrix audit Dec 21, 2026).
   *  Defaults to inner when every inner tick opens the tab. */
  main?: readonly string[];
}

export const PERMISSION_TABS: readonly PermissionTab[] = [
  { key: "counter", label: "Sale And Return", href: "/retail/counter", inner: ["sell", "discount", "price_change", "hold_bills", "returns", "void_bill", "credit_sale"], main: ["sell"] },
  { key: "dashboard", label: "Retail Dashboard", href: "/retail/dashboard", inner: ["reports_view", "profit_view"], main: ["reports_view"] },
  { key: "shift-close", label: "Shift Close", href: "/retail/day-close", inner: ["day_close"] },
  { key: "day-close", label: "Day Close", href: "/retail/owner-day-close", inner: ["day_close"] },
  { key: "counter-history", label: "Counter History", href: "/retail/counter-history", inner: ["reports_view"] },
  { key: "reports", label: "Reports", href: "/retail/reports", inner: ["reports_view", ...REPORT_PERMISSION_KEYS, "profit_view", "export_data"], main: ["reports_view", ...REPORT_PERMISSION_KEYS] },
  { key: "promotion", label: "Promotion", href: "/retail/schemes", inner: ["promotions_manage"] },
  { key: "expenses", label: "Expenses", href: "/retail/expenses", inner: ["expenses"] },
  { key: "sales", label: "Sales", href: "/retail/sales", inner: ["reports_view", "export_data", "void_bill"], main: ["reports_view"] },
  { key: "top-selling", label: "Top Selling", href: "/retail/top-selling", inner: ["report:top-selling"] },
  { key: "other-income", label: "Other Income", href: "/retail/manual-profits", inner: ["reports_view", "profit_view", "report:manual-profits"], main: ["profit_view"] },
  { key: "account-transactions", label: "Account Transactions", href: "/retail/accounts/transactions", inner: ["accounts_view", "export_data"], main: ["accounts_view"] },
  { key: "customer", label: "Customer", href: "/retail/customers", inner: ["customers_manage"] },
  { key: "customer-ledger", label: "Customer Ledger", href: "/retail/credit", inner: ["customer_receipt", "credit_sale"] },
  { key: "supplier-vendor", label: "Supplier Ledger", href: "/retail/ledgers/suppliers", inner: ["supplier_payment", "purchase"] },
  { key: "head-office", label: "Head Office", href: "/retail/h-office", inner: ["reports_view"] },
  { key: "card-payments", label: "Card Payments", href: "/retail/card-payments", inner: ["accounts_view"] },
  { key: "supplier", label: "Supplier", href: "/retail/suppliers", inner: ["purchase", "supplier_payment"] },
  { key: "products", label: "Product Definition", href: "/retail/products", inner: ["products_manage", "delete_product", "labels", "stock_view"], main: ["products_manage", "delete_product"] },
  { key: "categories", label: "Categories", href: "/retail/categories", inner: ["products_manage"] },
  { key: "prices", label: "Product Price", href: "/retail/prices", inner: ["products_manage"] },
  { key: "branch-prices", label: "Branch Prices", href: "/retail/branch-prices", inner: ["products_manage"] },
  { key: "stock", label: "Stock", href: "/retail/stock", inner: ["stock_view", "stock_adjust", "labels", "export_data"], main: ["stock_view"] },
  { key: "grn", label: "Goods Received Note", href: "/retail/purchases", inner: ["purchase", "stock_view", "labels"], main: ["purchase"] },
  { key: "purchase-return", label: "Purchase Return", href: "/retail/purchase-returns", inner: ["purchase", "stock_view"], main: ["purchase"] },
  { key: "transfers", label: "Transfers", href: "/retail/transfers", inner: ["stock_view", "stock_adjust"] },
  { key: "payroll", label: "Payroll & HR", href: "/payroll", inner: ["payroll_manage"] },
  { key: "branches", label: "Branches", href: "/retail/branches", inner: ["branches_manage"] },
  { key: "departments", label: "Departments", href: "/retail/departments", inner: ["branches_manage"] },
  { key: "settings", label: "System Configuration", href: "/retail/settings", inner: ["settings_manage", "banks_manage", "branches_manage"], main: ["settings_manage"] },
  { key: "printers", label: "Printers", href: "/retail/printers", inner: ["printer_settings"] },
  { key: "users", label: "Users", href: "/retail/users", inner: ["users_manage"] },
  // Sync (owner Dec 16): its own matrix column so the tick is easy
  // to find; href is the Settings page that carries the Offline
  // Sync card. The tick opens the header popup — it does not by
  // itself open System Configuration (settings_manage does that).
  { key: "sync", label: "Sync", href: "/retail/settings", inner: ["sync_popup"] },
  // Branch change (owner Dec 16): own matrix column, default
  // owner only. The tick opens the header branch dropdown and
  // the server branch lock — it does not open Branches manage.
  { key: "branch-change", label: "Branch change", href: "/retail/branches", inner: ["branch_switch"] },
] as const;

/** Inner ticks of a tab that this user currently holds. */
export function tabTickedInner(tab: PermissionTab, ticks: readonly string[]): string[] {
  return tab.inner.filter((k) => ticks.includes(k));
}

/** Main tick state: ON when a tick that shows the tab in the
 *  sidebar is held (tab.main, default every inner tick). */
export function tabMainOn(tab: PermissionTab, ticks: readonly string[]): boolean {
  return (tab.main ?? tab.inner).some((k) => ticks.includes(k));
}

/** Will this tab show in the sidebar with these inner ticks? */
export function tabShowsInSidebar(
  tab: PermissionTab,
  innerTicks: readonly string[],
): boolean {
  return (tab.main ?? tab.inner).some((k) => innerTicks.includes(k));
}

/** Other tabs that share an inner tick (shown in the popup). */
export function tabsSharingTick(key: string, exceptTabKey: string): string[] {
  return PERMISSION_TABS.filter((t) => t.key !== exceptTabKey && t.inner.includes(key)).map(
    (t) => t.label,
  );
}

/**
 * Apply a tab popup save: replace only this tab's inner ticks in
 * the user's full tick set; every other tick stays untouched.
 */
export function applyTabTicks(
  currentTicks: readonly string[],
  tab: PermissionTab,
  nextInner: readonly string[],
): string[] {
  const kept = currentTicks.filter((k) => !tab.inner.includes(k));
  const added = tab.inner.filter((k) => nextInner.includes(k));
  return [...kept, ...added];
}

export const RETAIL_PERMISSION_KEYS = RETAIL_PERMISSIONS.map((p) => p.key);

export function isRetailPermissionKey(
  value: unknown,
): value is RetailPermissionKey {
  return (
    typeof value === "string" &&
    (RETAIL_PERMISSION_KEYS as readonly string[]).includes(value)
  );
}

export function permissionDef(key: string): PermissionDef | undefined {
  return RETAIL_PERMISSIONS.find((p) => p.key === key);
}

export function permissionLabel(key: string): string {
  return permissionDef(key)?.label ?? key;
}

/** Counter replaced Cashier (owner Dec 15); ceilings/legacy lists
 *  still key the counter seat as "cashier" internally. */
function seatRole(role: string | null | undefined): string | null {
  if (!role) return null;
  return role === "counter" ? "cashier" : role;
}

/** May this role hold this tick at all? */
export function roleCanHoldPermission(
  role: string | null | undefined,
  key: string,
): boolean {
  role = seatRole(role);
  if (!role) return false;
  if (role === "owner") return true;
  return permissionDef(key)?.roles.includes(role) ?? false;
}

/** Today's access with no stored rows: the legacy set for a role. */
export function legacyPermissionsForRole(
  role: string | null | undefined,
): string[] {
  role = seatRole(role);
  if (role === "owner") return [...RETAIL_PERMISSION_KEYS];
  if (!role) return [];
  return RETAIL_PERMISSIONS.filter((p) => p.legacyRoles.includes(role)).map(
    (p) => p.key,
  );
}

/** Sensible starting ticks when a NEW user is created with a role.
 *  The owner can tick/untick before saving; existing users are
 *  never moved onto a preset silently (they keep legacy access
 *  until their ticks are saved). */
export function presetPermissionsForRole(
  role: string | null | undefined,
): string[] {
  switch (seatRole(role)) {
    case "owner":
      return [...RETAIL_PERMISSION_KEYS];
    case "supervisor":
      return legacyPermissionsForRole("supervisor");
    case "cashier":
      return [
        "sell", "discount", "price_change", "hold_bills", "returns",
        "void_bill", "credit_sale", "customers_manage", "profit_view",
        "day_close", "expenses", "supplier_payment", "customer_receipt",
        // Own PC's printer (owner Dec 22) — counter sets its POS-80.
        "printer_settings",
      ];
    case "salesman":
      return [
        "sell", "hold_bills", "credit_sale", "customers_manage",
        "stock_view", "customer_receipt",
      ];
    case "stock_keeper":
      return ["stock_view", "stock_adjust", "labels"];
    case "accountant":
      return [
        "stock_view", "reports_view", "profit_view", "export_data",
        "day_close", "expenses", "supplier_payment", "customer_receipt",
        "banks_manage", "payroll_manage", ...REPORT_PERMISSION_KEYS,
      ];
    case "purchaser":
      return ["stock_view", "purchase", "products_manage", "labels"];
    case "karigar":
      return ["stock_view"];
    default:
      return [];
  }
}

export interface UserPermissionRow {
  permission: string;
  allowed: boolean;
}

/**
 * Effective ticks: a stored row decides; a permission with no row
 * falls back to the role's legacy access (so existing users keep
 * today's access and a future new tick never locks anyone out).
 * The owner always has everything. A tick the role cannot hold
 * (ceiling) never counts, even if a stale row says allowed.
 */
export function effectivePermissions(
  role: string | null | undefined,
  rows: readonly UserPermissionRow[],
): string[] {
  role = seatRole(role);
  if (role === "owner") return [...RETAIL_PERMISSION_KEYS];
  if (!role) return [];
  const stored = new Map(rows.map((r) => [r.permission, r.allowed]));
  const legacy = new Set(legacyPermissionsForRole(role));
  const effective = RETAIL_PERMISSIONS.filter((p) => {
    if (!p.roles.includes(role)) return false;
    const row = stored.get(p.key);
    return row !== undefined ? row : legacy.has(p.key);
  }).map((p) => p.key);
  // (Dec 15 audit) "See reports" ticked on its own must open the
  // reports in the same session — ticks are read fresh from the
  // DB on every request, but each report gate checks its own
  // report:* tick, so reports_view alone still 403'd. When no
  // individual report is ticked, reports_view grants them all;
  // once the owner ticks specific reports (the Dec 15 breakdown),
  // that narrower set wins exactly as ticked.
  // (Dec 21 audit) Explicit stored report rows win exactly:
  // ticking reports_view on the Dashboard tab must not silently
  // grant all 51 reports the owner left unticked in the matrix.
  if (
    effective.includes("reports_view") &&
    !effective.some((k) => k.startsWith("report:")) &&
    !rows.some((r) => r.permission.startsWith("report:"))
  ) {
    for (const key of REPORT_PERMISSION_KEYS) {
      if (roleCanHoldPermission(role, key) && !effective.includes(key)) {
        effective.push(key);
      }
    }
  }
  return effective;
}

export function hasEffectivePermission(
  role: string | null | undefined,
  rows: readonly UserPermissionRow[],
  key: string,
): boolean {
  return effectivePermissions(role, rows).includes(key);
}

/** May this user open the header Sync connection popup? (Owner
 *  Dec 16, 2026: default owner only; counter / baaki sirf header
 *  Sync + chota Connected badge, no popup/settings click. The
 *  owner ticks "Sync connection popup" in Users to give a role
 *  access.) Fail-closed: permissions not loaded yet (null) = no,
 *  except the owner, who always may. */
export function canOpenSyncPopup(
  role: string | null | undefined,
  permissions: ReadonlySet<string> | readonly string[] | null | undefined,
): boolean {
  if (role === "owner") return true;
  if (!permissions) return false;
  return Array.isArray(permissions)
    ? permissions.includes("sync_popup")
    : (permissions as ReadonlySet<string>).has("sync_popup");
}

/** May this user change branch? (Owner Dec 16, 2026: default
 *  owner only, counter bilkul nahi — audit Dec 18: counter
 *  never switches, tick or no tick; the cashier seat is the
 *  same counter seat. Tick "Change branch" in Users to give
 *  supervisor/admin roles access.) Fail-closed: permissions
 *  not loaded yet (null) = no, except the owner. Non-matrix
 *  roles (waiter/kitchen/…) never switch, tick or no tick. */
const BRANCH_SWITCH_ROLES = new Set([
  "supervisor", "salesman",
  "stock_keeper", "karigar", "accountant", "purchaser",
]);
export function canChangeBranch(
  role: string | null | undefined,
  permissions: ReadonlySet<string> | readonly string[] | null | undefined,
): boolean {
  if (role === "owner") return true;
  if (!role || !BRANCH_SWITCH_ROLES.has(role) || !permissions) return false;
  return Array.isArray(permissions)
    ? permissions.includes("branch_switch")
    : (permissions as ReadonlySet<string>).has("branch_switch");
}

/** Parse a ticks payload: an array of permission keys (the ticked
 *  ones). Returns the ticked set or a plain error. */
export function parsePermissionTicks(
  value: unknown,
): { ticks: string[] } | { error: string } {
  if (!Array.isArray(value)) {
    return { error: "permissions must be a list of permission keys" };
  }
  const ticks: string[] = [];
  for (const raw of value) {
    if (!isRetailPermissionKey(raw)) {
      return { error: `Unknown permission: ${String(raw)}` };
    }
    if (!ticks.includes(raw)) ticks.push(raw);
  }
  return { ticks };
}

/**
 * May `actor` save `ticks` for a user with `targetRole`?
 *  - the owner target is never restricted (ticks are refused);
 *  - a tick outside the target role's ceiling is refused;
 *  - a non-owner actor can never grant a tick he does not himself
 *    have (actorEffective), and only the owner can grant Settings.
 */
export function validatePermissionGrant(args: {
  actorRole: string | null | undefined;
  actorEffective: readonly string[];
  targetRole: string | null | undefined;
  ticks: readonly string[];
}): { error: string } | null {
  if (args.targetRole === "owner") {
    return {
      error: "The owner always has full access — owner permissions cannot be changed",
    };
  }
  for (const key of args.ticks) {
    if (!roleCanHoldPermission(args.targetRole, key)) {
      return {
        error: `${permissionLabel(key)} is not available for this role`,
      };
    }
    if (args.actorRole !== "owner") {
      if (key === "settings_manage") {
        return { error: "Only the owner can give the Settings permission" };
      }
      if (!args.actorEffective.includes(key)) {
        return {
          error: `You cannot give "${permissionLabel(key)}" — you do not have it yourself`,
        };
      }
    }
  }
  return null;
}

/** Which sensitive parts of a sale payload need which tick.
 *  Pure, so the counter rules are unit-pinned: a manual discount
 *  (bill / line / percent / coupon / loyalty / negative receipt
 *  adjustment) needs `discount`; a typed rate override needs
 *  `price_change`; credit tender / unpaid / part-paid / split
 *  credit leg needs `credit_sale`; return lines riding the bill
 *  need `returns`. Scheme discounts the shop set up do NOT need
 *  the discount tick — they are the shop's own offers. */
export function salePermissionNeeds(args: {
  discountPaisa: number;
  billDiscountPercent?: number | null;
  couponCode?: string | null;
  loyaltyRedeemPoints?: number | null;
  receiptAdjustmentPaisa?: number;
  items: readonly { discountPercent: number; unitPricePaisa: number | null }[];
  paymentMethod: string;
  paymentStatus: string;
  splitLegs?: readonly { method: string }[] | null;
  hasReturnLines: boolean;
}): string[] {
  const needs: string[] = ["sell"];
  if (
    args.discountPaisa > 0 ||
    (args.billDiscountPercent ?? 0) > 0 ||
    args.items.some((i) => i.discountPercent > 0) ||
    !!args.couponCode ||
    (args.loyaltyRedeemPoints ?? 0) > 0 ||
    (args.receiptAdjustmentPaisa ?? 0) < 0
  ) {
    needs.push("discount");
  }
  if (args.items.some((i) => i.unitPricePaisa !== null)) {
    needs.push("price_change");
  }
  if (
    args.paymentMethod === "credit" ||
    args.paymentStatus === "unpaid" ||
    args.paymentStatus === "partial" ||
    (args.splitLegs ?? []).some((l) => l.method === "credit")
  ) {
    needs.push("credit_sale");
  }
  if (args.hasReturnLines) needs.push("returns");
  return needs;
}
