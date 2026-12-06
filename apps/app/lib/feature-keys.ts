// Per-tenant feature keys — the platform's package switches.
// Client-safe (no imports): the platform UI, the tenant AppShell and
// the server-side enforcement all share this one list.
//
// A feature key names a whole module / route family. The always-on
// core (auth, home, till, orders, menu, settings) deliberately has NO
// key: it can never be switched off, so a restaurant can never be
// locked out of selling. Semantics in the database are
// absence-means-enabled (see infra/db/init/013_tenant_features.sql):
// a key with no stored row is ON.

export const FEATURE_KEYS = [
  "kds",
  "waiter",
  "rider",
  "online_store",
  "loyalty",
  "accounting",
  "inventory",
  "payroll",
  "customers",
  "reports",
  "ai",
  "reservations",
  "promotions",
  "feedback",
  // Staff Self Orders (052): a staff member punches an order from
  // their own login; it waits pending until the cashier confirms it
  // into a sale paid by the salary-deduction tender. A restaurant-
  // family module (see RESTAURANT_ONLY_FEATURE_KEYS in
  // lib/business-type.ts): the retail counter never sees it.
  "staff_self_orders",
  // Retail pack (035, Retail POS C1). These keys only ever take
  // effect inside a tenant whose business_type is "retail" — the
  // business-type gate (lib/business-type.ts) runs FIRST and forces
  // them off for restaurants, because under absence-means-enabled
  // a restaurant (which has no retail rows) would otherwise read
  // every retail module as ON. Within a retail tenant they switch
  // the retail modules individually, like any other key.
  "retail_counter",
  "retail_catalog",
  "udhaar",
  "wholesale",
  // Desi Restaurant pack (042, Desi Restaurant Pack Phase 1). Desi
  // keys only take effect for business_type desi_restaurant; the
  // business-type gate (lib/business-type.ts) runs FIRST and forces
  // them off for restaurant and retail tenants, because under
  // absence-means-enabled a non-desi tenant (which has no desi rows)
  // would otherwise read every desi module as ON. Within a desi
  // tenant they switch the desi modules individually.
  // desi_till_layout is implemented: the Costco-style till layout
  // (Desi Till Layout spec, Oct 2026) for desi tenants only — OFF
  // falls back to the standard till. Note: desi_special_orders and
  // desi_buffet are registered-only Phase 2 keys (no module yet) —
  // they exist here so the platform can seed them OFF for desi
  // tenants until Phase 2 ships.
  "desi_kitchen_sections",
  "desi_signature",
  "desi_till_layout",
  "desi_special_orders",
  "desi_buffet",
  // Section inventory + stock demands (069): kitchen sections,
  // per-ingredient home section + usual vendor, staff section
  // assignment, the demand (requisition) flow and the section
  // consumption report. Implemented — for desi tenants it stays
  // absence-means-enabled like the other implemented desi keys.
  "desi_section_inventory",
  // Bakery + Department Store pack (144, Phase B/D1). These keys
  // only ever take effect inside a tenant whose business_type is
  // "bakery" or "department_store" — the business-type gate
  // (lib/business-type.ts) runs FIRST and forces them off for
  // restaurant, retail and desi tenants, because under
  // absence-means-enabled a tenant with no rows for a key would
  // otherwise read every new module as ON. Within their own type
  // they switch the modules individually, like any other key.
  //   bakery_karkhana — the karkhana (factory/production) module,
  //     bakery only (the module itself ships in D4; the key + gate
  //     land in D1 so nothing can leak early).
  //   bakery_advance_orders — advance / cake orders, bakery only
  //     (module ships in D5).
  //   departments — the departments module: bakery + department_
  //     store only; plain retail stays OFF so retail does not change.
  //   multi_branch — chain behaviour: branch-scoped stock, branch
  //     picker, consolidated reports; department_store only (a
  //     bakery is single-shop, so it stays OFF there).
  "bakery_karkhana",
  "bakery_advance_orders",
  "departments",
  "multi_branch",
] as const;

export type FeatureKey = (typeof FEATURE_KEYS)[number];

export const FEATURE_LABELS: Record<FeatureKey, string> = {
  kds: "Kitchen (KDS)",
  waiter: "Waiter — Tables",
  rider: "Rider",
  online_store: "Online Store",
  loyalty: "Loyalty & Coupons",
  accounting: "Accounting",
  inventory: "Inventory",
  payroll: "Payroll & HR",
  customers: "Customers",
  reports: "Reports",
  ai: "AI Assistant & Smart Alerts",
  reservations: "Reservations",
  promotions: "Promotions",
  feedback: "Customer Feedback",
  staff_self_orders: "Staff Self Orders",
  retail_counter: "Sale And Return",
  retail_catalog: "Product Definition",
  udhaar: "Credit (Customer Ledger)",
  wholesale: "Wholesale",
  desi_kitchen_sections: "Desi Kitchen Sections",
  desi_signature: "Desi Signature Items",
  desi_till_layout: "Desi Till Layout",
  desi_special_orders: "Desi Special Orders (Phase 2)",
  desi_buffet: "Desi Buffet (Phase 2)",
  desi_section_inventory: "Desi Section Inventory & Demands",
  bakery_karkhana: "Bakery Karkhana (Production)",
  bakery_advance_orders: "Bakery Advance Orders",
  departments: "Departments",
  multi_branch: "Multi-Branch Chain",
};

export type FeatureSet = Record<FeatureKey, boolean>;

export function isFeatureKey(value: unknown): value is FeatureKey {
  return (
    typeof value === "string" &&
    (FEATURE_KEYS as readonly string[]).includes(value)
  );
}

/** The default set: everything on (the absence-means-enabled rule). */
export function allFeaturesEnabled(): FeatureSet {
  return Object.fromEntries(FEATURE_KEYS.map((k) => [k, true])) as FeatureSet;
}

/** Overlay stored rows onto the all-enabled default. */
export function featureSetFromRows(
  rows: { feature_key: string; enabled: boolean }[],
): FeatureSet {
  const set = allFeaturesEnabled();
  for (const row of rows) {
    if (isFeatureKey(row.feature_key)) set[row.feature_key] = row.enabled;
  }
  return set;
}

/** Coerce an unknown JSON value into a stored-row list (for /api/me). */
export function coerceFeatureSet(value: unknown): FeatureSet | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const set = allFeaturesEnabled();
  for (const key of FEATURE_KEYS) {
    const v = (value as Record<string, unknown>)[key];
    if (typeof v === "boolean") set[key] = v;
  }
  return set;
}
