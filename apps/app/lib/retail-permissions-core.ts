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

export const RETAIL_PERMISSIONS: readonly PermissionDef[] = [
  // Counter
  { key: "sell", group: "counter", label: "Make sales", meaning: "Open the counter and complete bills.", roles: COUNTER_ROLES, legacyRoles: ["owner", "supervisor", "cashier"] },
  { key: "discount", group: "counter", label: "Give discount", meaning: "Type a line or bill discount, coupon or loyalty points at the counter.", roles: COUNTER_ROLES, legacyRoles: ["owner", "supervisor", "cashier"] },
  { key: "price_change", group: "counter", label: "Change price at counter", meaning: "Type a different rate on a bill (including the wholesale typed price).", roles: COUNTER_ROLES, legacyRoles: ["owner", "supervisor", "cashier"] },
  { key: "hold_bills", group: "counter", label: "Hold & retrieve bills", meaning: "Park a bill and bring it back later.", roles: COUNTER_ROLES, legacyRoles: ["owner", "supervisor", "cashier"] },
  { key: "returns", group: "counter", label: "Take returns", meaning: "Process customer returns and refunds.", roles: COUNTER_ROLES, legacyRoles: ["owner", "supervisor", "cashier"] },
  { key: "void_bill", group: "counter", label: "Void a bill", meaning: "Cancel a completed bill.", roles: COUNTER_ROLES, legacyRoles: ["owner", "supervisor", "cashier"] },
  { key: "credit_sale", group: "counter", label: "Credit (udhaar) sale", meaning: "Sell on customer credit — unpaid or part-paid bills.", roles: COUNTER_ROLES, legacyRoles: ["owner", "supervisor", "cashier"] },
  { key: "customers_manage", group: "counter", label: "Add customers", meaning: "Create customer records for bills and ledgers.", roles: ["owner", "supervisor", "cashier", "salesman", "accountant"], legacyRoles: ["owner", "supervisor", "cashier"] },
  // Stock & products
  { key: "stock_view", group: "stock", label: "See stock", meaning: "Open Stock and see quantities and movement.", roles: ["owner", "supervisor", "cashier", "salesman", "stock_keeper", "accountant", "purchaser", "karigar"], legacyRoles: ["owner", "supervisor", "cashier"] },
  { key: "purchase", group: "stock", label: "Purchase / GRN", meaning: "Create and post purchases (GRN), purchase orders, purchase returns and suppliers.", roles: ["owner", "supervisor", "cashier", "stock_keeper", "purchaser"], legacyRoles: ["owner", "supervisor", "cashier"] },
  { key: "stock_adjust", group: "stock", label: "Adjust stock", meaning: "Stock adjustments, counts, audit, opening stock and branch transfers.", roles: ["owner", "supervisor", "cashier", "stock_keeper"], legacyRoles: ["owner", "supervisor"] },
  { key: "products_manage", group: "stock", label: "Add / edit products", meaning: "Create and edit products, categories, prices and barcodes.", roles: ["owner", "supervisor", "cashier", "stock_keeper", "purchaser"], legacyRoles: ["owner", "supervisor"] },
  { key: "delete_product", group: "stock", label: "Delete product", meaning: "Permanently delete a product (old bills stay). Owner / Manager only.", roles: SENIOR, legacyRoles: SENIOR },
  { key: "labels", group: "stock", label: "Print labels", meaning: "Print price / barcode labels and use label templates.", roles: ["owner", "supervisor", "cashier", "salesman", "stock_keeper", "purchaser"], legacyRoles: ["owner", "supervisor", "cashier"] },
  // Reports
  { key: "reports_view", group: "reports", label: "See reports", meaning: "Open Reports and the dashboard figures.", roles: ["owner", "supervisor", "cashier", "accountant"], legacyRoles: SENIOR },
  { key: "profit_view", group: "reports", label: "See profit", meaning: "Profit reports and bill margin (F8). Owner / Manager only.", roles: ["owner", "supervisor", "accountant"], legacyRoles: SENIOR },
  { key: "export_data", group: "reports", label: "Export / download", meaning: "Download lists and reports as Excel / PDF / CSV.", roles: ["owner", "supervisor", "cashier", "accountant"], legacyRoles: ["owner", "supervisor", "cashier"] },
  // Money
  { key: "day_close", group: "money", label: "Day close & cash session", meaning: "Open / close the cash session, count cash and close the day.", roles: ["owner", "supervisor", "cashier", "accountant"], legacyRoles: ["owner", "supervisor", "cashier"] },
  { key: "expenses", group: "money", label: "Expenses & Receiving", meaning: "See and add shop expenses, and add till Expense / Receiving at the counter (owner Dec 10: counter money in/out hits the drawer).", roles: ["owner", "supervisor", "cashier", "accountant"], legacyRoles: ["owner", "supervisor", "cashier", "accountant"] },
  { key: "supplier_payment", group: "money", label: "Pay supplier", meaning: "Record a payment to a supplier.", roles: ["owner", "supervisor", "cashier", "accountant", "purchaser"], legacyRoles: ["owner", "supervisor", "cashier"] },
  { key: "customer_receipt", group: "money", label: "Receive customer payment", meaning: "Record money received from a credit customer.", roles: ["owner", "supervisor", "cashier", "salesman", "accountant"], legacyRoles: ["owner", "supervisor", "cashier"] },
  { key: "banks_manage", group: "money", label: "Bank accounts", meaning: "Add / edit the shop bank accounts used for card and transfer payments.", roles: ["owner", "supervisor", "cashier", "accountant"], legacyRoles: ["owner", "supervisor", "cashier"] },
  { key: "accounts_view", group: "money", label: "Accounts (journal)", meaning: "Open Accounts: account transactions and account heads screens. Payments are recorded in the Customer / Supplier Ledgers. Owner / Manager only.", roles: SENIOR, legacyRoles: SENIOR },
  // Admin
  { key: "users_manage", group: "admin", label: "Manage users", meaning: "Add / edit users, salespersons and their permissions. Owner / Manager only.", roles: SENIOR, legacyRoles: SENIOR },
  { key: "settings_manage", group: "admin", label: "Change settings", meaning: "Change shop settings. Owner only, unless the owner ticks this for a manager.", roles: SENIOR, legacyRoles: ["owner"] },
  { key: "payroll_manage", group: "admin", label: "Payroll & HR", meaning: "Salaries, attendance, advances and payroll runs.", roles: ["owner", "supervisor", "accountant"], legacyRoles: ["owner", "supervisor", "accountant"] },
  { key: "branches_manage", group: "admin", label: "Manage branches", meaning: "Add / edit branches and departments. Changing a staff member's branch stays owner-only.", roles: SENIOR, legacyRoles: SENIOR },
  { key: "promotions_manage", group: "admin", label: "Promotions", meaning: "Create and edit discount schemes, coupons and product default discounts. Owner / Manager only.", roles: SENIOR, legacyRoles: SENIOR },
] as const;

export type RetailPermissionKey = (typeof RETAIL_PERMISSIONS)[number]["key"];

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

/** May this role hold this tick at all? */
export function roleCanHoldPermission(
  role: string | null | undefined,
  key: string,
): boolean {
  if (!role) return false;
  if (role === "owner") return true;
  return permissionDef(key)?.roles.includes(role) ?? false;
}

/** Today's access with no stored rows: the legacy set for a role. */
export function legacyPermissionsForRole(
  role: string | null | undefined,
): string[] {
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
  switch (role) {
    case "owner":
      return [...RETAIL_PERMISSION_KEYS];
    case "supervisor":
      return legacyPermissionsForRole("supervisor");
    case "cashier":
      return [
        "sell", "discount", "price_change", "hold_bills", "returns",
        "credit_sale", "customers_manage", "stock_view", "labels",
        "day_close", "expenses", "customer_receipt",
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
        "banks_manage", "payroll_manage",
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
  if (role === "owner") return [...RETAIL_PERMISSION_KEYS];
  if (!role) return [];
  const stored = new Map(rows.map((r) => [r.permission, r.allowed]));
  const legacy = new Set(legacyPermissionsForRole(role));
  return RETAIL_PERMISSIONS.filter((p) => {
    if (!p.roles.includes(role)) return false;
    const row = stored.get(p.key);
    return row !== undefined ? row : legacy.has(p.key);
  }).map((p) => p.key);
}

export function hasEffectivePermission(
  role: string | null | undefined,
  rows: readonly UserPermissionRow[],
  key: string,
): boolean {
  return effectivePermissions(role, rows).includes(key);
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
