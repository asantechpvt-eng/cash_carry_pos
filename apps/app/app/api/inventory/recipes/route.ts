import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  readJson,
  requireRole,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { parseQty, qtyNum } from "@/lib/inventory";
import {
  parseCustomDetails,
  type CustomDetail,
} from "@/lib/inventory-custom";
import { storedRecipeCostPaisa } from "@/lib/recipe-editor";
import { pgErrorResponse } from "@/lib/pg-errors";

const ZERO_UUID = "00000000-0000-0000-0000-000000000000";

const LIST_SQL = `
  SELECT r.id, r.menu_item_id, mi.name AS item_name,
         r.variant_id, iv.name AS variant_name,
         r.custom_details,
         r.created_at, r.updated_at,
         COALESCE((
           SELECT jsonb_agg(
                    jsonb_build_object(
                      'id', rl.id,
                      'kind', rl.kind,
                      'ingredient_id', rl.ingredient_id,
                      'ingredient_name', i.name,
                      'unit', i.unit,
                      'cost_per_unit_paisa', i.cost_per_unit_paisa,
                      'cost_rate_milli_paisa', i.cost_rate_milli_paisa,
                      'qty_per_unit', rl.qty_per_unit,
                      'custom_name', rl.custom_name,
                      'custom_unit', rl.custom_unit,
                      'custom_cost_paisa', rl.custom_cost_paisa)
                    ORDER BY COALESCE(i.name, rl.custom_name))
             FROM recipe_lines rl
             LEFT JOIN ingredients i ON i.id = rl.ingredient_id
            WHERE rl.recipe_id = r.id
         ), '[]'::jsonb) AS lines
    FROM recipes r
    JOIN menu_items mi ON mi.id = r.menu_item_id
    LEFT JOIN item_variants iv ON iv.id = r.variant_id
`;

interface LineJson {
  kind?: string;
  qty_per_unit: number | string;
  cost_per_unit_paisa?: number | null;
  /** The ingredient's exact milli-paisa rate (070), joined live —
   *  present() costs the recipe from it via storedRecipeCostPaisa. */
  cost_rate_milli_paisa?: number | null;
  custom_cost_paisa?: number | null;
  [k: string]: unknown;
}

function present(row: Record<string, unknown>) {
  const lines = (row.lines as LineJson[]) ?? [];
  const mapped = lines.map((l) => ({ ...l, qty_per_unit: qtyNum(l.qty_per_unit) }));
  return {
    ...row,
    custom_details: Array.isArray(row.custom_details) ? row.custom_details : [],
    lines: mapped,
    // Per-serving recipe cost (054): ingredient lines at the
    // ingredient's CURRENT exact milli-paisa rate (070, joined live
    // above, so a rate change is already in this figure) + "Other"
    // lines at their typed cost. Derived at read time, never stored
    // — display-only; COGS still comes from ledger movements alone.
    total_cost_paisa: storedRecipeCostPaisa(mapped),
  };
}

// GET /api/inventory/recipes[?itemId=] — every recipe with its lines.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  // Role gate (RBAC completion): inventory is owner/supervisor
  // only. Stock deduction itself happens server-side at payment
  // time, so no operational screen needs these endpoints.
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "inventory");
  if (featureDenied) return featureDenied;
  const itemId = new URL(req.url).searchParams.get("itemId");
  if (itemId !== null && !isUuid(itemId)) return badRequest("itemId is invalid");
  const rows = await withTenant(session.tenantId, async (client) => {
    const res = itemId
      ? await client.query(`${LIST_SQL} WHERE r.menu_item_id = $1 ORDER BY mi.name, iv.name NULLS FIRST`, [itemId])
      : await client.query(`${LIST_SQL} ORDER BY mi.name, iv.name NULLS FIRST`);
    return res.rows;
  });
  return NextResponse.json({ recipes: rows.map(present) });
}

// PUT /api/inventory/recipes — upsert the recipe for one item (or one
// variant of it) with a full replacement set of lines:
//   { itemId, variantId: null | uuid,
//     lines: [{ ingredientId, qtyPerUnit }
//             | { kind: "other", name, qtyPerUnit, unit, costPerUnitPaisa? }],
//     customDetails?: [{ label, value }] }
// Ingredient lines are quantities of BASE units per ONE sold unit.
// "Other" lines (054) are free-text components in their own unit with
// an optional per-unit cost: they count into the recipe's cost but
// NEVER deduct stock. An empty lines array is refused — to un-map an
// item, DELETE the recipe instead, so "mapped with an empty recipe"
// can never masquerade as coverage.
type ParsedLine =
  | { kind: "ingredient"; ingredientId: string; qtyPerUnit: number }
  | { kind: "other"; name: string; qtyPerUnit: number; unit: string; costPerUnitPaisa: number };

export async function PUT(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "inventory");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isUuid(body.itemId)) return badRequest("itemId is required");
  const variantId =
    body.variantId === undefined || body.variantId === null ? null : body.variantId;
  if (variantId !== null && !isUuid(variantId)) return badRequest("variantId is invalid");
  if (!Array.isArray(body.lines) || body.lines.length === 0 || body.lines.length > 50) {
    return badRequest("lines must be a non-empty array (max 50) — DELETE the recipe to un-map an item");
  }
  let customDetails: CustomDetail[] | null = null;
  if (body.customDetails !== undefined) {
    customDetails = parseCustomDetails(body.customDetails);
    if (customDetails === null) {
      return badRequest("customDetails must be an array of up to 10 { label, value } rows (label 1–60 chars, value up to 200)");
    }
  }
  const lines: ParsedLine[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < body.lines.length; i++) {
    const raw = body.lines[i] as Record<string, unknown>;
    if (!raw || typeof raw !== "object") {
      return badRequest(`Line ${i + 1}: a line must be an object`);
    }
    const qty = parseQty(raw.qtyPerUnit, {});
    if (qty === null) {
      return badRequest(`Line ${i + 1}: each recipe line needs an amount above 0 (up to 3 decimals)`);
    }
    if (raw.kind === "other") {
      const name = typeof raw.name === "string" ? raw.name.trim() : "";
      if (!name || name.length > 120) {
        return badRequest(`Line ${i + 1}: an Other item needs a name (up to 120 chars)`);
      }
      const unit = typeof raw.unit === "string" ? raw.unit.trim() : "";
      if (!unit || unit.length > 40) {
        return badRequest(`Line ${i + 1}: an Other item needs a unit (up to 40 chars)`);
      }
      let cost = 0;
      if (raw.costPerUnitPaisa !== undefined && raw.costPerUnitPaisa !== null) {
        if (
          typeof raw.costPerUnitPaisa !== "number" ||
          !Number.isInteger(raw.costPerUnitPaisa) ||
          raw.costPerUnitPaisa < 0 ||
          raw.costPerUnitPaisa > 100_000_000
        ) {
          return badRequest(`Line ${i + 1}: costPerUnitPaisa must be a whole number, 0 or more`);
        }
        cost = raw.costPerUnitPaisa;
      }
      lines.push({ kind: "other", name, qtyPerUnit: qty, unit, costPerUnitPaisa: cost });
      continue;
    }
    if (!isUuid(raw.ingredientId)) {
      return badRequest(`Line ${i + 1}: ingredientId is required`);
    }
    if (seen.has(raw.ingredientId)) {
      return badRequest(`Line ${i + 1}: ingredient listed twice`);
    }
    seen.add(raw.ingredientId);
    lines.push({ kind: "ingredient", ingredientId: raw.ingredientId, qtyPerUnit: qty });
  }

  try {
    const recipe = await withTenant(session.tenantId, async (client) => {
      const item = await client.query("SELECT id FROM menu_items WHERE id = $1", [body.itemId]);
      if (item.rowCount === 0) return null;
      if (variantId) {
        const v = await client.query(
          "SELECT id FROM item_variants WHERE id = $1 AND item_id = $2",
          [variantId, body.itemId],
        );
        if (v.rowCount === 0) return "variant" as const;
      }
      for (const l of lines) {
        if (l.kind !== "ingredient") continue;
        const ing = await client.query(
          "SELECT id FROM ingredients WHERE id = $1 AND is_active = true",
          [l.ingredientId],
        );
        if (ing.rowCount === 0) return "ingredient" as const;
      }
      const up = await client.query<{ id: string }>(
        `INSERT INTO recipes (tenant_id, menu_item_id, variant_id, custom_details)
         VALUES ($1, $2, $3, COALESCE($4::jsonb, '[]'::jsonb))
         ON CONFLICT (tenant_id, menu_item_id, (COALESCE(variant_id, '${ZERO_UUID}'::uuid)))
         DO UPDATE SET updated_at = now(),
                       custom_details = COALESCE($4::jsonb, recipes.custom_details)
         RETURNING id`,
        [
          session.tenantId, body.itemId, variantId,
          customDetails === null ? null : JSON.stringify(customDetails),
        ],
      );
      const recipeId = up.rows[0].id;
      await client.query("DELETE FROM recipe_lines WHERE recipe_id = $1", [recipeId]);
      for (const l of lines) {
        if (l.kind === "ingredient") {
          await client.query(
            `INSERT INTO recipe_lines (tenant_id, recipe_id, kind, ingredient_id, qty_per_unit)
             VALUES ($1,$2,'ingredient',$3,$4)`,
            [session.tenantId, recipeId, l.ingredientId, l.qtyPerUnit],
          );
        } else {
          await client.query(
            `INSERT INTO recipe_lines
               (tenant_id, recipe_id, kind, ingredient_id, qty_per_unit,
                custom_name, custom_unit, custom_cost_paisa)
             VALUES ($1,$2,'other',NULL,$3,$4,$5,$6)`,
            [session.tenantId, recipeId, l.qtyPerUnit, l.name, l.unit, l.costPerUnitPaisa],
          );
        }
      }
      await audit(client, session, "inventory.recipe.save", "menu_item", body.itemId as string, {
        recipe_id: recipeId,
        variant_id: variantId,
        lines: lines.length,
        other_lines: lines.filter((l) => l.kind === "other").length,
      });
      const res = await client.query(`${LIST_SQL} WHERE r.id = $1`, [recipeId]);
      return res.rows[0];
    });
    if (recipe === null) return badRequest("Menu item not found");
    if (recipe === "variant") return badRequest("Variant not found for this item");
    if (recipe === "ingredient") return badRequest("An ingredient was not found (or is inactive)");
    return NextResponse.json({ recipe: present(recipe as Record<string, unknown>) });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
