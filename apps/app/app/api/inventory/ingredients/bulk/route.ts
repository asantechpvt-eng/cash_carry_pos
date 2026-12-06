import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  readJson,
  requireRole,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { parseBulkEditRequest } from "@/lib/ingredient-bulk";
import { buildUpdate, pgErrorResponse } from "@/lib/pg-errors";

/**
 * POST /api/inventory/ingredients/bulk — Train 41 (G7): apply ONE
 * change to many ingredients at once (set section / set category /
 * set usual vendor / deactivate). The list's per-row edits stay the
 * fine tool; this is the tagging broom — the request is validated by
 * lib/ingredient-bulk under exactly the single-edit field rules, the
 * write is ONE update inside the tenant transaction, and every
 * touched ingredient gets its own audit row.
 *
 * Same gate as every ingredient write: owner/supervisor + the
 * inventory feature. Nobody gains a power here that a single edit
 * does not already give them.
 */
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "inventory");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseBulkEditRequest(body);
  if (!parsed.ok) return badRequest(parsed.error);
  const { ids, changes } = parsed;

  type BulkOutcome = { error: string } | { updated: number };
  try {
    const outcome: BulkOutcome = await withTenant(session.tenantId, async (client): Promise<BulkOutcome> => {
      // Referenced tags must exist in THIS tenant (RLS makes another
      // tenant's row invisible, so a foreign id reads as missing) —
      // checked up front so the answer names the problem instead of
      // surfacing as a raw foreign-key error mid-update.
      if (typeof changes.section_id === "string") {
        const s = await client.query(
          "SELECT id FROM inventory_sections WHERE id = $1",
          [changes.section_id],
        );
        if (s.rowCount === 0) {
          return { error: "That section does not exist in this restaurant" };
        }
      }
      if (typeof changes.supplier_id === "string") {
        const s = await client.query("SELECT id FROM suppliers WHERE id = $1", [
          changes.supplier_id,
        ]);
        if (s.rowCount === 0) {
          return { error: "That supplier does not exist in this restaurant" };
        }
      }
      // Every selected id must be a live row of this tenant — a stale
      // selection (a row deactivated/deleted in another tab) refuses
      // the whole edit rather than silently applying to fewer rows.
      const found = await client.query<{ id: string }>(
        "SELECT id FROM ingredients WHERE id = ANY($1::uuid[])",
        [ids],
      );
      if (found.rowCount !== ids.length) {
        return {
          error:
            "Some selected ingredients are no longer there — refresh the list and tick again",
        };
      }
      const { sets, values } = buildUpdate({ ...changes });
      values.push(ids);
      const res = await client.query(
        `UPDATE ingredients SET ${sets.join(", ")}, updated_at = now()
          WHERE id = ANY($${values.length}::uuid[])`,
        values,
      );
      // One audit row per ingredient (the design's rule): the bulk
      // history of any single ingredient reads exactly like its
      // single-edit history — what changed, applied in one sweep.
      for (const id of ids) {
        await audit(client, session, "inventory.ingredient.bulk_update", "ingredient", id, {
          ...changes,
          via: "bulk",
          selection_size: ids.length,
        });
      }
      return { updated: res.rowCount ?? 0 };
    });
    if ("error" in outcome) return badRequest(outcome.error);
    return NextResponse.json({ updated: outcome.updated });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
