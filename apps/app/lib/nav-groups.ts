/**
 * Sidebar nav groups (owner order, 25 Oct 2026: "left sidebar panel
 * ko b grouped mn pyara sa kr k organized krna h professional way
 * m"). Presentation ONLY — grouping never changes what renders:
 * role gates, feature gates, business-type gates and the allowlists
 * all run before this, in AppShell's navVisible. A group with no
 * visible entries renders nothing, so a role that sees only two
 * entries never sees an empty header.
 *
 * Within a group, entries keep their existing NAV order — no
 * reordering, no surprises. Group headers are plain text labels,
 * never links or buttons.
 *
 * "/my-salary" and "/my-attendance" are pre-registered here (Staff
 * group) even though their branches have not merged yet: when they
 * land, they render in the Staff group right after Staff Self
 * Orders, with no further change to this file.
 */
export type NavGroupId =
  | "general"
  | "sales"
  | "operations"
  | "inventory"
  | "staff"
  | "finance"
  | "setup";

export const NAV_GROUPS: readonly { id: NavGroupId; label: string }[] = [
  { id: "general", label: "General" },
  { id: "sales", label: "Sales" },
  { id: "operations", label: "Operations" },
  { id: "inventory", label: "Inventory" },
  { id: "staff", label: "Staff" },
  { id: "finance", label: "Finance" },
  { id: "setup", label: "Setup" },
];

const NAV_GROUP_IDS = new Set<string>(NAV_GROUPS.map((g) => g.id));

export const NAV_GROUP_BY_HREF: Readonly<Record<string, NavGroupId>> = {
  "/": "general",
  "/assistant": "general",
  "/retail/dashboard": "general",
  "/till": "sales",
  "/orders": "sales",
  "/reservations": "sales",
  "/reports": "sales",
  "/customers": "sales",
  "/loyalty": "sales",
  "/promotions": "sales",
  "/retail/counter": "sales",
  "/retail/day-close": "sales",
  "/retail/owner-day-close": "sales",
  // (DoE Train B) Reports hub + Schemes sit with the other sales
  // views, next to the restaurant Reports tab.
  "/retail/reports": "sales",
  "/retail/schemes": "sales",
  // Credit (khata) page: no sidebar entry of its own (owner
  // Dec 9, 2026 — Customer Ledger was listed twice); it groups
  // with Finance when it surfaces through Find.
  "/retail/credit": "finance",
  "/retail/expenses": "sales",
  "/retail/sales": "sales",
  "/retail/top-selling": "sales",
  "/retail/customers": "finance", // Dec 15: Customer beside Customer Ledger
  "/kds": "operations",
  "/waiter": "operations",
  "/rider": "operations",
  "/delivery": "operations",
  "/feedback": "operations",
  "/menu": "operations",
  "/inventory": "inventory",
  "/warehouse": "inventory",
  "/demands": "inventory",
  "/my-section": "inventory",
  "/retail/products": "inventory",
  // (155) Departments organise the catalog — inventory group.
  "/retail/departments": "inventory",
  "/retail/categories": "inventory",
  "/retail/prices": "inventory",
  "/retail/stock": "inventory",
  "/retail/purchases": "inventory",
  "/retail/purchase-returns": "inventory",
  "/retail/suppliers": "finance", // Dec 15: Supplier beside Supplier Ledger
  "/retail/transfers": "inventory",
  "/self-orders": "staff",
  "/payroll": "staff",
  "/staff": "staff",
  // (166, Phase 3 People/Shop) — the shift roster and karigar
  // performance are staff views, next to Staff and Payroll.
  "/staff/roster": "staff",
  "/bakery/performance": "staff",
  // Pre-registered for the incoming sibling branches (my-salary-tab,
  // my-attendance-tab): Staff group, after Staff Self Orders.
  "/my-salary": "staff",
  "/my-attendance": "staff",
  "/owner-dashboard": "finance",
  "/accounting": "finance",
  "/expenses": "finance",
  "/retail/manual-profits": "finance",
  // Account Transactions sits in Finance with Other Income
  // (owner Dec 13, 2026 — Account Heads tab removed).
  "/retail/accounts/transactions": "finance",
  // The two ledgers sit together in Finance (owner Dec 9, 2026:
  // Customer Ledger once, beside Supplier Ledger — they used to
  // fall back to General at the top, away from the money views).
  "/retail/ledgers/customers": "finance",
  "/retail/ledgers/suppliers": "finance",
  "/retail/h-office": "finance",
  "/settings": "setup",
  "/retail/settings": "setup",
  "/retail/printers": "setup",
  // (157) Branches are chain setup, next to Retail Settings.
  "/retail/branches": "setup",
  // Stock sub-views (7 Dec 2026, inner-tab search): plain
  // routes under /retail/stock — inventory group, like Stock.
  "/retail/stock/movement": "inventory",
  "/retail/stock/labels": "inventory",
  "/retail/stock/label-templates": "inventory",
  "/retail/stock/opening": "inventory",
  "/retail/stock/receive": "inventory",
  "/retail/stock/markdown": "inventory",
  "/retail/stock/matrix": "inventory",
  "/retail/stock/assembly": "inventory",
  "/retail/stock/posting": "inventory",
  "/retail/stock/purchase-counter": "inventory",
  "/retail/stock/recall": "inventory",
  "/retail/stock/rate-compare": "inventory",
};

/** Group an already-visible nav list (NAV order preserved inside
 * each group). Unmapped hrefs fall back to General — an entry is
 * never dropped by grouping. Empty groups are omitted. Inner
 * entries carry a query string (?tab= / ?report= / ?section=) —
 * the group lookup strips it, so a report hit groups with
 * Reports and a payroll tab with Payroll & HR. */
export function groupNavItems<T extends { href: string }>(
  items: readonly T[],
): { id: NavGroupId; label: string; items: T[] }[] {
  const byGroup = new Map<NavGroupId, T[]>();
  for (const item of items) {
    const path = item.href.split("?")[0];
    const group = NAV_GROUP_BY_HREF[path] ?? "general";
    const list = byGroup.get(group);
    if (list) list.push(item);
    else byGroup.set(group, [item]);
  }
  const out: { id: NavGroupId; label: string; items: T[] }[] = [];
  for (const g of NAV_GROUPS) {
    const list = byGroup.get(g.id);
    if (list && list.length > 0) out.push({ id: g.id, label: g.label, items: list });
  }
  return out;
}

/** Every registered group id is one of the declared groups (guard
 * against a typo in the map above). */
export function navGroupsAreValid(): boolean {
  return Object.values(NAV_GROUP_BY_HREF).every((g) => NAV_GROUP_IDS.has(g));
}

// ---------------------------------------------------------------------------
// Retail menu (owner order, 16 Dec 2026: "menu structure design
// live+offline same always — 13 groups, roz ka kaam upar, icon +
// expand arrow animation, AK red/gold, Reports ke andar chote
// groups collapsed, search, naam wohi, duplicate nahi").
//
// Retail tenants (business_type = retail — Alkareem live AND the
// offline app, same code) get exactly these 13 groups, daily work
// first. Item labels are untouched (AppShell NAV); grouping only
// decides which collapsible header an already-visible entry sits
// under. Every retail-visible href maps to exactly one group (a
// record, so duplicates are impossible); an unmapped href falls
// back to Dashboard instead of disappearing. Non-retail tenants
// keep the 7-group behaviour above, byte-identical.
// ---------------------------------------------------------------------------

export type RetailNavGroupId =
  | "daily"
  | "dashboard"
  | "sales"
  | "customer"
  | "supplier"
  | "products"
  | "stock"
  | "production"
  | "purchase"
  | "finance"
  | "reports"
  | "staff"
  | "setup"
  | "help";

export interface RetailNavGroup {
  id: RetailNavGroupId;
  label: string;
  /** Icon key — AppShell maps it to an icon component. */
  icon: string;
}

export const RETAIL_NAV_GROUPS: readonly RetailNavGroup[] = [
  { id: "daily", label: "Counter", icon: "till" },
  { id: "dashboard", label: "Dashboard", icon: "home" },
  { id: "sales", label: "Sales", icon: "banknote" },
  { id: "customer", label: "Customer", icon: "customers" },
  { id: "supplier", label: "Supplier", icon: "store" },
  { id: "products", label: "Products", icon: "products" },
  { id: "stock", label: "Stock", icon: "inventory" },
  { id: "purchase", label: "Purchase", icon: "orders" },
  { id: "finance", label: "Finance", icon: "accounting" },
  { id: "reports", label: "Reports", icon: "reports" },
  { id: "staff", label: "Staff", icon: "payroll" },
  { id: "setup", label: "Shop Setup", icon: "settings" },
  { id: "help", label: "Help", icon: "feedback" },
];

export const RETAIL_NAV_GROUP_BY_HREF: Readonly<
  Record<string, RetailNavGroupId>
> = {
  // Counter — roz ka kaam sab se upar (owner Dec 16: plain professional group names only).
  "/retail/counter": "daily",
  "/retail/day-close": "daily",
  "/retail/counter-history": "daily",
  "/retail/owner-day-close": "daily",
  // Dashboard
  "/": "dashboard",
  "/retail/dashboard": "dashboard",
  "/owner-dashboard": "dashboard",
  // Sales
  "/retail/sales": "sales",
  "/retail/top-selling": "sales",
  "/retail/schemes": "sales",
  // Customer (Customer beside Customer Ledger — Dec 15 rule kept)
  "/retail/customers": "customer",
  "/retail/credit": "customer",
  "/retail/credit/reminders": "customer",
  "/retail/ledgers/customers": "customer",
  // Supplier (Supplier beside Supplier Ledger — Dec 15 rule kept)
  "/retail/suppliers": "supplier",
  "/retail/ledgers/suppliers": "supplier",
  // Products
  "/retail/products": "products",
  "/retail/categories": "products",
  "/retail/prices": "products",
  "/retail/branch-prices": "products",
  "/retail/departments": "products",
  // Stock (+ its inner sub-views, search hits included)
  "/retail/stock": "stock",
  "/retail/transfers": "stock",
  "/retail/stock/movement": "stock",
  "/retail/stock/labels": "stock",
  "/retail/stock/label-templates": "stock",
  "/retail/stock/opening": "stock",
  "/retail/stock/receive": "stock",
  "/retail/stock/markdown": "stock",
  "/retail/stock/matrix": "stock",
  "/retail/stock/assembly": "stock",
  "/retail/stock/posting": "stock",
  "/retail/stock/purchase-counter": "stock",
  "/retail/stock/recall": "stock",
  "/retail/stock/rate-compare": "stock",
  "/retail/stock/grn-detail": "stock",
  // Purchase
  "/retail/purchases": "purchase",
  "/retail/purchase-returns": "purchase",
  "/retail/purchase-orders": "purchase",
  "/retail/purchase-suggestions": "purchase",
  // Finance
  "/retail/manual-profits": "finance",
  "/retail/accounts/transactions": "finance",
  "/retail/expenses": "finance",
  "/retail/expenses/add": "finance",
  "/retail/h-office": "finance",
  // Reports (chote groups is ke andar, collapsed — reports hub)
  "/retail/reports": "reports",
  // Staff
  "/payroll": "staff",
  "/my-salary": "staff",
  "/my-attendance": "staff",
  "/my-requests": "staff",
  "/staff": "staff",
  // Shop Setup
  "/retail/branches": "setup",
  "/retail/users": "setup",
  "/retail/roles": "setup",
  "/retail/settings": "setup",
  "/retail/printers": "setup",
  "/settings": "setup",
  // Help
  "/assistant": "help",
  "/feedback": "help",
  // Production (Demo Bakery, owner Dec 22, 2026) — every bakery
  // screen in one group. A retail tenant never renders these
  // hrefs (business-type allowlist), so the retail 13-group menu
  // is unchanged; the bakery menu below inserts the group.
  "/bakery/karkhana": "production",
  "/bakery/raw-materials": "production",
  "/bakery/production": "production",
  "/bakery/recipes": "production",
  "/bakery/sections": "production",
  "/bakery/demands": "production",
  "/bakery/my-section": "production",
  "/bakery/bake-plan": "production",
  "/bakery/cakes": "production",
  "/bakery/advance-orders": "production",
  "/bakery/deliveries": "production",
  "/bakery/leftovers": "production",
  "/bakery/performance": "production",
  "/bakery/settings": "production",
};

/** Groups open on first visit — NONE (owner Dec 16, 2026: "Menu
 * groups default close click submenu neeche"): every group starts
 * closed, clicking its header expands the submenu below it. The
 * active page's group auto-opens on navigation (AppShell), except
 * home/dashboard where the menu stays all-closed by default. */
export const RETAIL_NAV_DEFAULT_OPEN: readonly RetailNavGroupId[] = [];

/** localStorage slot for the retail group open/closed choices.
 * v2: the v1 slot carried the old first-three-open defaults on
 * devices that had toggled a group; a fresh slot makes the
 * all-closed default real after the update. */
export const RETAIL_NAV_GROUPS_STORAGE_KEY = "asantech.retail-nav-groups.v2";

const RETAIL_GROUP_IDS = new Set<string>(RETAIL_NAV_GROUPS.map((g) => g.id));

/** Parse the persisted open/closed map; junk resolves to {} (defaults). */
export function parseRetailNavGroupState(
  raw: string | null | undefined,
): Partial<Record<RetailNavGroupId, boolean>> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const out: Partial<Record<RetailNavGroupId, boolean>> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (RETAIL_GROUP_IDS.has(key) && typeof value === "boolean") {
        out[key as RetailNavGroupId] = value;
      }
    }
    // Accordion (owner Dec 22, 2026): dusra dropdown open karein
    // to pichla close ho — at most ONE group open. Older stored
    // state may carry several `true`s; keep only the first open
    // group in menu order so the sidebar never loads multi-open.
    let keptOpen = false;
    for (const group of RETAIL_NAV_GROUPS) {
      if (out[group.id] === true) {
        if (keptOpen) delete out[group.id];
        else keptOpen = true;
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** Accordion state after toggling one group (owner Dec 22,
 * 2026): opening a group closes every other group; closing the
 * open group leaves all closed. The active page's group is
 * re-opened alone on navigation (AppShell). */
export function accordionRetailNavGroupState(
  id: RetailNavGroupId,
  open: boolean,
): Partial<Record<RetailNavGroupId, boolean>> {
  return open ? {} : { [id]: true };
}

/** Is a retail group open? Stored choice wins; else the defaults. */
export function retailNavGroupOpen(
  state: Partial<Record<RetailNavGroupId, boolean>>,
  id: RetailNavGroupId,
): boolean {
  return state[id] ?? RETAIL_NAV_DEFAULT_OPEN.includes(id);
}

/** Which retail group an href belongs to (query stripped). */
export function retailNavGroupForHref(href: string): RetailNavGroupId {
  return RETAIL_NAV_GROUP_BY_HREF[href.split("?")[0]] ?? "dashboard";
}

/** Bakery menu (owner Dec 22, 2026): the retail 13 groups
 * same-to-same — Counter, Dashboard, Sales, Customer, Supplier,
 * Products, Stock — plus ONE Production group holding every
 * bakery screen, then Purchase, Finance, Reports, Staff, Shop
 * Setup, Help. Empty groups are omitted, so a role without
 * production access never sees an empty header. */
export const BAKERY_NAV_GROUPS: readonly RetailNavGroup[] = [
  ...RETAIL_NAV_GROUPS.slice(0, 7),
  { id: "production", label: "Production", icon: "production" },
  ...RETAIL_NAV_GROUPS.slice(7),
];

/** Group a bakery tenant's visible nav into the retail groups
 * plus Production (NAV order kept inside a group, empty groups
 * omitted, nothing dropped, nothing duplicated). */
export function groupBakeryNavItems<T extends { href: string }>(
  items: readonly T[],
): { id: RetailNavGroupId; label: string; icon: string; items: T[] }[] {
  const byGroup = new Map<RetailNavGroupId, T[]>();
  for (const item of items) {
    const group = retailNavGroupForHref(item.href);
    const list = byGroup.get(group);
    if (list) list.push(item);
    else byGroup.set(group, [item]);
  }
  const out: {
    id: RetailNavGroupId;
    label: string;
    icon: string;
    items: T[];
  }[] = [];
  for (const g of BAKERY_NAV_GROUPS) {
    const list = byGroup.get(g.id);
    if (list && list.length > 0) {
      out.push({ id: g.id, label: g.label, icon: g.icon, items: list });
    }
  }
  return out;
}

/** Group a retail tenant's visible nav into the 13 groups (NAV
 * order kept inside a group, empty groups omitted, nothing dropped,
 * nothing duplicated). */
export function groupRetailNavItems<T extends { href: string }>(
  items: readonly T[],
): { id: RetailNavGroupId; label: string; icon: string; items: T[] }[] {
  const byGroup = new Map<RetailNavGroupId, T[]>();
  for (const item of items) {
    const group = retailNavGroupForHref(item.href);
    const list = byGroup.get(group);
    if (list) list.push(item);
    else byGroup.set(group, [item]);
  }
  const out: {
    id: RetailNavGroupId;
    label: string;
    icon: string;
    items: T[];
  }[] = [];
  for (const g of RETAIL_NAV_GROUPS) {
    const list = byGroup.get(g.id);
    if (list && list.length > 0) {
      out.push({ id: g.id, label: g.label, icon: g.icon, items: list });
    }
  }
  return out;
}
