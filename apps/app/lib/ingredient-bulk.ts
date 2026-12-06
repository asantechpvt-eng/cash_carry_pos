/**
 * Train 41 (G7) — the bulk-edit request contract for ingredients.
 *
 * The Ingredients list lets the owner/supervisor tick many rows and
 * apply ONE change to all of them (set section / set category / set
 * usual vendor / deactivate). This module is the single place that
 * request body is validated, shared by the bulk route — the field
 * rules are exactly the single-edit rules: category goes through
 * parseCustomFields (the same validation POST/PUT use), section and
 * vendor are a uuid or an explicit null (clear), and "absent key"
 * always means "leave that field alone" so a bulk call can change
 * one field without resending the rest.
 */

import { parseCustomFields } from "./inventory-custom.ts";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One bulk edit can touch at most this many ingredients — far above
 *  any real tenant's list (KKR: 111), small enough that a runaway
 *  request can never turn into an unbounded update. */
export const MAX_BULK_INGREDIENTS = 500;

export interface BulkIngredientChanges {
  /** Column-ready values; an absent key leaves the column alone. */
  section_id?: string | null;
  supplier_id?: string | null;
  category?: string | null;
  is_active?: boolean;
}

export type BulkEditParse =
  | { ok: true; ids: string[]; changes: BulkIngredientChanges }
  | { ok: false; error: string };

function parseIdRef(
  body: Record<string, unknown>,
  key: "sectionId" | "supplierId",
  label: string,
): { value?: string | null } | { error: string } {
  if (!(key in body)) return {};
  const v = body[key];
  if (v === null) return { value: null };
  if (typeof v === "string" && UUID_RE.test(v)) return { value: v };
  return { error: `${label} must be an id or null` };
}

export function parseBulkEditRequest(
  body: Record<string, unknown>,
): BulkEditParse {
  const rawIds = body.ids;
  if (!Array.isArray(rawIds) || rawIds.length === 0) {
    return { ok: false, error: "Select at least one ingredient" };
  }
  if (rawIds.length > MAX_BULK_INGREDIENTS) {
    return {
      ok: false,
      error: `One bulk edit can cover at most ${MAX_BULK_INGREDIENTS} ingredients`,
    };
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawIds) {
    if (typeof raw !== "string" || !UUID_RE.test(raw)) {
      return { ok: false, error: "Every selected ingredient must have a valid id" };
    }
    if (!seen.has(raw)) {
      seen.add(raw);
      ids.push(raw);
    }
  }

  const changes: BulkIngredientChanges = {};

  const section = parseIdRef(body, "sectionId", "sectionId");
  if ("error" in section) return { ok: false, error: section.error };
  if (section.value !== undefined) changes.section_id = section.value;

  const supplier = parseIdRef(body, "supplierId", "supplierId");
  if ("error" in supplier) return { ok: false, error: supplier.error };
  if (supplier.value !== undefined) changes.supplier_id = supplier.value;

  if ("category" in body) {
    // The exact validation the create/edit routes apply (054):
    // a trimmed string of at most 60 characters, or null/"" to clear.
    const custom = parseCustomFields({ category: body.category });
    if ("error" in custom) return { ok: false, error: custom.error };
    changes.category = (custom.out.category as string | null) ?? null;
  }

  if ("deactivate" in body) {
    if (typeof body.deactivate !== "boolean") {
      return { ok: false, error: "deactivate must be true or false" };
    }
    if (body.deactivate) changes.is_active = false;
  }

  if (Object.keys(changes).length === 0) {
    return { ok: false, error: "Pick at least one change to apply" };
  }
  return { ok: true, ids, changes };
}
