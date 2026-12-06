// Server-side desi menu-field gating (043) — the ONE place that
// decides whether the desi menu fields (kitchen_section under
// desi_kitchen_sections, is_signature under desi_signature) exist
// for the tenant in whose RLS context the caller is running.
//
// The rule (Step B contract): BOTH conditions must hold —
//   1. the tenant's business_type is "desi_restaurant", AND
//   2. the field's feature key is effectively ON.
// lib/features' gate already forces the desi keys off for every
// non-desi tenant; the explicit business-type check here is the
// second lock, so a future gate change cannot leak the fields on
// its own. Every other tenant gets both flags false, and callers
// treat false as "the columns do not exist" — no writes, no reads,
// responses byte-identical to before 043.
import type { PoolClient } from "pg";
import { coerceBusinessType } from "@/lib/business-type";
import { featureEnabledInContext } from "@/lib/features";
import type { DesiMenuFlags } from "@/lib/desi-menu";

export type { DesiMenuFlags } from "@/lib/desi-menu";

export const DESI_MENU_OFF: DesiMenuFlags = {
  kitchenSections: false,
  signature: false,
};

/** The desi menu flags inside an open tenant RLS context. */
export async function desiMenuFlagsInContext(
  client: PoolClient,
): Promise<DesiMenuFlags> {
  // RLS confines this read to the context's own tenant row (the same
  // trick featureEnabledInContext uses for its gate).
  const bt = await client.query<{ business_type: string | null }>(
    "SELECT business_type FROM tenants",
  );
  if (coerceBusinessType(bt.rows[0]?.business_type) !== "desi_restaurant") {
    return DESI_MENU_OFF;
  }
  const [kitchenSections, signature] = await Promise.all([
    featureEnabledInContext(client, "desi_kitchen_sections"),
    featureEnabledInContext(client, "desi_signature"),
  ]);
  return { kitchenSections, signature };
}
