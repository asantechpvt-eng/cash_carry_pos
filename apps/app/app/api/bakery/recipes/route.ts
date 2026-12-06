import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  error,
  readJson,
  requireBakeryTenant,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { parseRecipeBody } from "@/lib/bakery-recipes";
import { createRecipe, fetchRecipes } from "@/lib/bakery-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// Bakery recipes (148, Phase B/D4) — the karkhana BOM. Gated on
// requireBakeryTenant FIRST (department_store / retail /
// restaurant sessions get 403 here), then the bakery_karkhana
// feature key. Reads: owner/supervisor/karigar; writes:
// owner/supervisor/karigar (the karigar is the production lead —
// there is no separate karigar-lead role string in this codebase).
const READ_ROLES = ["owner", "supervisor", "karigar"] as const;
const WRITE_ROLES = ["owner", "supervisor", "karigar"] as const;

// GET /api/bakery/recipes — every recipe with its lines + cost preview.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "recipes");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...READ_ROLES]);
  if (denied) return denied;
  const includeInactive =
    new URL(req.url).searchParams.get("includeInactive") === "true";
  // 169 — filter by department (section): a UUID, or "none" for
  // recipes with no department.
  const deptParam = new URL(req.url).searchParams.get("departmentId");
  const departmentId =
    deptParam === "none" ? null : deptParam === null ? undefined : deptParam;
  const recipes = await withTenant(session.tenantId, (client) =>
    fetchRecipes(client, session.tenantId, { includeInactive, departmentId }),
  );
  return NextResponse.json({ recipes });
}

// POST /api/bakery/recipes — create one:
//   { name, finishedProductId, yieldQty, yieldUnit?, notes?, isActive?, lines: [{ ingredientProductId, qtyPerYield, unit?, isOptional? }] }
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "recipes");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...WRITE_ROLES]);
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseRecipeBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      createRecipe(client, session, parsed.recipe),
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ recipe: outcome.value }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
