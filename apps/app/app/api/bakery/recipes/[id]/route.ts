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
  type SessionClaims,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { parseRecipePatch } from "@/lib/bakery-recipes";
import { deleteRecipe, fetchRecipe, updateRecipe } from "@/lib/bakery-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// Bakery recipe detail (148, Phase B/D4) — same gates as the list
// route. PATCH replaces fields/lines whole; a recipe with
// production orders cannot be deleted (deactivate it instead).
// Changing a recipe never rewrites history: production orders
// snapshot the lines at START.
const READ_ROLES = ["owner", "supervisor", "karigar"] as const;
const WRITE_ROLES = ["owner", "supervisor", "karigar"] as const;

async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "recipes");
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, [...READ_ROLES]);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  const recipe = await withTenant(session.tenantId, (client) =>
    fetchRecipe(client, session.tenantId, id),
  );
  if (!recipe) return error(404, "Recipe not found");
  return NextResponse.json({ recipe });
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, [...WRITE_ROLES]);
  if (roleDenied) return roleDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseRecipePatch(body);
  if ("error" in parsed) return badRequest(parsed.error);
  const { id } = await params;
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      updateRecipe(client, session, id, parsed.patch),
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ recipe: outcome.value });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, [...WRITE_ROLES]);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      deleteRecipe(client, session, id),
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ deleted: true });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
