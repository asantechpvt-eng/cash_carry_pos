// Desi menu fields (043, Desi Restaurant Pack Phase 1 Step B) — the
// ONE shared definition of the kitchen-section values, used by the
// menu item API validation (lib/item-payload.ts), the menu item form,
// the KDS board badges and the printed KOT slip grouping.
// Client-safe (no imports): the form, the KDS and the print slips all
// import this from the browser bundle, the API from the server.
//
// kitchen_section is meaningful ONLY for a desi_restaurant tenant
// whose desi_kitchen_sections feature is effectively on (and
// is_signature only under desi_signature): the server gates every
// read/write on that state (lib/desi-menu-server.ts) and never sends
// these fields to any other tenant, so nothing in this file needs to
// know about tenants.

/** The feature keys that control the two desi menu fields (042). */
export const DESI_KITCHEN_SECTIONS_KEY = "desi_kitchen_sections";
export const DESI_SIGNATURE_KEY = "desi_signature";

/**
 * Whether each desi menu field is live for a tenant — resolved
 * server-side from business_type + feature state
 * (lib/desi-menu-server.ts) and passed down to the payload parser,
 * the item store and the form. A false flag means "this field does
 * not exist": it is not written, not returned, not rendered.
 */
export interface DesiMenuFlags {
  /** menu_items.kitchen_section (desi_kitchen_sections). */
  kitchenSections: boolean;
  /** menu_items.is_signature (desi_signature). */
  signature: boolean;
}

/** Allowed kitchen_section values, in slip/board display order.
 *  NULL (unset) is not in the list — it READS as "general". */
export const KITCHEN_SECTIONS = [
  "karahi",
  "bbq",
  "tandoor",
  "rice",
  "chinese",
  "general",
] as const;

export type KitchenSection = (typeof KITCHEN_SECTIONS)[number];

export const KITCHEN_SECTION_LABELS: Record<KitchenSection, string> = {
  karahi: "Karahi",
  bbq: "BBQ",
  tandoor: "Tandoor",
  rice: "Rice",
  chinese: "Chinese",
  general: "General",
};

export function isKitchenSection(value: unknown): value is KitchenSection {
  return (
    typeof value === "string" &&
    (KITCHEN_SECTIONS as readonly string[]).includes(value)
  );
}

/** The section a stored value belongs to: NULL / unknown = general. */
export function kitchenSectionOf(value: unknown): KitchenSection {
  return isKitchenSection(value) ? value : "general";
}

/** Display label for a stored value (NULL/unset shows as General). */
export function kitchenSectionLabel(value: unknown): string {
  return KITCHEN_SECTION_LABELS[kitchenSectionOf(value)];
}

/**
 * Parse a request body's kitchenSection field (API validation):
 *   absent / null / blank string  -> { ok: true, value: null } (unset)
 *   one of the allowed values     -> { ok: true, value }
 *   anything else                 -> { ok: false } (the route 400s)
 * Matching is exact (lowercase) — the form only ever sends the
 * canonical values, and a loose match would hide client bugs.
 */
export function parseKitchenSection(
  value: unknown,
): { ok: true; value: KitchenSection | null } | { ok: false } {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value === "string" && value.trim() === "") {
    return { ok: true, value: null };
  }
  if (isKitchenSection(value)) return { ok: true, value };
  return { ok: false };
}

export interface KitchenSectionGroup<T> {
  section: KitchenSection;
  label: string;
  items: T[];
}

/**
 * Group lines by kitchen section for the printed KOT slip: groups in
 * the canonical KITCHEN_SECTIONS order (unset lines under General),
 * item order preserved within each group, empty groups omitted.
 */
export function groupByKitchenSection<T>(
  items: readonly T[],
  sectionOf: (item: T) => unknown,
): KitchenSectionGroup<T>[] {
  const buckets = new Map<KitchenSection, T[]>();
  for (const item of items) {
    const section = kitchenSectionOf(sectionOf(item));
    const bucket = buckets.get(section) ?? [];
    bucket.push(item);
    buckets.set(section, bucket);
  }
  const groups: KitchenSectionGroup<T>[] = [];
  for (const section of KITCHEN_SECTIONS) {
    const bucket = buckets.get(section);
    if (bucket && bucket.length > 0) {
      groups.push({ section, label: KITCHEN_SECTION_LABELS[section], items: bucket });
    }
  }
  return groups;
}
