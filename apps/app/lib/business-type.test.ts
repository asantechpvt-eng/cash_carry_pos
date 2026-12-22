// Unit tests for the business-type gate (lib/business-type.ts, 035;
// desi_restaurant added 042; bakery + department_store added 144).
// Run: node --test lib/business-type.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyBusinessTypeGate,
  coerceBusinessType,
  gateFeatureKey,
  isBakeryFeatureKey,
  isBakeryNavAllowed,
  isBusinessType,
  isDepartmentFeatureKey,
  isDepartmentNavAllowed,
  isDesiFeatureKey,
  isRestaurantSuiteApiPath,
  isRestaurantSuiteNavHref,
  isRetailFamilyBusinessType,
  isRetailNavAllowed,
  navCashierDayViewAllowed,
  navPayrollManagerAllowed,
  navHiddenByBusinessType,
  offRowsForBusinessType,
  restaurantSuiteAllowed,
  BUSINESS_TYPES,
  BUSINESS_TYPE_LABELS,
  BAKERY_FEATURE_KEYS,
  BAKERY_NAV_ALLOWLIST,
  DEPARTMENT_FEATURE_KEYS,
  DEPARTMENT_NAV_ALLOWLIST,
  DESI_FEATURE_KEYS,
  DESI_PHASE2_OFF_KEYS,
  RESTAURANT_SUITE_NAV_HREFS,
  RETAIL_FAMILY_BUSINESS_TYPES,
  RETAIL_NAV_ALLOWLIST,
} from "./business-type.ts";
import { allFeaturesEnabled } from "./feature-keys.ts";

test("business types are exactly restaurant, retail, desi_restaurant, bakery and department_store", () => {
  assert.deepEqual([...BUSINESS_TYPES], [
    "restaurant",
    "retail",
    "desi_restaurant",
    "bakery",
    "department_store",
  ]);
  assert.equal(isBusinessType("restaurant"), true);
  assert.equal(isBusinessType("retail"), true);
  assert.equal(isBusinessType("desi_restaurant"), true);
  assert.equal(isBusinessType("bakery"), true);
  assert.equal(isBusinessType("department_store"), true);
  assert.equal(isBusinessType("bookstore"), false);
  assert.equal(isBusinessType("desi"), false);
  assert.equal(isBusinessType(null), false);
  assert.equal(isBusinessType(undefined), false);
  assert.equal(BUSINESS_TYPE_LABELS.desi_restaurant, "Desi Restaurant");
  assert.equal(BUSINESS_TYPE_LABELS.restaurant, "Restaurant");
  assert.equal(BUSINESS_TYPE_LABELS.retail, "Retail");
  assert.equal(BUSINESS_TYPE_LABELS.bakery, "Bakery");
  assert.equal(BUSINESS_TYPE_LABELS.department_store, "Department Store");
});

test("unknown business types coerce to restaurant (fail toward no retail, never desi by accident)", () => {
  assert.equal(coerceBusinessType("retail"), "retail");
  assert.equal(coerceBusinessType("restaurant"), "restaurant");
  assert.equal(coerceBusinessType("desi_restaurant"), "desi_restaurant");
  assert.equal(coerceBusinessType("bakery"), "bakery");
  assert.equal(coerceBusinessType("department_store"), "department_store");
  assert.equal(coerceBusinessType("bogus"), "restaurant");
  assert.equal(coerceBusinessType("desi"), "restaurant");
  assert.equal(coerceBusinessType(null), "restaurant");
  assert.equal(coerceBusinessType(undefined), "restaurant");
});

test("a restaurant can never have a retail feature on, even with all rows enabled", () => {
  const gated = applyBusinessTypeGate(allFeaturesEnabled(), "restaurant");
  assert.equal(gated.retail_counter, false);
  assert.equal(gated.retail_catalog, false);
  assert.equal(gated.udhaar, false);
  assert.equal(gated.wholesale, false);
  // Desi keys are also forced OFF for a plain restaurant (042).
  assert.equal(gated.desi_kitchen_sections, false);
  assert.equal(gated.desi_signature, false);
  assert.equal(gated.desi_till_layout, false);
  assert.equal(gated.desi_special_orders, false);
  assert.equal(gated.desi_buffet, false);
  // Restaurant modules pass through untouched.
  assert.equal(gated.kds, true);
  assert.equal(gated.waiter, true);
  assert.equal(gated.rider, true);
  assert.equal(gated.reservations, true);
  assert.equal(gated.inventory, true);
  assert.equal(gated.reports, true);
});

test("a retail tenant never sees the restaurant-only modules", () => {
  const gated = applyBusinessTypeGate(allFeaturesEnabled(), "retail");
  assert.equal(gated.kds, false);
  assert.equal(gated.waiter, false);
  assert.equal(gated.rider, false);
  assert.equal(gated.reservations, false);
  // Desi keys are also forced OFF for retail (042).
  assert.equal(gated.desi_kitchen_sections, false);
  assert.equal(gated.desi_signature, false);
  assert.equal(gated.desi_till_layout, false);
  assert.equal(gated.desi_special_orders, false);
  assert.equal(gated.desi_buffet, false);
  // Retail keys pass through to their stored rows, as do the shared
  // modules (accounting).
  assert.equal(gated.retail_counter, true);
  assert.equal(gated.retail_catalog, true);
  assert.equal(gated.udhaar, true);
  assert.equal(gated.wholesale, true);
  assert.equal(gated.accounting, true);
  // Inventory is a restaurant-only module (audit fix, Oct 2026):
  // the gate forces it OFF for retail, so the /inventory page and
  // its APIs refuse a retail session. (The suppliers LIST read is
  // carved out at the route — see suppliersReadGate.)
  assert.equal(gated.inventory, false);
  assert.equal(gateFeatureKey("inventory", true, "retail"), false);
  assert.equal(gateFeatureKey("inventory", true, "restaurant"), true);
  assert.equal(gateFeatureKey("inventory", true, "desi_restaurant"), true);
});

// (Dec 8, 2026 — owner order: Cash & Carry runs two branches;
// Dec 7, 2026 + Dec 8, 2026 parent decision A: departments are a
// retail concept, not bakery) A retail tenant passes BOTH
// `multi_branch` and `departments` through the gate; the shop type
// stays `retail`, never `department_store`. A bakery is still
// single-shop: the chain key stays OFF there.
test("retail passes multi_branch AND departments", () => {
  const gated = applyBusinessTypeGate(allFeaturesEnabled(), "retail");
  assert.equal(gated.multi_branch, true);
  assert.equal(gated.departments, true);
  assert.equal(gateFeatureKey("multi_branch", true, "retail"), true);
  assert.equal(gateFeatureKey("multi_branch", false, "retail"), false);
  assert.equal(gateFeatureKey("departments", true, "retail"), true);
  assert.equal(gateFeatureKey("departments", false, "retail"), false);
  // A stored OFF row still wins inside the allowed family.
  const storedOff = allFeaturesEnabled();
  storedOff.multi_branch = false;
  assert.equal(
    applyBusinessTypeGate(storedOff, "retail").multi_branch,
    false,
  );
  const storedDeptOff = allFeaturesEnabled();
  storedDeptOff.departments = false;
  assert.equal(
    applyBusinessTypeGate(storedDeptOff, "retail").departments,
    false,
  );
  // Bakery: chain key still forced OFF, departments passes.
  const bakery = applyBusinessTypeGate(allFeaturesEnabled(), "bakery");
  assert.equal(bakery.multi_branch, false);
  assert.equal(bakery.departments, true);
  assert.equal(gateFeatureKey("multi_branch", true, "bakery"), false);
  // Branches page is in the retail nav allowlist, and so is
  // Departments (Dec 8, 2026 parent decision A).
  assert.equal(isRetailNavAllowed("/retail/branches"), true);
  assert.equal(navHiddenByBusinessType("/retail/branches", "retail"), false);
  assert.equal(isRetailNavAllowed("/retail/departments"), true);
  assert.equal(navHiddenByBusinessType("/retail/departments", "retail"), false);
});

test("a desi tenant gets restaurant-core plus desi pack, never retail", () => {
  const gated = applyBusinessTypeGate(allFeaturesEnabled(), "desi_restaurant");
  // Retail keys forced OFF.
  assert.equal(gated.retail_counter, false);
  assert.equal(gated.retail_catalog, false);
  assert.equal(gated.udhaar, false);
  assert.equal(gated.wholesale, false);
  // Desi keys pass through.
  assert.equal(gated.desi_kitchen_sections, true);
  assert.equal(gated.desi_signature, true);
  assert.equal(gated.desi_till_layout, true);
  assert.equal(gated.desi_special_orders, true);
  assert.equal(gated.desi_buffet, true);
  // Restaurant-core / restaurant-only keys pass through.
  assert.equal(gated.kds, true);
  assert.equal(gated.waiter, true);
  assert.equal(gated.rider, true);
  assert.equal(gated.reservations, true);
  // Shared modules pass through.
  assert.equal(gated.inventory, true);
  assert.equal(gated.reports, true);
  assert.equal(gated.accounting, true);
});

test("desi feature key registry is exactly the six desi keys", () => {
  assert.deepEqual([...DESI_FEATURE_KEYS], [
    "desi_kitchen_sections",
    "desi_signature",
    "desi_till_layout",
    "desi_special_orders",
    "desi_buffet",
    "desi_section_inventory",
  ]);
  assert.deepEqual([...DESI_PHASE2_OFF_KEYS], [
    "desi_special_orders",
    "desi_buffet",
  ]);
  for (const key of DESI_FEATURE_KEYS) {
    assert.equal(isDesiFeatureKey(key), true, key);
  }
  assert.equal(isDesiFeatureKey("kds"), false);
  assert.equal(isDesiFeatureKey("retail_counter"), false);
});

test("the gate respects stored rows inside the allowed family", () => {
  const set = allFeaturesEnabled();
  set.udhaar = false;
  set.kds = false;
  set.desi_signature = false;
  const retail = applyBusinessTypeGate(set, "retail");
  assert.equal(retail.udhaar, false); // stored OFF stays OFF
  const restaurant = applyBusinessTypeGate(set, "restaurant");
  assert.equal(restaurant.kds, false); // stored OFF stays OFF
  const desi = applyBusinessTypeGate(set, "desi_restaurant");
  assert.equal(desi.desi_signature, false); // stored OFF stays OFF for desi
  assert.equal(desi.kds, false); // stored OFF stays OFF for desi too
});

test("single-key gate matches the set gate", () => {
  assert.equal(gateFeatureKey("udhaar", true, "restaurant"), false);
  assert.equal(gateFeatureKey("udhaar", true, "retail"), true);
  assert.equal(gateFeatureKey("udhaar", false, "retail"), false);
  assert.equal(gateFeatureKey("kds", true, "retail"), false);
  assert.equal(gateFeatureKey("kds", true, "restaurant"), true);
  assert.equal(gateFeatureKey("reports", true, "retail"), true);
  assert.equal(gateFeatureKey("reports", true, "restaurant"), true);
  // Desi keys: single-key parity with the set gate for all three types.
  for (const key of DESI_FEATURE_KEYS) {
    assert.equal(gateFeatureKey(key, true, "desi_restaurant"), true, key);
    assert.equal(gateFeatureKey(key, true, "restaurant"), false, key);
    assert.equal(gateFeatureKey(key, true, "retail"), false, key);
    assert.equal(gateFeatureKey(key, false, "desi_restaurant"), false, key);
  }
  // Desi tenant: retail keys OFF, restaurant-only keys pass.
  assert.equal(gateFeatureKey("retail_counter", true, "desi_restaurant"), false);
  assert.equal(gateFeatureKey("retail_catalog", true, "desi_restaurant"), false);
  assert.equal(gateFeatureKey("udhaar", true, "desi_restaurant"), false);
  assert.equal(gateFeatureKey("wholesale", true, "desi_restaurant"), false);
  assert.equal(gateFeatureKey("kds", true, "desi_restaurant"), true);
  assert.equal(gateFeatureKey("waiter", true, "desi_restaurant"), true);
  assert.equal(gateFeatureKey("rider", true, "desi_restaurant"), true);
  assert.equal(gateFeatureKey("reservations", true, "desi_restaurant"), true);
  assert.equal(gateFeatureKey("reports", true, "desi_restaurant"), true);
});

test("restaurant and desi_restaurant may use the restaurant suite; retail may not", () => {
  assert.equal(restaurantSuiteAllowed("restaurant"), true);
  assert.equal(restaurantSuiteAllowed("desi_restaurant"), true);
  assert.equal(restaurantSuiteAllowed("retail"), false);
  // Unknown values coerce to restaurant first (the pre-retail
  // default), so the suite decision can never lock a legacy tenant
  // out of its own modules.
  assert.equal(restaurantSuiteAllowed(coerceBusinessType("bogus")), true);
  assert.equal(restaurantSuiteAllowed(coerceBusinessType("desi_restaurant")), true);
});

test("restaurant-suite API classification covers the gated families", () => {
  const gated = [
    // The regression-battery gap itself, plus the rest of menu.
    "/api/menu/items",
    "/api/menu/items/3fa85f64-5717-4562-b3fc-2c963f66afa6",
    "/api/menu/categories",
    "/api/menu/addon-groups",
    "/api/menu/deals",
    "/api/menu/discount-reasons",
    "/api/menu/discount-rules",
    "/api/menu/import",
    "/api/menu/import/template",
    "/api/menu/photo-suggest",
    // Feature-keyed restaurant families.
    "/api/kds/tickets",
    "/api/kds/stations",
    "/api/kds/routing",
    "/api/waiter/orders",
    "/api/waiter/tables",
    "/api/rider/orders",
    "/api/rider/assignments/3fa85f64-5717-4562-b3fc-2c963f66afa6/transition",
    "/api/delivery/board",
    "/api/delivery/settlements",
    "/api/reservations",
    "/api/reservations/3fa85f64-5717-4562-b3fc-2c963f66afa6/seat",
    // The always-on restaurant core: till + orders.
    "/api/till/orders",
    "/api/till/sessions",
    "/api/till/sync",
    "/api/till/offline-flags",
    "/api/orders/board",
    "/api/orders/history",
    "/api/orders/history/export",
    // Sub-paths off shared families.
    "/api/branches/3fa85f64-5717-4562-b3fc-2c963f66afa6/floors",
    "/api/branches/3fa85f64-5717-4562-b3fc-2c963f66afa6/tables/3fa85f64-5717-4562-b3fc-2c963f66afa6",
    "/api/settings/delivery-zones",
    "/api/settings/delivery-zones/3fa85f64-5717-4562-b3fc-2c963f66afa6",
    "/api/users/riders",
  ];
  for (const path of gated) {
    assert.equal(isRestaurantSuiteApiPath(path), true, path);
  }
});

test("shared API families are never classified as restaurant-suite", () => {
  const shared = [
    // Platform plumbing + the retail family's own surface.
    "/api/me",
    "/api/auth/login",
    "/api/notifications",
    "/api/ai/ask",
    "/api/ai/alerts",
    "/api/feedback",
    "/api/platform/tenants",
    "/api/media/demo/photo.jpg",
    "/api/onboarding/state",
    "/api/retail/products",
    "/api/retail/counter",
    // Shared cores a retail tenant legitimately calls.
    "/api/customers",
    "/api/customers/3fa85f64-5717-4562-b3fc-2c963f66afa6/khata",
    "/api/branches",
    "/api/branches/3fa85f64-5717-4562-b3fc-2c963f66afa6",
    "/api/inventory/suppliers",
    "/api/inventory/stock",
    "/api/users/staff",
    // Shared feature modules (feature dimension, not business type).
    "/api/accounting/pl",
    "/api/payroll/overview",
    "/api/reports/daily-sales",
    "/api/loyalty/coupons",
    "/api/promotions",
    "/api/owner-dashboard",
    "/api/settings/general",
    "/api/settings/tax-profiles",
    "/api/storefront/demo",
  ];
  for (const path of shared) {
    assert.equal(isRestaurantSuiteApiPath(path), false, path);
  }
});

test("restaurant-suite nav registry mirrors the API suite families", () => {
  assert.deepEqual([...RESTAURANT_SUITE_NAV_HREFS], [
    "/menu",
    "/kds",
    "/waiter",
    "/rider",
    "/delivery",
    "/reservations",
    "/till",
    "/orders",
  ]);
});

// The AppShell rule under test is navHiddenByBusinessType itself —
// the shell's navVisible calls the very function imported above.

test("retail nav hides the whole restaurant suite, incl. Till, Orders and Menu", () => {
  // The regression gap itself: the always-on restaurant core.
  for (const href of ["/till", "/orders", "/menu"]) {
    assert.equal(navHiddenByBusinessType(href, "retail"), true, href);
  }
  // The feature-keyed families, nav-gated since 035.
  for (const href of [
    "/kds",
    "/waiter",
    "/rider",
    "/delivery",
    "/reservations",
  ]) {
    assert.equal(navHiddenByBusinessType(href, "retail"), true, href);
  }
});

// My Salary (owner order, Oct 25 2026) is a shared self-service
// entry, not a restaurant-suite module: a retail tenant's staff
// see their own salary tab too — the retail allowlist carries it,
// so the business-type gate never hides it.
test("retail nav allows My Salary (shared self-service, not the restaurant suite)", () => {
  assert.equal(isRetailNavAllowed("/my-salary"), true);
  assert.equal(navHiddenByBusinessType("/my-salary", "retail"), false);
  assert.equal(
    (RETAIL_NAV_ALLOWLIST as readonly string[]).includes("/my-salary"),
    true,
  );
});

// My Attendance (owner order, Oct 25 2026) is a shared self-service
// entry, not a restaurant-suite module: a retail tenant's staff see
// their own attendance tab too — the retail allowlist carries it, so
// the business-type gate never hides it.
test("retail nav allows My Attendance (shared self-service, not the restaurant suite)", () => {
  assert.equal(isRetailNavAllowed("/my-attendance"), true);
  assert.equal(navHiddenByBusinessType("/my-attendance", "retail"), false);
  assert.equal(
    (RETAIL_NAV_ALLOWLIST as readonly string[]).includes("/my-attendance"),
    true,
  );
});

test("restaurant nav is never business-type hidden", () => {
  for (const href of [
    "/till",
    "/orders",
    "/menu",
    "/kds",
    "/waiter",
    "/rider",
    "/delivery",
    "/reservations",
  ]) {
    assert.equal(navHiddenByBusinessType(href, "restaurant"), false, href);
  }
});

test("shared and retail nav entries are not restaurant-suite classified", () => {
  const notSuite = [
    // Shared modules: not restaurant-suite by classification (their
    // APIs follow the feature dimension) — the retail sidebar hides
    // them via the allowlist below, not via this classifier.
    "/",
    "/owner-dashboard",
    "/reports",
    "/customers",
    "/accounting",
    "/inventory",
    "/payroll",
    "/loyalty",
    "/promotions",
    "/settings",
    // The retail family's own entries are the mirror gate, not this one.
    "/retail/counter",
    "/retail/products",
    "/retail/dashboard",
    "/retail/credit",
  ];
  for (const href of notSuite) {
    assert.equal(isRestaurantSuiteNavHref(href), false, href);
  }
});

test("retail nav allowlist contains exactly Home, Account, My Salary, My Attendance, My Requests and the retail suite", () => {
  assert.deepEqual([...RETAIL_NAV_ALLOWLIST], [
    "/",
    "/account",
    // My Salary (owner order, Oct 25 2026): a retail staff
    // member's own salary tab, like the restaurant roles'.
    "/my-salary",
    // My Attendance (owner order, Oct 25 2026): a retail staff
    // member's own attendance tab, like the restaurant roles'.
    "/my-attendance",
    "/my-requests",
    // Payroll & HR (owner bug, Dec 3 2026): retail payroll T10
    // shipped live but the tab was allowlist-hidden.
    "/payroll",
    "/retail/counter",
    "/retail/dashboard",
    // Counter History (owner Dec 16, 2026): per-counter session
    // history, retail suite.
    "/retail/counter-history",
    "/retail/day-close",
    // Owner Shift Close (owner Dec 9, 2026 ~19:44).
    "/retail/owner-day-close",
    "/retail/credit",
    // Udhaar reminders (owner Dec 8, 2026): khata due-date list.
    "/retail/credit/reminders",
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
    // Phase 4 (168): per-branch price overrides + roles & access.
    "/retail/branch-prices",
    // (Dec 8, 2026 — owner order: Cash & Carry runs two branches)
    // Branch Management.
    "/retail/branches",
    "/retail/roles",
    // Owner user management (Dec 3 2026).
    "/retail/users",
    // Departments (owner Dec 7, 2026: department-wise reports,
    // Nimbus parity): the gate now lets departments through for a
    // single-shop retail tenant, so the CRUD page belongs in the
    // retail sidebar too — the owner creates departments here, then
    // assigns them on products.
    "/retail/departments",
    "/retail/stock",
    "/retail/purchases",
    // Purchase Return (owner Dec 10, 2026): own sidebar entry.
    "/retail/purchase-returns",
    // Phase 1 stock truth (167, Nov 2026): purchase orders +
    // suggestions, and the stock-truth views (matrix, markdown,
    // per-product movement, lot recall).
    "/retail/purchase-orders",
    "/retail/purchase-suggestions",
    "/retail/stock/matrix",
    "/retail/stock/markdown",
    "/retail/stock/movement",
    // Supplier rate compare (owner Dec 8, 2026).
    "/retail/stock/rate-compare",
    "/retail/stock/recall",
    // Candela C4 (172): GRN detail (printout + PO history).
    "/retail/stock/grn-detail",
    // Candela final (180): Goods Receipts Posting.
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
    "/retail/expenses",
    "/retail/expenses/add",
    "/retail/counter/display",
    // Help group (owner Dec 16, 13-group menu).
    "/assistant",
    "/feedback",
  ]);
  for (const href of RETAIL_NAV_ALLOWLIST) {
    assert.equal(isRetailNavAllowed(href), true, href);
    // Allowlisted entries are never business-type hidden for retail
    // (role/feature gates may still hide them — not this rule).
    assert.equal(navHiddenByBusinessType(href, "retail"), false, href);
  }
});

test("retail nav renders ONLY the allowlist — everything else is hidden", () => {
  // The full current sidebar beyond the allowlist: the restaurant
  // suite AND every shared module (the Oct 2026 full-separation
  // rule — a retail sidebar is the retail product only).
  const hiddenForRetail = [
    "/till",
    "/orders",
    "/menu",
    "/kds",
    "/waiter",
    "/rider",
    "/delivery",
    "/reservations",
    "/owner-dashboard",
    "/reports",
    "/customers",
    "/accounting",
    "/inventory",
    "/loyalty",
    "/promotions",
    "/settings",
  ];
  for (const href of hiddenForRetail) {
    assert.equal(isRetailNavAllowed(href), false, href);
    assert.equal(navHiddenByBusinessType(href, "retail"), true, href);
  }
  // Fail-closed: a module that does not exist yet is hidden too.
  assert.equal(navHiddenByBusinessType("/future-module", "retail"), true);
  assert.equal(navHiddenByBusinessType("/retail/future", "retail"), true);
});

test("the allowlist never hides anything for a restaurant; unresolved hides all", () => {
  const hrefs = [
    ...RETAIL_NAV_ALLOWLIST,
    "/till",
    "/orders",
    "/menu",
    "/reports",
    "/settings",
    "/future-module",
  ];
  for (const href of hrefs) {
    assert.equal(navHiddenByBusinessType(href, "restaurant"), false, href);
    // Owner Dec 18, 2026: unresolved type leaked the restaurant
    // core onto a retail counter — fail closed, hide everything.
    assert.equal(navHiddenByBusinessType(href, null), true, href);
    assert.equal(navHiddenByBusinessType(href, undefined), true, href);
  }
});

test("desi nav hides nothing here — it uses the restaurant sidebar", () => {
  const hrefs = [
    ...RETAIL_NAV_ALLOWLIST,
    "/till",
    "/orders",
    "/menu",
    "/kds",
    "/waiter",
    "/rider",
    "/delivery",
    "/reservations",
    "/reports",
    "/settings",
    "/future-module",
  ];
  for (const href of hrefs) {
    assert.equal(navHiddenByBusinessType(href, "desi_restaurant"), false, href);
  }
});

test("seeded OFF rows cover exactly the other families", () => {
  // Dec 8, 2026 parent decision A: `departments` is NO LONGER
  // seeded OFF for retail — the gate passes it through, and the
  // seed rows must tell the same truth.
  assert.deepEqual(
    offRowsForBusinessType("retail").map((r) => r.feature_key),
    [
      "kds",
      "waiter",
      "rider",
      "reservations",
      "inventory",
      "staff_self_orders",
      "desi_kitchen_sections",
      "desi_signature",
      "desi_till_layout",
      "desi_special_orders",
      "desi_buffet",
      "desi_section_inventory",
      "bakery_karkhana",
      "bakery_advance_orders",
    ],
  );
  assert.deepEqual(
    offRowsForBusinessType("restaurant").map((r) => r.feature_key),
    [
      "retail_counter",
      "retail_catalog",
      "udhaar",
      "wholesale",
      "desi_kitchen_sections",
      "desi_signature",
      "desi_till_layout",
      "desi_special_orders",
      "desi_buffet",
      "desi_section_inventory",
      "bakery_karkhana",
      "bakery_advance_orders",
      "departments",
      "multi_branch",
    ],
  );
  assert.deepEqual(
    offRowsForBusinessType("desi_restaurant").map((r) => r.feature_key),
    [
      "retail_counter",
      "retail_catalog",
      "udhaar",
      "wholesale",
      "bakery_karkhana",
      "bakery_advance_orders",
      "departments",
      "multi_branch",
      "desi_special_orders",
      "desi_buffet",
    ],
  );
  // (144, corrected in D2 per spec §7 Q8) Bakery: restaurant-only
  // + desi + multi_branch OFF; departments stays
  // absence-means-enabled (ON for a bakery), and its own bakery
  // keys stay absence-means-enabled, never seeded OFF.
  assert.deepEqual(
    offRowsForBusinessType("bakery").map((r) => r.feature_key),
    [
      "kds",
      "waiter",
      "rider",
      "reservations",
      "inventory",
      "staff_self_orders",
      "desi_kitchen_sections",
      "desi_signature",
      "desi_till_layout",
      "desi_special_orders",
      "desi_buffet",
      "desi_section_inventory",
      "multi_branch",
    ],
  );
  // (154) Department store: restaurant-only + desi + bakery OFF;
  // departments / multi_branch stay absence-means-enabled.
  assert.deepEqual(
    offRowsForBusinessType("department_store").map((r) => r.feature_key),
    [
      "kds",
      "waiter",
      "rider",
      "reservations",
      "inventory",
      "staff_self_orders",
      "desi_kitchen_sections",
      "desi_signature",
      "desi_till_layout",
      "desi_special_orders",
      "desi_buffet",
      "desi_section_inventory",
      "bakery_karkhana",
      "bakery_advance_orders",
    ],
  );
  for (const type of BUSINESS_TYPES) {
    for (const row of offRowsForBusinessType(type)) {
      assert.equal(row.enabled, false);
    }
  }
});

test("desi_till_layout: ON for desi by default, forced OFF for restaurant and retail", () => {
  // Desi tenant: the key passes the gate both ways — a stored ON
  // stays ON and, because it is an implemented desi key (NOT a
  // Phase 2 registered-only key), it is never seeded OFF for a
  // desi tenant, so absence-means-enabled makes it default ON.
  assert.equal(gateFeatureKey("desi_till_layout", true, "desi_restaurant"), true);
  assert.equal(gateFeatureKey("desi_till_layout", false, "desi_restaurant"), false);
  assert.equal(
    offRowsForBusinessType("desi_restaurant").some(
      (r) => r.feature_key === "desi_till_layout",
    ),
    false,
  );
  const desiDefault = applyBusinessTypeGate(allFeaturesEnabled(), "desi_restaurant");
  assert.equal(desiDefault.desi_till_layout, true);
  // Restaurant and retail: forced OFF whatever the rows say, and
  // seeded OFF by stored row as defence in depth.
  assert.equal(gateFeatureKey("desi_till_layout", true, "restaurant"), false);
  assert.equal(gateFeatureKey("desi_till_layout", true, "retail"), false);
  assert.equal(
    applyBusinessTypeGate(allFeaturesEnabled(), "restaurant").desi_till_layout,
    false,
  );
  assert.equal(
    applyBusinessTypeGate(allFeaturesEnabled(), "retail").desi_till_layout,
    false,
  );
  assert.equal(isDesiFeatureKey("desi_till_layout"), true);
});

// ---- Phase B/D1 (154): bakery + department_store ------------------------

test("the retail family is exactly retail, bakery and department_store", () => {
  assert.deepEqual([...RETAIL_FAMILY_BUSINESS_TYPES], [
    "retail",
    "bakery",
    "department_store",
  ]);
  assert.equal(isRetailFamilyBusinessType("retail"), true);
  assert.equal(isRetailFamilyBusinessType("bakery"), true);
  assert.equal(isRetailFamilyBusinessType("department_store"), true);
  assert.equal(isRetailFamilyBusinessType("restaurant"), false);
  assert.equal(isRetailFamilyBusinessType("desi_restaurant"), false);
  assert.equal(isRetailFamilyBusinessType(null), false);
  assert.equal(isRetailFamilyBusinessType(undefined), false);
});

test("bakery and department feature-key registries are exactly their keys", () => {
  assert.deepEqual([...BAKERY_FEATURE_KEYS], [
    "bakery_karkhana",
    "bakery_advance_orders",
  ]);
  assert.deepEqual([...DEPARTMENT_FEATURE_KEYS], [
    "departments",
    "multi_branch",
  ]);
  assert.equal(isBakeryFeatureKey("bakery_karkhana"), true);
  assert.equal(isBakeryFeatureKey("bakery_advance_orders"), true);
  assert.equal(isBakeryFeatureKey("departments"), false);
  assert.equal(isBakeryFeatureKey("retail_counter"), false);
  assert.equal(isDepartmentFeatureKey("departments"), true);
  assert.equal(isDepartmentFeatureKey("multi_branch"), true);
  assert.equal(isDepartmentFeatureKey("bakery_karkhana"), false);
});

test("bakery and department_store pass the retail family through and force restaurant-only + desi OFF", () => {
  for (const type of ["bakery", "department_store"] as const) {
    const gated = applyBusinessTypeGate(allFeaturesEnabled(), type);
    // The whole retail engine stays on.
    assert.equal(gated.retail_counter, true, type);
    assert.equal(gated.retail_catalog, true, type);
    assert.equal(gated.udhaar, true, type);
    assert.equal(gated.wholesale, true, type);
    // Restaurant-only + desi keys are forced OFF whatever the rows say.
    for (const key of ["kds", "waiter", "rider", "reservations", "inventory"] as const) {
      assert.equal(gated[key], false, `${type} ${key}`);
    }
    assert.equal(gated.desi_till_layout, false, type);
    assert.equal(gated.desi_section_inventory, false, type);
    // The restaurant suite is refused for both new families.
    assert.equal(restaurantSuiteAllowed(type), false, type);
    assert.equal(isRestaurantSuiteApiPath("/api/till/orders"), true);
    assert.equal(gateFeatureKey("retail_counter", true, type), true, type);
  }
  // Retail itself: bakery keys forced OFF; departments AND
  // multi_branch both pass through (departments Dec 7, 2026 —
  // owner order: department-wise reports, Nimbus parity;
  // multi_branch Dec 8, 2026 — owner order: Cash & Carry runs
  // two branches; parent decision A, Dec 8, 2026).
  const retail = applyBusinessTypeGate(allFeaturesEnabled(), "retail");
  assert.equal(retail.bakery_karkhana, false);
  assert.equal(retail.bakery_advance_orders, false);
  assert.equal(retail.departments, true);
  assert.equal(retail.multi_branch, true);
  // Restaurant: retail + bakery + department + desi all forced OFF.
  const restaurant = applyBusinessTypeGate(allFeaturesEnabled(), "restaurant");
  assert.equal(restaurant.retail_counter, false);
  assert.equal(restaurant.bakery_karkhana, false);
  assert.equal(restaurant.departments, false);
  assert.equal(restaurant.multi_branch, false);
  assert.equal(restaurant.desi_till_layout, false);
});

test("departments is ON for department_store, bakery AND retail — restaurant and desi force it OFF (D2 correction, spec §7 Q8; retail added Dec 7, 2026, owner: department-wise reports)", () => {
  // D2 corrects the D1 gate row: the owner's locked decision is
  // that a bakery ALSO uses departments (Bread / Cakes / Rusk /
  // Biscuits), so the gate passes departments through for bakery
  // exactly as for a department store. Only the chain key
  // (multi_branch) stays OFF for a bakery — it is single-shop.
  // Dec 7, 2026 extends the same reasoning to plain retail: a
  // single-shop cash & carry also uses departments (its reports
  // group by department, Nimbus parity), so the gate passes
  // departments through for retail too. (Dec 8, 2026 supersedes
  // the old "only multi_branch stays OFF" line for retail: the
  // branch order lets multi_branch through for retail as well.)
  // A retail tenant's counter therefore renders department
  // chips and the products form shows the department select, once
  // its departments table has rows.
  assert.equal(gateFeatureKey("departments", true, "department_store"), true);
  assert.equal(gateFeatureKey("departments", true, "bakery"), true);
  assert.equal(gateFeatureKey("departments", true, "retail"), true);
  assert.equal(gateFeatureKey("departments", true, "restaurant"), false);
  assert.equal(gateFeatureKey("departments", true, "desi_restaurant"), false);
  // A stored OFF row still wins inside the allowed family.
  assert.equal(gateFeatureKey("departments", false, "department_store"), false);
  assert.equal(gateFeatureKey("departments", false, "bakery"), false);
  // The whole-family gate agrees.
  assert.equal(applyBusinessTypeGate(allFeaturesEnabled(), "department_store").departments, true);
  assert.equal(applyBusinessTypeGate(allFeaturesEnabled(), "bakery").departments, true);
  assert.equal(applyBusinessTypeGate(allFeaturesEnabled(), "retail").departments, true);
  // …while the chain key stays OFF for the single-shop bakery.
  assert.equal(applyBusinessTypeGate(allFeaturesEnabled(), "bakery").multi_branch, false);
});

test("multi_branch is ON for department_store and retail, OFF for bakery", () => {
  assert.equal(gateFeatureKey("multi_branch", true, "department_store"), true);
  assert.equal(gateFeatureKey("multi_branch", true, "bakery"), false);
  // (Dec 8, 2026 — owner order: Cash & Carry runs two branches.)
  assert.equal(gateFeatureKey("multi_branch", true, "retail"), true);
  assert.equal(gateFeatureKey("multi_branch", true, "restaurant"), false);
  assert.equal(gateFeatureKey("multi_branch", true, "desi_restaurant"), false);
  assert.equal(gateFeatureKey("multi_branch", false, "department_store"), false);
});

test("bakery keys are ON only for bakery", () => {
  assert.equal(gateFeatureKey("bakery_karkhana", true, "bakery"), true);
  assert.equal(gateFeatureKey("bakery_advance_orders", true, "bakery"), true);
  for (const type of ["retail", "restaurant", "desi_restaurant", "department_store"] as const) {
    assert.equal(gateFeatureKey("bakery_karkhana", true, type), false, type);
    assert.equal(gateFeatureKey("bakery_advance_orders", true, type), false, type);
  }
  // A stored OFF row still wins for a bakery.
  assert.equal(gateFeatureKey("bakery_karkhana", false, "bakery"), false);
});

test("bakery nav allowlist is the retail allowlist same-to-same (Help included, owner Dec 22 2026) plus the thirteen /bakery/* entries (Production dashboard + Raw Materials; Bake Plan, Cakes, Deliveries, Leftovers, Settings; Sections, Demands, My Section), and Staff + Baker Performance — no Roster (no restaurant screens)", () => {
  assert.deepEqual(
    [...BAKERY_NAV_ALLOWLIST],
    [
      // Retail same-to-same, Help entries included (Dec 22, 2026).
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
      "/bakery/sections",
      "/bakery/demands",
      "/bakery/my-section",
      "/staff",
      "/bakery/performance",
    ],
  );
  for (const href of BAKERY_NAV_ALLOWLIST) {
    assert.equal(isBakeryNavAllowed(href), true, href);
    assert.equal(navHiddenByBusinessType(href, "bakery"), false, href);
  }
  // The bakery sidebar keeps the whole restaurant suite hidden.
  // Branches is NOT hidden by the business-type allowlist any more
  // (Dec 8, 2026 — it arrives via the retail spread): a bakery
  // still never sees it because the shell gates it behind the
  // `multi_branch` feature key and the gate forces that key OFF
  // for a bakery (single-shop). Departments renders for a bakery
  // (D2 correction, spec §7 Q8).
  for (const href of ["/till", "/orders", "/menu", "/kds", "/staff/roster", "/future-module"]) {
    assert.equal(navHiddenByBusinessType(href, "bakery"), true, href);
  }
  assert.equal(gateFeatureKey("multi_branch", true, "bakery"), false);
  assert.equal(navHiddenByBusinessType("/retail/departments", "bakery"), false);
  assert.equal(isBakeryNavAllowed("/till"), false);
});

test("department-store nav allowlist is the retail allowlist (now including Departments) plus Branches, and the Phase 3 roster entries (Staff, Roster)", () => {
  assert.deepEqual(
    [...DEPARTMENT_NAV_ALLOWLIST],
    [
      ...RETAIL_NAV_ALLOWLIST.filter((h) => h !== "/assistant" && h !== "/feedback"),
      // "/retail/departments" AND "/retail/branches" both arrive
      // via the retail spread (departments Dec 7, 2026;
      // branches Dec 8, 2026).
      "/staff",
      "/staff/roster",
    ],
  );
  for (const href of DEPARTMENT_NAV_ALLOWLIST) {
    assert.equal(isDepartmentNavAllowed(href), true, href);
    assert.equal(navHiddenByBusinessType(href, "department_store"), false, href);
  }
  // The restaurant suite stays hidden for a department store, and
  // the bakery's own pages are not its sidebar either.
  for (const href of ["/till", "/orders", "/menu", "/kds", "/bakery/karkhana", "/bakery/raw-materials", "/future-module"]) {
    assert.equal(navHiddenByBusinessType(href, "department_store"), true, href);
  }
  assert.equal(isDepartmentNavAllowed("/bakery/karkhana"), false);
  assert.equal(isDepartmentNavAllowed("/bakery/raw-materials"), false);
});

test("bakery and department_store navs hide the whole restaurant suite, incl. Till, Orders and Menu", () => {
  // Help (AI Assistant + Feedback) is retail same-to-same for a
  // bakery since Dec 22, 2026; a department store still hides it.
  assert.equal(navHiddenByBusinessType("/assistant", "bakery"), false);
  assert.equal(navHiddenByBusinessType("/feedback", "bakery"), false);
  assert.equal(navHiddenByBusinessType("/assistant", "department_store"), true);
  assert.equal(navHiddenByBusinessType("/feedback", "department_store"), true);
  const hiddenForBoth = [
    "/till",
    "/orders",
    "/menu",
    "/kds",
    "/waiter",
    "/rider",
    "/delivery",
    "/reservations",
    "/owner-dashboard",
    "/reports",
    "/customers",
    "/accounting",
    "/inventory",
    "/loyalty",
    "/promotions",
    "/settings",
  ];
  for (const href of hiddenForBoth) {
    assert.equal(navHiddenByBusinessType(href, "bakery"), true, `bakery ${href}`);
    assert.equal(navHiddenByBusinessType(href, "department_store"), true, `dept ${href}`);
  }
  // Payroll & HR (owner bug, Dec 3 2026) — the platform payroll is
  // exposed to the WHOLE retail family (owner + accountant only,
  // via AppShell NAV_ROLES — the finance-privacy lockdown is
  // untouched). It rides the retail allowlist, so bakery and
  // department_store inherit it through the spread.
  assert.equal(navHiddenByBusinessType("/payroll", "retail"), false, "retail /payroll");
  assert.equal(navHiddenByBusinessType("/payroll", "bakery"), false, "bakery /payroll");
  assert.equal(navHiddenByBusinessType("/payroll", "department_store"), false, "dept /payroll");
  assert.equal(isRetailNavAllowed("/payroll"), true);
  assert.equal(isBakeryNavAllowed("/payroll"), true);
  assert.equal(isDepartmentNavAllowed("/payroll"), true);
  // Fail-closed: a module that does not exist yet is hidden too.
  assert.equal(navHiddenByBusinessType("/future-module", "bakery"), true);
  assert.equal(navHiddenByBusinessType("/retail/future", "bakery"), true);
  assert.equal(navHiddenByBusinessType("/future-module", "department_store"), true);
});

test("D2: a bakery / department-store cashier may open their own day-close and dashboard — retail cashiers may not", () => {
  for (const type of ["bakery", "department_store"] as const) {
    assert.equal(navCashierDayViewAllowed("/retail/day-close", "cashier", type), true, type);
    assert.equal(navCashierDayViewAllowed("/retail/dashboard", "cashier", type), true, type);
    // Only those two entries — not the counter (already open to
    // cashiers by NAV_ROLES), not stock, not departments.
    assert.equal(navCashierDayViewAllowed("/retail/counter", "cashier", type), false, type);
    assert.equal(navCashierDayViewAllowed("/retail/stock", "cashier", type), false, type);
    assert.equal(navCashierDayViewAllowed("/retail/departments", "cashier", type), false, type);
  }
  // Plain retail (and restaurant/desi) cashiers get neither.
  for (const type of ["retail", "restaurant", "desi_restaurant"] as const) {
    assert.equal(navCashierDayViewAllowed("/retail/day-close", "cashier", type), false, type);
    assert.equal(navCashierDayViewAllowed("/retail/dashboard", "cashier", type), false, type);
  }
  // Owners/supervisors never need the extension (NAV_ROLES covers
  // them); other roles never get it.
  assert.equal(navCashierDayViewAllowed("/retail/day-close", "owner", "bakery"), false);
  assert.equal(navCashierDayViewAllowed("/retail/day-close", "supervisor", "department_store"), false);
  assert.equal(navCashierDayViewAllowed("/retail/day-close", "accountant", "bakery"), false);
  assert.equal(navCashierDayViewAllowed("/retail/day-close", null, "bakery"), false);
  assert.equal(navCashierDayViewAllowed("/retail/day-close", "cashier", null), false);
});

test("navPayrollManagerAllowed: retail supervisor sees Payroll & HR, nobody else gains it", () => {
  for (const type of ["retail", "bakery", "department_store"] as const) {
    assert.equal(navPayrollManagerAllowed("/payroll", "supervisor", type), true, type);
  }
  // Restaurant supervisors never see it (Oct-22 lockdown).
  assert.equal(navPayrollManagerAllowed("/payroll", "supervisor", "restaurant"), false);
  assert.equal(navPayrollManagerAllowed("/payroll", "supervisor", "desi_restaurant"), false);
  // Only the supervisor needs the extension; only /payroll is covered.
  assert.equal(navPayrollManagerAllowed("/payroll", "owner", "retail"), false);
  assert.equal(navPayrollManagerAllowed("/payroll", "accountant", "retail"), false);
  assert.equal(navPayrollManagerAllowed("/payroll", "cashier", "retail"), false);
  assert.equal(navPayrollManagerAllowed("/owner-dashboard", "supervisor", "retail"), false);
  assert.equal(navPayrollManagerAllowed("/payroll", null, "retail"), false);
  assert.equal(navPayrollManagerAllowed("/payroll", "supervisor", null), false);
});
