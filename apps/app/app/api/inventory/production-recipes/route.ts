import { NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  optString,
  readJson,
  reqString,
} from "@/lib/api";
import { parseQty } from "@/lib/inventory";
import {
  fetchProductionRecipes,
  inventoryGate,
  presentProductionRecipe,
  PRODUCTION_RECIPE_SQL,
} from "@/lib/inventory-extras";
import { pgErrorResponse } from "@/lib/pg-errors";

interface RecipeBody {
  name: string;
  outputIngredientId: string;
  outputQtyBase: number;
  notes: string | null;
  lines: { ingredientId: string; qtyBase: number }[];
}

function parseRecipeBody(body: Record<string, unknown>): RecipeBody | string {
  const name = reqString(body.name, 120);
  if (!name) return "Production recipe name is required";
  if (!isUuid(body.outputIngredientId)) return "outputIngredientId is required";
  const outputQtyBase = parseQty(body.outputQtyBase, {});
  if (outputQtyBase === null) {
    return "outputQtyBase must be above 0 (up to 3 decimals, in base units)";
  }
  const notes = optString(body.notes, 1000);
  if (notes === undefined) return "notes must be a string";
  if (!Array.isArray(body.lines) || body.lines.length === 0 || body.lines.length > 50) {
    return "lines must be a non-empty array (max 50) — a production recipe must consume something";
  }
  const lines: RecipeBody["lines"] = [];
  const seen = new Set<string>();
  for (let i = 0; i < body.lines.length; i++) {
    const raw = body.lines[i] as Record<string, unknown>;
    if (!raw || typeof raw !== "object" || !isUuid(raw.ingredientId)) {
      return `Line ${i + 1}: ingredientId is required`;
    }
    if (raw.ingredientId === body.outputIngredientId) {
      return `Line ${i + 1}: the output ingredient cannot also be an input`;
    }
    if (seen.has(raw.ingredientId)) return `Line ${i + 1}: ingredient listed twice`;
    seen.add(raw.ingredientId);
    const qty = parseQty(raw.qtyBase, {});
    if (qty === null) {
      return `Line ${i + 1}: quantity per batch must be above 0 (up to 3 decimals, in base units)`;
    }
    lines.push({ ingredientId: raw.ingredientId, qtyBase: qty });
  }
  return {
    name,
    outputIngredientId: body.outputIngredientId,
    outputQtyBase,
    notes,
    lines,
  };
}

async function validateIngredients(
  client: PoolClient,
  parsed: RecipeBody,
): Promise<string | null> {
  const out = await client.query(
    "SELECT id FROM ingredients WHERE id = $1 AND is_active = true",
    [parsed.outputIngredientId],
  );
  if (out.rowCount === 0) return "The output ingredient was not found (or is inactive)";
  for (const l of parsed.lines) {
    const ing = await client.query(
      "SELECT id FROM ingredients WHERE id = $1 AND is_active = true",
      [l.ingredientId],
    );
    if (ing.rowCount === 0) return "An input ingredient was not found (or is inactive)";
  }
  return null;
}

async function writeLines(
  client: PoolClient,
  tenantId: string,
  recipeId: string,
  parsed: RecipeBody,
) {
  await client.query("DELETE FROM production_recipe_lines WHERE recipe_id = $1", [recipeId]);
  for (const l of parsed.lines) {
    await client.query(
      `INSERT INTO production_recipe_lines (tenant_id, recipe_id, ingredient_id, qty_base)
       VALUES ($1,$2,$3,$4)`,
      [tenantId, recipeId, l.ingredientId, l.qtyBase],
    );
  }
}

// GET /api/inventory/production-recipes — every production recipe
// ("make X from Y") with its per-batch input lines.
export async function GET() {
  const { session, denied } = await inventoryGate();
  if (denied) return denied;
  const recipes = await withTenant(session.tenantId, (client) =>
    fetchProductionRecipes(client),
  );
  return NextResponse.json({ productionRecipes: recipes });
}

// POST /api/inventory/production-recipes — create a production
// recipe: one output ingredient + quantity per batch, plus the
// input lines one batch consumes.
export async function POST(req: Request) {
  const { session, denied } = await inventoryGate();
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseRecipeBody(body);
  if (typeof parsed === "string") return badRequest(parsed);
  try {
    const result = await withTenant(session.tenantId, async (client) => {
      const invalid = await validateIngredients(client, parsed);
      if (invalid) return invalid;
      const head = await client.query(
        `INSERT INTO production_recipes
           (tenant_id, name, output_ingredient_id, output_qty_base, notes)
         VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [session.tenantId, parsed.name, parsed.outputIngredientId, parsed.outputQtyBase, parsed.notes],
      );
      const recipeId = head.rows[0].id as string;
      await writeLines(client, session.tenantId, recipeId, parsed);
      await audit(client, session, "inventory.production_recipe.create", "production_recipe", recipeId, {
        name: parsed.name,
        lines: parsed.lines.length,
      });
      const res = await client.query(`${PRODUCTION_RECIPE_SQL} WHERE pr.id = $1`, [recipeId]);
      return presentProductionRecipe(res.rows[0]);
    });
    if (typeof result === "string") return badRequest(result);
    return NextResponse.json({ productionRecipe: result }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

// PUT /api/inventory/production-recipes — replace a recipe wholesale
// (header + lines), the same shape as PUT /api/inventory/recipes:
//   { id, name, outputIngredientId, outputQtyBase, notes?, lines }
// Lines are replaced in full; there is no partial line edit, so the
// saved recipe is always exactly what the form showed.
export async function PUT(req: Request) {
  const { session, denied } = await inventoryGate();
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isUuid(body.id)) return badRequest("id is required");
  const parsed = parseRecipeBody(body);
  if (typeof parsed === "string") return badRequest(parsed);
  const isActive =
    body.isActive === undefined ? undefined : body.isActive;
  if (isActive !== undefined && typeof isActive !== "boolean") {
    return badRequest("isActive must be a boolean");
  }
  try {
    const result = await withTenant(session.tenantId, async (client) => {
      const existing = await client.query(
        "SELECT id FROM production_recipes WHERE id = $1",
        [body.id],
      );
      if (existing.rowCount === 0) return "missing" as const;
      const invalid = await validateIngredients(client, parsed);
      if (invalid) return invalid;
      await client.query(
        `UPDATE production_recipes
            SET name = $2, output_ingredient_id = $3, output_qty_base = $4,
                notes = $5, is_active = COALESCE($6, is_active), updated_at = now()
          WHERE id = $1`,
        [body.id, parsed.name, parsed.outputIngredientId, parsed.outputQtyBase, parsed.notes, isActive ?? null],
      );
      await writeLines(client, session.tenantId, body.id as string, parsed);
      await audit(client, session, "inventory.production_recipe.update", "production_recipe", body.id as string, {
        name: parsed.name,
        lines: parsed.lines.length,
      });
      const res = await client.query(`${PRODUCTION_RECIPE_SQL} WHERE pr.id = $1`, [body.id]);
      return presentProductionRecipe(res.rows[0]);
    });
    if (result === "missing") return badRequest("Production recipe not found");
    if (typeof result === "string") return badRequest(result);
    return NextResponse.json({ productionRecipe: result });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
