// Desi / Fastfood Restaurant TEMPLATE (084, Oct 2026) — the
// canonical preset a new desi restaurant is onboarded with.
//
// Owner order, 25 Oct 2026 (~05:13 PKT): when a desi restaurant is
// created from the platform admin panel, ALL its features come in
// automatically. The values here are verified from KKR's OWN live
// DB asantech_pos_kkr (kkrrestaurant, the reference desi tenant) —
// features + generic settings only, never KKR-specific branding or
// data (no receipt header, no address, no menu, no brand colour:
// brand_color stays NULL so the code default #F97316 applies,
// lib/brand-color.ts DEFAULT_BRAND_COLOR).
//
// The migration is the authority at creation time:
// infra/db/init/084_desi_template.sql applies this same preset
// inside provision_tenant (one transaction with provisioning), and
// the SQL must mirror these constants — the unit tests
// (lib/desi-template.test.ts) pin both the lists and the counts.
// Cross-reference: migration 084's header carries the same table.
//
//   ON  (20): the restaurant core + the desi pack, exactly as KKR
//              holds them — including desi_buffet and
//              desi_special_orders, which are ON in KKR's live rows
//              even though lib/feature-keys.ts calls them
//              "registered-only Phase 2 keys". KKR's live rows win.
//   OFF (4):  the retail pack only.
//   ABSENT:   desi_section_inventory has NO row in KKR
//              (absence-means-enabled for desi) — the template
//              writes no row for it, so it must NOT appear here.
//   TAX:      KKR has ZERO tax_profiles rows (its receipts show
//              tax 0) — the template seeds NO tax profile. No GST
//              18% row is invented.

import type { FeatureKey } from "@/lib/feature-keys";

/** The 20 features a template desi tenant gets ON. */
export const DESI_TEMPLATE_FEATURES_ON: readonly FeatureKey[] = [
  "accounting",
  "ai",
  "customers",
  "desi_buffet",
  "desi_signature",
  "desi_special_orders",
  "desi_kitchen_sections",
  "desi_till_layout",
  "feedback",
  "inventory",
  "kds",
  "loyalty",
  "online_store",
  "payroll",
  "promotions",
  "reports",
  "reservations",
  "rider",
  "staff_self_orders",
  "waiter",
] as const;

/** The 4 features a template desi tenant gets OFF (the retail pack). */
export const DESI_TEMPLATE_FEATURES_OFF: readonly FeatureKey[] = [
  "retail_catalog",
  "retail_counter",
  "udhaar",
  "wholesale",
] as const;

/** The template's full feature map: every key the template writes,
 *  with its stored value. Keys NOT in this map are never written by
 *  the template (desi_section_inventory stays absence-means-enabled). */
export const DESI_TEMPLATE_FEATURES: Readonly<Record<FeatureKey, boolean>> =
  Object.freeze({
    ...Object.fromEntries(
      DESI_TEMPLATE_FEATURES_ON.map((k) => [k, true]),
    ),
    ...Object.fromEntries(
      DESI_TEMPLATE_FEATURES_OFF.map((k) => [k, false]),
    ),
  } as Record<FeatureKey, boolean>);

/** Generic settings the template stamps (KKR-verified). Currency
 *  PKR / Rs and 80mm paper are the provision defaults too, but the
 *  template sets them explicitly so the preset survives a default
 *  change. brand_color is deliberately ABSENT — NULL in the DB,
 *  which the code reads as the default #F97316. */
export const DESI_TEMPLATE_SETTINGS = {
  kitchenMode: "paper",
  chargesDineInOnly: true,
  desiStickyPanel: true,
  currencyCode: "PKR",
  currencySymbol: "Rs",
  receiptPaperWidthMm: 80,
} as const;

/** The one service charge the template seeds (KKR-verified,
 *  identical in KKR's DB and the shared DB). */
export const DESI_TEMPLATE_SERVICE_CHARGE = {
  name: "Service Charge",
  chargeType: "percent",
  valuePercent: 8.0,
  appliesTo: "all",
  isActive: true,
  sortOrder: 0,
} as const;

/** Day-one dining structure on the Main Branch (the generic
 *  minimum — KKR itself has 3 floors / 8 tables). */
export const DESI_TEMPLATE_FLOOR = { name: "Main Hall", sortOrder: 0 } as const;

export const DESI_TEMPLATE_TABLES: readonly {
  name: string;
  seats: number;
  sortOrder: number;
}[] = [
  { name: "T1", seats: 4, sortOrder: 0 },
  { name: "T2", seats: 4, sortOrder: 1 },
  { name: "T3", seats: 4, sortOrder: 2 },
  { name: "T4", seats: 4, sortOrder: 3 },
] as const;

/** The template stamp value written to tenants.template. */
export const DESI_TEMPLATE_VALUE = "desi_restaurant" as const;

/** Is this tenants.template value the Desi Restaurant template? */
export function isDesiTemplate(template: unknown): boolean {
  return template === DESI_TEMPLATE_VALUE;
}

/** Read-only label for the platform TenantDetail "Template" row:
 *  "Desi Restaurant template" for a template tenant, "—" otherwise. */
export function desiTemplateLabel(template: unknown): string {
  return isDesiTemplate(template) ? "Desi Restaurant template" : "—";
}
