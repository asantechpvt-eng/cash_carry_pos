// Tenant business type (035, Retail POS C1; 042, Desi Restaurant
// Pack Phase 1; 144, Bakery + Department Store pack Phase B/D1) —
// the PRIMARY gate between the suites: restaurant, retail,
// desi_restaurant, bakery and department_store.
// Client-safe (type-only import): the tenant AppShell, the platform
// UI and the server-side feature enforcement all share this logic.
//
// Why a gate AHEAD of the feature switches: tenant_features rows
// are absence-means-enabled (013) — no row means ON. Neither retail
// nor the desi pack can be gated by its feature keys alone, because
// every tenant outside that family has no rows for its keys and
// would read every module in the family as enabled.
// So the effective feature set is computed in two steps:
//   1. this gate — business_type decides which module FAMILIES can
//      exist for the tenant at all;
//   2. the per-tenant feature rows — switch modules within the
//      families the gate allowed.
// The five-type rule (035/042/144; retail multi_branch Dec 8, 2026):
//   * retail          → restaurant-only keys OFF + desi keys OFF
//                       + bakery keys OFF + `departments` OFF;
//                       `multi_branch` passes through (owner order:
//                       Cash & Carry runs two branches)
//   * bakery          → restaurant-only keys OFF + desi keys OFF
//                       + multi_branch OFF (the retail family
//                       passes through — a bakery IS the retail
//                       engine — plus its own karkhana/advance keys
//                       AND departments: spec §7 Q8 locks departments
//                       ON for bakery too — Bread / Cakes / Rusk /
//                       Biscuits — so only the chain key stays off)
//   * department_store→ restaurant-only keys OFF + desi keys OFF
//                       + bakery keys OFF (retail family + departments
//                       + multi_branch pass through)
//   * restaurant      → retail keys OFF + desi keys OFF + bakery
//                       keys OFF + department keys OFF
//   * desi_restaurant → retail keys OFF + bakery keys OFF +
//                       department keys OFF; restaurant-core and the
//                       desi pack pass through to their stored rows
//                       (a desi tenant IS a restaurant at its core,
//                       plus the desi pack — never retail, never
//                       bakery, never a chain).
// Unknown / missing business types resolve to "restaurant" (the
// database default), so a malformed value can only ever hide
// retail, desi, bakery and department_store, never leak them into
// a plain restaurant.

import type { FeatureKey, FeatureSet } from "@/lib/feature-keys";

export const BUSINESS_TYPES = [
  "restaurant",
  "retail",
  "desi_restaurant",
  "bakery",
  "department_store",
] as const;

export type BusinessType = (typeof BUSINESS_TYPES)[number];

export const BUSINESS_TYPE_LABELS: Record<BusinessType, string> = {
  restaurant: "Restaurant",
  retail: "Retail",
  desi_restaurant: "Desi Restaurant",
  bakery: "Bakery",
  department_store: "Department Store",
};

export function isBusinessType(value: unknown): value is BusinessType {
  return (
    typeof value === "string" &&
    (BUSINESS_TYPES as readonly string[]).includes(value)
  );
}

/** Coerce an unknown value to a business type; anything unknown is
 *  a restaurant (the pre-retail default — fail toward NO retail and
 *  NO desi: a bogus value can never become desi_restaurant by
 *  accident). */
export function coerceBusinessType(value: unknown): BusinessType {
  return isBusinessType(value) ? value : "restaurant";
}

/** Resolve a business type for NAV purposes: unknown stays null.
 *  Coercing unknown to "restaurant" in the shell was the counter
 *  sidebar leakage (owner Dec 18, 2026): a counter whose /api/me
 *  had not answered (or whose boot cache predated the field)
 *  rendered the restaurant core — GENERAL Home, SALES POS Till /
 *  Orders, OPERATIONS Menu, STAFF Roster / Karigar Performance.
 *  Unknown must fail closed (skeleton), never guess a suite. */
export function resolveBusinessTypeOrNull(
  value: unknown,
): BusinessType | null {
  return isBusinessType(value) ? value : null;
}

/** Restaurant/bakery nav a retail COUNTER login must never see,
 *  whatever the tenant type, ticks or cache say (owner Dec 18,
 *  2026 urgent client complaint: Roster / Karigar / restaurant
 *  menu mixed into the counter sidebar). Permanent removal —
 *  the shell checks this before every other gate. */
export const COUNTER_FORBIDDEN_NAV_HREFS: ReadonlySet<string> = new Set([
  "/till",
  "/orders",
  "/menu",
  "/kds",
  "/waiter",
  "/rider",
  "/delivery",
  "/reservations",
  "/self-orders",
  "/staff/roster",
  "/bakery/performance",
  "/bakery/bake-plan",
  "/bakery/cakes",
  "/bakery/deliveries",
  "/bakery/leftovers",
  "/bakery/settings",
  "/bakery/karkhana",
  "/bakery/raw-materials",
  "/bakery/production",
  "/bakery/recipes",
  "/bakery/sections",
  "/bakery/demands",
  "/bakery/my-section",
  "/bakery/advance-orders",
  "/demands",
  "/my-section",
  "/warehouse",
  "/inventory",
]);

/** Feature keys that belong to the retail pack (035). */
export const RETAIL_FEATURE_KEYS = [
  "retail_counter",
  "retail_catalog",
  "udhaar",
  "wholesale",
] as const satisfies readonly FeatureKey[];

/** Feature keys that only make sense for a restaurant — a retail
 *  tenant never sees these modules, whatever its rows say. */
export const RESTAURANT_ONLY_FEATURE_KEYS = [
  "kds",
  "waiter",
  "rider",
  "reservations",
  // Inventory (audit fix, Oct 2026): the restaurant Inventory
  // module — ingredients, recipes, production, counts over the
  // recipe-stock ledger — is a restaurant surface. Retail stock is
  // products + batches behind the retail keys (/api/retail/*), so
  // the gate forces "inventory" off for a retail tenant: every
  // /api/inventory route's requireFeature("inventory") and the
  // /inventory page then refuse a retail session instead of
  // rendering an empty restaurant module (audit H-2: the route
  // itself was not tenant-gated). ONE read stays shared by design:
  // GET /api/inventory/suppliers — suppliers are tenant master
  // data and the retail GRN wizard reads the list; that carve-out
  // lives in the route's gate (lib/inventory-extras.ts
  // suppliersReadGate), not here.
  "inventory",
  // Staff Self Orders (052): the queue lives on the restaurant tills
  // and its dues settle through restaurant payroll — a retail tenant
  // (whose counter has no cashier-confirmation flow) never gets it.
  "staff_self_orders",
] as const satisfies readonly FeatureKey[];

/** Feature keys that belong to the Desi Restaurant pack (042).
 *  They only ever take effect for a desi_restaurant tenant — see
 *  the gate below. */
export const DESI_FEATURE_KEYS = [
  "desi_kitchen_sections",
  "desi_signature",
  "desi_till_layout",
  "desi_special_orders",
  "desi_buffet",
  "desi_section_inventory",
] as const satisfies readonly FeatureKey[];

/** Desi keys that are registered-only in Phase 1 (no module yet):
 *  seeded OFF for desi tenants so the stored state matches the
 *  Phase 1 reality until Phase 2 ships the modules. The implemented
 *  desi keys (desi_kitchen_sections, desi_signature and
 *  desi_till_layout) are NOT in this list — for desi tenants they
 *  stay absence-means-enabled like other modules. */
export const DESI_PHASE2_OFF_KEYS = [
  "desi_special_orders",
  "desi_buffet",
] as const satisfies readonly FeatureKey[];

export function isRetailFeatureKey(key: FeatureKey): boolean {
  return (RETAIL_FEATURE_KEYS as readonly string[]).includes(key);
}

/** Feature keys that belong to the Bakery pack (154). They only
 *  ever take effect for a bakery tenant — see the gate below. The
 *  karkhana module itself ships in D4 and advance orders in D5;
 *  the keys + gate land in D1 so nothing can leak early. */
export const BAKERY_FEATURE_KEYS = [
  "bakery_karkhana",
  "bakery_advance_orders",
] as const satisfies readonly FeatureKey[];

/** Feature keys that belong to the Department Store pack (154).
 *  `departments` takes effect for bakery AND department_store
 *  (spec §7 Q8 — the owner's locked decision; the D1 gate row that
 *  forced the whole family OFF for bakery was a deviation,
 *  corrected in D2); `multi_branch` takes effect for
 *  department_store AND retail (Dec 8, 2026 — owner order: Cash &
 *  Carry runs two branches; `departments` still stays OFF for
 *  retail) — a bakery is single-shop, so the chain key stays OFF
 *  there. */
export const DEPARTMENT_FEATURE_KEYS = [
  "departments",
  "multi_branch",
] as const satisfies readonly FeatureKey[];

/** The chain-only subset of the department keys: everything a
 *  single-shop bakery must never get, even though it shares the
 *  departments module with the chain. */
export const DEPARTMENT_CHAIN_ONLY_KEYS = [
  "multi_branch",
] as const satisfies readonly FeatureKey[];

/** The non-chain subset of the department keys: just
 *  `departments` (the organisation dimension a single shop
 *  shares with the chain). Dec 7 + Dec 8, 2026 (parent
 *  decision A): `departments` passes the retail gate, so it is
 *  NO LONGER seeded OFF for retail tenants — see
 *  offRowsForBusinessType. Kept as a named subset for the
 *  families that still force it off (restaurant, desi). */
export const DEPARTMENT_NON_CHAIN_KEYS = [
  "departments",
] as const satisfies readonly FeatureKey[];

/** The retail-engine family (154): retail, bakery and
 *  department_store all run the SAME retail engine (counter,
 *  catalog, stock/GRN, FEFO, credit, transfers, schemes, loyalty,
 *  day-close, dashboard, exports). A bakery is that engine plus
 *  its karkhana; a department store is that engine plus
 *  departments and branches. */
export const RETAIL_FAMILY_BUSINESS_TYPES = [
  "retail",
  "bakery",
  "department_store",
] as const satisfies readonly BusinessType[];

export function isRetailFamilyBusinessType(
  value: unknown,
): value is (typeof RETAIL_FAMILY_BUSINESS_TYPES)[number] {
  return (
    typeof value === "string" &&
    (RETAIL_FAMILY_BUSINESS_TYPES as readonly string[]).includes(value)
  );
}

export function isBakeryFeatureKey(key: FeatureKey): boolean {
  return (BAKERY_FEATURE_KEYS as readonly string[]).includes(key);
}

export function isDepartmentFeatureKey(key: FeatureKey): boolean {
  return (DEPARTMENT_FEATURE_KEYS as readonly string[]).includes(key);
}

export function isRestaurantOnlyFeatureKey(key: FeatureKey): boolean {
  return (RESTAURANT_ONLY_FEATURE_KEYS as readonly string[]).includes(key);
}

export function isDesiFeatureKey(key: FeatureKey): boolean {
  return (DESI_FEATURE_KEYS as readonly string[]).includes(key);
}

/**
 * Apply the business-type gate to an effective feature set:
 *   * retail          → restaurant-only keys OFF + desi keys OFF
 *                       + bakery keys OFF; `departments` AND
 *                       `multi_branch` both pass through
 *                       (departments Dec 7, 2026 — owner order:
 *                       department-wise reports, Nimbus parity;
 *                       multi_branch Dec 8, 2026 — owner order:
 *                       Cash & Carry runs two branches; the shop
 *                       type stays `retail`; the stored
 *                       tenant_features rows decide)
 *   * bakery          → restaurant-only keys OFF + desi keys OFF
 *                       + multi_branch OFF; retail family, the
 *                       bakery keys AND departments pass through
 *                       (spec §7 Q8 — departments is ON for bakery
 *                       too; only the chain key is forced off)
 *   * department_store→ restaurant-only keys OFF + desi keys OFF
 *                       + bakery keys OFF; retail family and the
 *                       department keys pass through
 *   * restaurant      → retail keys OFF + desi keys OFF + bakery
 *                       keys OFF + department keys OFF
 *   * desi_restaurant → retail keys OFF + bakery keys OFF +
 *                       department keys OFF; everything else
 *                       (including the desi keys and the
 *                       restaurant-only keys, which are part of a
 *                       desi tenant's restaurant core) passes
 *                       through untouched.
 * All keys the gate allows pass through untouched (their
 * tenant_features rows decide).
 */
export function applyBusinessTypeGate(
  features: FeatureSet,
  businessType: BusinessType,
): FeatureSet {
  const gated = { ...features };
  if (businessType === "retail") {
    for (const key of RESTAURANT_ONLY_FEATURE_KEYS) gated[key] = false;
    for (const key of DESI_FEATURE_KEYS) gated[key] = false;
    for (const key of BAKERY_FEATURE_KEYS) gated[key] = false;
    // Dec 7 + Dec 8, 2026 (owner orders: department-wise reports,
    // Nimbus parity; Cash & Carry runs two branches): neither
    // department key is forced off for a retail tenant —
    // `departments` AND `multi_branch` both pass through (the
    // stored tenant_features rows decide; absence-means-enabled,
    // so a tenant with no row has both ON).
  } else if (businessType === "bakery") {
    for (const key of RESTAURANT_ONLY_FEATURE_KEYS) gated[key] = false;
    for (const key of DESI_FEATURE_KEYS) gated[key] = false;
    // D2 correction (spec §7 Q8): only the CHAIN key is forced off
    // for a bakery — departments passes through, so a bakery runs
    // Bread / Cakes / Rusk / Biscuits like a department store does.
    for (const key of DEPARTMENT_CHAIN_ONLY_KEYS) gated[key] = false;
  } else if (businessType === "department_store") {
    for (const key of RESTAURANT_ONLY_FEATURE_KEYS) gated[key] = false;
    for (const key of DESI_FEATURE_KEYS) gated[key] = false;
    for (const key of BAKERY_FEATURE_KEYS) gated[key] = false;
  } else if (businessType === "desi_restaurant") {
    for (const key of RETAIL_FEATURE_KEYS) gated[key] = false;
    for (const key of BAKERY_FEATURE_KEYS) gated[key] = false;
    for (const key of DEPARTMENT_FEATURE_KEYS) gated[key] = false;
  } else {
    // restaurant
    for (const key of RETAIL_FEATURE_KEYS) gated[key] = false;
    for (const key of DESI_FEATURE_KEYS) gated[key] = false;
    for (const key of BAKERY_FEATURE_KEYS) gated[key] = false;
    for (const key of DEPARTMENT_FEATURE_KEYS) gated[key] = false;
  }
  return gated;
}

/** One key's state under the gate (the single-key counterpart of
 *  applyBusinessTypeGate, for featureEnabled* reads). */
export function gateFeatureKey(
  key: FeatureKey,
  enabled: boolean,
  businessType: BusinessType,
): boolean {
  if (businessType === "retail") {
    if (isRestaurantOnlyFeatureKey(key)) return false;
    if (isDesiFeatureKey(key)) return false;
    if (isBakeryFeatureKey(key)) return false;
    // Dec 7 + Dec 8, 2026 (owner orders: department-wise reports,
    // Nimbus parity; Cash & Carry runs two branches): neither
    // department key is forced off for a retail tenant —
    // `departments` AND `multi_branch` both pass through (the
    // stored row decides; absence-means-enabled).
    return enabled;
  }
  if (businessType === "bakery") {
    if (isRestaurantOnlyFeatureKey(key)) return false;
    if (isDesiFeatureKey(key)) return false;
    // D2 correction (spec §7 Q8): only multi_branch is forced off
    // for a bakery — departments passes through.
    if (
      (DEPARTMENT_CHAIN_ONLY_KEYS as readonly string[]).includes(key)
    )
      return false;
    return enabled;
  }
  if (businessType === "department_store") {
    if (isRestaurantOnlyFeatureKey(key)) return false;
    if (isDesiFeatureKey(key)) return false;
    if (isBakeryFeatureKey(key)) return false;
    return enabled;
  }
  if (businessType === "desi_restaurant") {
    if (isRetailFeatureKey(key)) return false;
    if (isBakeryFeatureKey(key)) return false;
    if (isDepartmentFeatureKey(key)) return false;
    return enabled;
  }
  // restaurant
  if (isRetailFeatureKey(key)) return false;
  if (isDesiFeatureKey(key)) return false;
  if (isBakeryFeatureKey(key)) return false;
  if (isDepartmentFeatureKey(key)) return false;
  return enabled;
}

/**
 * Restaurant-suite API families (staging regression fix, Oct 2026).
 *
 * The feature-key gate above only covers families that HAVE a key
 * (kds / waiter / rider / reservations). The rest of the restaurant
 * suite — the always-on restaurant core (menu, till, orders) and the
 * sub-concepts hanging off shared families (branch floors/tables,
 * delivery zones, the rider user list) — had no key and therefore no
 * business-type check at all: a retail session could call
 * GET /api/menu/items and get a 200 (RLS still confined the rows to
 * its own tenant, so nothing leaked — but the owner's no-mixing
 * standard is that the other suite's endpoints refuse with 403, not
 * merely return empty). The route-level counterpart is
 * requireRestaurantTenant in lib/api.ts, applied at the top of every
 * handler in the families classified here.
 *
 * GATED (restaurant-only — a retail tenant's session gets 403):
 *   /api/menu/**          the restaurant menu (items, categories,
 *                         addon groups, deals, discount rules,
 *                         import, photo suggest) — retail's catalog
 *                         is /api/retail/products.
 *   /api/kds/**           kitchen display (also feature-gated).
 *   /api/waiter/**        waiter tables/orders (also feature-gated).
 *   /api/rider/**         rider orders/assignments (also gated).
 *   /api/delivery/**      delivery board/settlements (rider family).
 *   /api/reservations/**  the reservation book (also feature-gated).
 *   /api/till/**          the restaurant till (orders, sessions,
 *                         offline sync) — retail sells through
 *                         /api/retail/counter + /api/retail/sales.
 *   /api/orders/**        restaurant order board/history/actions —
 *                         retail sales live in /api/retail/sales.
 *   /api/branches/[id]/floors/**, /api/branches/[id]/tables/**
 *                         dining floors & tables (waiter concepts).
 *   /api/settings/delivery-zones/**  delivery zones (delivery family).
 *   /api/users/riders     the rider user list (rider family).
 *
 * SHARED (never gated — a retail tenant legitimately uses them):
 *   auth/session + /api/me, /api/notifications/**, /api/ai/** (the
 *   assistant + Asan), /api/feedback/**, /api/platform/**,
 *   /api/media/**, /api/onboarding/** — platform plumbing.
 *   /api/customers/**     the shared customer core — retail credit
 *                         rides on the same customers table.
 *   /api/branches (core)  branch list/management — the retail GRN
 *                         and transfers screens read /api/branches.
 *   /api/inventory/**     gated by the "inventory" FEATURE key,
 *                         which the business-type gate above forces
 *                         OFF for retail (it is in
 *                         RESTAURANT_ONLY_FEATURE_KEYS): the
 *                         restaurant Inventory module's routes all
 *                         refuse a retail session through their
 *                         existing requireFeature("inventory").
 *                         The ONE shared read is
 *                         GET /api/inventory/suppliers — suppliers
 *                         are tenant master data and the retail GRN
 *                         wizard reads the list (suppliersReadGate
 *                         in lib/inventory-extras.ts carves out
 *                         exactly that read; supplier writes stay
 *                         inventory-gated).
 *   /api/accounting/**, /api/payroll/**, /api/reports/**,
 *   /api/loyalty/**, /api/promotions/**, /api/owner-dashboard,
 *   /api/settings/** (rest), /api/users/staff — shared feature
 *   modules: the retail sidebar exposes them behind the same
 *   feature switches, so they follow the feature dimension, not
 *   the business-type dimension.
 *   /api/storefront/**    public, slug-addressed customer surface —
 *                         no tenant session exists to gate on; a
 *                         retail tenant's storefront stays disabled
 *                         in its settings, so nothing is served.
 */
export const RESTAURANT_SUITE_API_PREFIXES = [
  "/api/menu/",
  "/api/kds/",
  "/api/waiter/",
  "/api/rider/",
  "/api/delivery/",
  "/api/reservations/",
  "/api/till/",
  "/api/orders/",
] as const;

/** Restaurant-suite sub-paths that hang off otherwise-shared
 *  families (exact path or anything beneath it). */
export const RESTAURANT_SUITE_API_SUBPATHS = [
  "/api/users/riders",
  "/api/settings/delivery-zones",
] as const;

/** Is this API pathname part of the restaurant suite (and therefore
 *  closed to retail tenants)? Pure classifier — the registry the
 *  route-level gate and its tests both pin. */
export function isRestaurantSuiteApiPath(pathname: string): boolean {
  const p =
    pathname.length > 1 && pathname.endsWith("/")
      ? pathname.slice(0, -1)
      : pathname;
  for (const prefix of RESTAURANT_SUITE_API_PREFIXES) {
    if (p === prefix.slice(0, -1) || p.startsWith(prefix)) return true;
  }
  for (const sub of RESTAURANT_SUITE_API_SUBPATHS) {
    if (p === sub || p.startsWith(`${sub}/`)) return true;
  }
  // Dining floors/tables beneath a branch: /api/branches/<id>/floors|tables…
  const seg = p.split("/");
  if (
    seg[1] === "api" &&
    seg[2] === "branches" &&
    seg.length >= 5 &&
    (seg[4] === "floors" || seg[4] === "tables")
  ) {
    return true;
  }
  return false;
}

/** May this business type use the restaurant suite at all? A
 *  restaurant may, and so may a desi_restaurant (042) — a desi
 *  tenant is a restaurant at its core, with the desi pack on top.
 *  The whole retail family is refused — retail, bakery and
 *  department_store (154) all run the retail engine, never the
 *  restaurant suite. The decision requireRestaurantTenant enforces. */
export function restaurantSuiteAllowed(businessType: BusinessType): boolean {
  return businessType === "restaurant" || businessType === "desi_restaurant";
}

/**
 * Restaurant-suite NAV hrefs — the sidebar counterpart of
 * RESTAURANT_SUITE_API_PREFIXES above. AppShell renders both suites
 * from one NAV list and hides these entries for a retail tenant
 * (its business-type gate runs ahead of roles and feature
 * switches). The feature-keyed families (kds / waiter / rider /
 * reservations) were nav-gated from the start (035); the always-on
 * restaurant core — /till, /orders, /menu — was NOT, so a retail
 * sidebar still rendered POS Till, Orders and Menu even though
 * their APIs already refused a retail session with 403 (owner
 * screenshot, Oct 2026). This list is the single source the shell
 * and its tests both pin, and it mirrors the API classification
 * exactly. Shared modules (/reports, /inventory, /customers, …)
 * are deliberately absent — like their APIs, they follow the
 * feature dimension, not the business-type dimension.
 */
export const RESTAURANT_SUITE_NAV_HREFS = [
  "/menu",
  "/kds",
  "/waiter",
  "/rider",
  "/delivery",
  "/reservations",
  "/till",
  "/orders",
] as const;

/** Is this sidebar href part of the restaurant suite (and
 *  therefore never rendered for a retail tenant)? Exact match —
 *  nav hrefs are the canonical top-level paths in the NAV list. */
export function isRestaurantSuiteNavHref(href: string): boolean {
  return (RESTAURANT_SUITE_NAV_HREFS as readonly string[]).includes(href);
}

/**
 * The retail sidebar ALLOWLIST (owner's full-separation rule,
 * Oct 2026: the two suites must never mix inside each other).
 *
 * The denylist above was not enough: it named the restaurant
 * families known at the time, while every shared module (Reports,
 * Customers, Accounting, Inventory, Payroll, Owner Dashboard, the
 * generic Settings page…) still rendered in a retail sidebar —
 * a restaurant POS with retail bits on, not the dedicated retail
 * product the owner requires. So the retail rule is inverted to
 * an allowlist, FAIL-CLOSED: for a retail tenant the sidebar
 * renders ONLY these hrefs, and any entry not listed — including
 * modules added in the future — stays hidden by default. The
 * restaurant rule is the mirror image it always was: retail
 * entries never render for a restaurant (NAV_RETAIL_ONLY in the
 * shell + the feature gate), and nothing here ever hides a
 * restaurant entry.
 *
 * Contents: Home, the nine retail-suite entries, and "/account" —
 * the shell footer renders "Account & PIN" (href /account) outside
 * the NAV list for every tenant; it is account plumbing, not a
 * suite module, so it is part of the retail shell too. The generic
 * /settings page is NOT listed: retail's settings live at
 * /retail/settings (Tax & FBR readiness), and the restaurant
 * settings surface (tables, delivery, receipt…) must not appear.
 * Role and feature gates still apply ON TOP of this list in the
 * shell — the allowlist decides which suite an entry belongs to,
 * never who may open it.
 */
export const RETAIL_NAV_ALLOWLIST = [
  "/",
  "/account",
  "/my-salary",
  // My Attendance (owner order, Oct 25 2026): a retail staff
  // member's own attendance tab, like the restaurant roles'.
  "/my-attendance",
  "/my-requests",
  // Payroll & HR (owner bug, Dec 3 2026): the retail payroll
  // (T10, migration 191) shipped live but this allowlist never
  // listed /payroll, so the owner's sidebar hid the tab entirely
  // (Find "pay" → no match). The page + APIs stay owner/accountant
  // only via PAYROLL_ROLES; the allowlist only decides suite
  // membership. Bakery + department_store inherit via spread.
  "/payroll",
  "/retail/counter",
  "/retail/dashboard",
  "/retail/counter-history",
  "/retail/day-close",
  "/retail/owner-day-close",
  "/retail/credit",
  // Udhaar Reminders (owner Dec 8, 2026): khata due-date reminders.
  "/retail/credit/reminders",
  // Retail Xona full-parity (Nov 2026): the remaining dedicated
  // tabs — Sales, Top Selling, Customers, Suppliers, Product
  // Categories, Purchases and Other Income.
  "/retail/sales",
  "/retail/top-selling",
  "/retail/ledgers/customers",
  "/retail/customers",
  "/retail/ledgers/suppliers",
  "/retail/h-office",
  "/retail/suppliers",
  "/retail/products",
  "/retail/categories",
  "/retail/prices",
  // Phase 4 (168): per-branch price overrides + the role /
  // permission matrix. Bakery and department_store inherit both
  // through the spread allowlists below.
  "/retail/branch-prices",
  // (Dec 8, 2026 — owner order: Cash & Carry runs two branches)
  // Branch Management — the Branches page. It also stays behind
  // the `multi_branch` feature key in the shell, so a tenant with
  // the key off never sees it; the allowlist only decides suite
  // membership. Bakery inherits this entry through the spread
  // below but still never sees it: the gate forces `multi_branch`
  // OFF for a bakery (single-shop by design).
  "/retail/branches",
  "/retail/roles",
  // Owner user management (Dec 3 2026) — the owner adds users with
  // roles from the retail shell. Bakery / department_store inherit
  // it through the spread allowlists below.
  "/retail/users",
  // Departments (owner Dec 7, 2026: department-wise reports,
  // Nimbus parity): the gate now lets departments through for a
  // single-shop retail tenant, so the CRUD page belongs in the
  // retail sidebar too — the owner creates departments here, then
  // assigns them on products. Bakery / department_store inherit
  // it through the spread allowlists below (they already listed it).
  "/retail/departments",
  "/retail/stock",
  "/retail/purchases",
  // Purchase Return (owner Dec 10, 2026): own sidebar entry
  // beside Goods Received Note, not hidden inside Stock.
  "/retail/purchase-returns",
  // Phase 1 stock truth (167, Nov 2026): purchase orders +
  // suggestions, and the stock-truth views (matrix, markdown,
  // per-product movement, lot recall).
  "/retail/purchase-orders",
  "/retail/purchase-suggestions",
  "/retail/stock/matrix",
  "/retail/stock/markdown",
  "/retail/stock/movement",
  // Supplier rate compare (owner Dec 8, 2026): one item's rates
  // from every supplier, cheapest first.
  "/retail/stock/rate-compare",
  "/retail/stock/recall",
  // Candela C4 (172): GRN detail (printout + PO history).
  "/retail/stock/grn-detail",
  // Candela final (180): Goods Receipts Posting — received GRNs
  // are posted here (stock lands + payable moves).
  "/retail/stock/posting",
  // Candela C3 (171): product assembly + opening stock.
  "/retail/stock/assembly",
  "/retail/stock/opening",
  "/retail/transfers",
  "/retail/reports",
  "/retail/settings",
  "/retail/printers",
  "/retail/schemes",
  "/retail/manual-profits",
  // Accounts (owner Dec 9, 2026 — Nimbus-style Accounts menu).
  "/retail/accounts/transactions",
  // Retail Expenses (Xona full-parity, Nov 2026): the manual
  // expenses page + its 3-field add form.
  "/retail/expenses",
  "/retail/expenses/add",
  "/retail/counter/display",
  // Help group (owner Dec 16, 13-group menu): AI Assistant +
  // Feedback — without these the Help group never rendered.
  "/assistant",
  "/feedback",
] as const;

/** May this href render in a RETAIL tenant's shell? */
export function isRetailNavAllowed(href: string): boolean {
  return (RETAIL_NAV_ALLOWLIST as readonly string[]).includes(href);
}

/**
 * The bakery sidebar ALLOWLIST (144, Phase B/D1; departments added
 * in D2 per spec §7 Q8; karkhana dashboard + raw materials added in
 * D4.5; bake plan + cakes + deliveries + leftovers + settings added
 * in P1, 164) — the retail allowlist plus the bakery module's own entries
 * plus /retail/departments. Bakery uses the SAME /retail/* pages for
 * counter/dashboard/stock/etc. (one engine, one set of pages).
 * /retail/branches arrives via the retail spread (Dec 8, 2026) but
 * stays hidden for a bakery: the shell gates it behind the
 * `multi_branch` feature key and the gate forces that key OFF for
 * a bakery (single-shop, multi_branch OFF — store hours live in
 * Retail Settings instead), so a bakery has no branch management.
 */
export const BAKERY_NAV_ALLOWLIST = [
  // Demo Bakery (owner Dec 22, 2026): the bakery sidebar is the
  // retail sidebar same-to-same (Customer / Supplier groups and
  // the Help entries included) PLUS every bakery screen below.
  ...RETAIL_NAV_ALLOWLIST,
  "/bakery/karkhana",
  "/bakery/raw-materials",
  "/bakery/recipes",
  "/bakery/production",
  "/bakery/advance-orders",
  "/bakery/bake-plan",
  "/bakery/cakes",
  "/bakery/deliveries",
  "/bakery/leftovers",
  "/bakery/settings",
  // 169 — departments-as-sections: Sections, Demands, My Section.
  "/bakery/sections",
  "/bakery/demands",
  "/bakery/my-section",
  // (166, Phase 3 People/Shop) — baker performance. "/staff" is
  // the staff surface ("/retail/branches" arrives via the retail
  // spread but stays hidden for a bakery — see the allowlist
  // header). "/payroll" used to be listed here explicitly; it now
  // arrives via the retail spread above (Dec 3 2026). No Roster:
  // owner Dec 22, 2026 — no restaurant screens (Menu / Roster /
  // tables / waiter) in the bakery sidebar.
  "/staff",
  "/bakery/performance",
] as const;

/** May this href render in a BAKERY tenant's shell? */
export function isBakeryNavAllowed(href: string): boolean {
  return (BAKERY_NAV_ALLOWLIST as readonly string[]).includes(href);
}

/**
 * The department-store sidebar ALLOWLIST (144, Phase B/D1) — the
 * retail allowlist (which now includes Departments, Dec 7 2026)
 * plus Branches (branch management at /retail/branches, D1).
 */
export const DEPARTMENT_NAV_ALLOWLIST = [
  ...RETAIL_NAV_ALLOWLIST.filter((h) => h !== "/assistant" && h !== "/feedback"),
  // "/retail/departments" AND "/retail/branches" both arrive via
  // the retail spread above (departments Dec 7, 2026; branches
  // Dec 8, 2026 — retail runs two branches too).
  // (166, Phase 3 People/Shop) — the roster, shared with the bakery.
  // "/staff" is the staff surface the roster links from.
  "/staff",
  "/staff/roster",
] as const;

/** May this href render in a DEPARTMENT_STORE tenant's shell? */
export function isDepartmentNavAllowed(href: string): boolean {
  return (DEPARTMENT_NAV_ALLOWLIST as readonly string[]).includes(href);
}

/**
 * The shell's business-type nav rule, in one place (AppShell's
 * navVisible calls exactly this): an entry is hidden by business
 * type exactly when the tenant is retail, bakery or
 * department_store and the href is outside that type's allowlist.
 * Any other business type — and an unresolved one — hides nothing
 * here; the role/feature gates below it in the shell carry their
 * own fail-closed discipline.
 * Desi note (042): a desi_restaurant tenant hides NOTHING here —
 * it uses the restaurant sidebar (its nav is the restaurant suite
 * plus the desi pack, gated by feature keys), so the fail-closed
 * allowlist semantics apply to the retail family only.
 */
export function navHiddenByBusinessType(
  href: string,
  businessType: BusinessType | null | undefined,
): boolean {
  if (businessType === "retail") return !isRetailNavAllowed(href);
  if (businessType === "bakery") return !isBakeryNavAllowed(href);
  if (businessType === "department_store")
    return !isDepartmentNavAllowed(href);
  if (businessType === "restaurant" || businessType === "desi_restaurant")
    return false;
  // Unresolved business type: hide EVERYTHING (fail closed).
  // The old fail-open here rendered the ungated restaurant core
  // (Home / POS Till / Orders / Menu / Roster / Karigar
  // Performance) on a retail counter whenever /api/me was slow
  // or failed — owner Dec 18, 2026. The shell shows its skeleton
  // and keeps retrying until the suite is known.
  return true;
}

/**
 * (D2) The day-close / dashboard entries a bakery or
 * department-store cashier may open: their OWN branch/counter view,
 * scoped server-side to their own branch + sales
 * (lib/retail-counter-session.ts — the API enforces it, so the
 * sidebar entry can never leak another branch's rows). The shell's
 * NAV_ROLES stays owner/supervisor-only for these entries; this is
 * the single exception, consulted by navVisible after the base role
 * check fails. Plain-retail cashiers never see these entries — their
 * APIs refuse them, exactly as before. (There is no distinct
 * "manager" role in this codebase — supervisor IS the manager — so
 * no manager extension is needed here.)
 */
export function navCashierDayViewAllowed(
  href: string,
  role: string | null | undefined,
  businessType: BusinessType | null | undefined,
): boolean {
  if (role !== "cashier") return false;
  if (businessType !== "bakery" && businessType !== "department_store")
    return false;
  return href === "/retail/day-close" || href === "/retail/dashboard";
}

/**
 * (Dec 5, 2026) The retail manager's Payroll & HR entry: at
 * retail-family shops the supervisor has COMPLETE payroll + staff
 * access (lib/finance-roles payrollRolesForBusinessType + the
 * lib/payroll-gate APIs enforce it server-side), so the sidebar
 * shows him "Payroll & HR" even though the shell's NAV_ROLES entry
 * stays owner/accountant. Restaurant supervisors never see it —
 * the Oct-22 lockdown is untouched there.
 */
export function navPayrollManagerAllowed(
  href: string,
  role: string | null | undefined,
  businessType: BusinessType | null | undefined,
): boolean {
  if (href !== "/payroll") return false;
  if (role !== "supervisor") return false;
  return isRetailFamilyBusinessType(businessType);
}

/**
 * The explicit OFF rows the platform seeds when a tenant is created
 * as — or switched to — a business type, so the OTHER families'
 * keys are off by stored row as well as by gate (defence in depth,
 * and the platform Features card shows the truth without the reader
 * having to know the gate exists). Writing them goes through the
 * same tenant_features upsert the platform features route uses.
 *
 * Per type (042; bakery + department_store 144; retail
 * multi_branch Dec 8, 2026):
 *   * retail          → RESTAURANT_ONLY keys + all DESI keys
 *                       + all BAKERY keys + `departments` only
 *                       (`multi_branch` stays absence-means-enabled
 *                       for retail — owner order Dec 8, 2026: Cash
 *                       & Carry runs two branches)
 *   * bakery          → RESTAURANT_ONLY keys + all DESI keys
 *                       + multi_branch only (D2 correction, spec
 *                       §7 Q8: departments is ON for bakery, so it
 *                       is never seeded OFF for one; karkhana /
 *                       advance stay absence-means-enabled — the
 *                       bakery's own keys are never seeded OFF for
 *                       a bakery)
 *   * department_store→ RESTAURANT_ONLY keys + all DESI keys
 *                       + all BAKERY keys (departments /
 *                       multi_branch stay absence-means-enabled)
 *   * restaurant      → RETAIL keys + all DESI keys + all BAKERY
 *                       keys + all DEPARTMENT keys
 *   * desi_restaurant → RETAIL keys + BAKERY keys + DEPARTMENT
 *                       keys + DESI_PHASE2_OFF_KEYS only —
 *                       the two implemented desi keys stay
 *                       absence-means-enabled for a desi tenant,
 *                       while the Phase 2 keys are stored OFF until
 *                       Phase 2 ships their modules.
 */
export function offRowsForBusinessType(
  businessType: BusinessType,
): { feature_key: FeatureKey; enabled: false }[] {
  let keys: readonly FeatureKey[];
  if (businessType === "retail") {
    keys = [
      ...RESTAURANT_ONLY_FEATURE_KEYS,
      ...DESI_FEATURE_KEYS,
      ...BAKERY_FEATURE_KEYS,
      // Dec 7 + Dec 8, 2026 (parent decision A): `departments`
      // is NOT seeded OFF for retail any more — the gate passes
      // it through, and the seed rows must tell the same truth
      // (absence-means-enabled). Only the other families' keys
      // stay off here.
    ];
  } else if (businessType === "bakery") {
    keys = [
      ...RESTAURANT_ONLY_FEATURE_KEYS,
      ...DESI_FEATURE_KEYS,
      ...DEPARTMENT_CHAIN_ONLY_KEYS,
    ];
  } else if (businessType === "department_store") {
    keys = [
      ...RESTAURANT_ONLY_FEATURE_KEYS,
      ...DESI_FEATURE_KEYS,
      ...BAKERY_FEATURE_KEYS,
    ];
  } else if (businessType === "desi_restaurant") {
    keys = [
      ...RETAIL_FEATURE_KEYS,
      ...BAKERY_FEATURE_KEYS,
      ...DEPARTMENT_FEATURE_KEYS,
      ...DESI_PHASE2_OFF_KEYS,
    ];
  } else {
    keys = [
      ...RETAIL_FEATURE_KEYS,
      ...DESI_FEATURE_KEYS,
      ...BAKERY_FEATURE_KEYS,
      ...DEPARTMENT_FEATURE_KEYS,
    ];
  }
  return keys.map((feature_key) => ({ feature_key, enabled: false as const }));
}
