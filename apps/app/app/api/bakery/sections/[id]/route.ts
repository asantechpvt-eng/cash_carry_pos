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
import { setDepartmentProductionSection } from "@/lib/bakery-demand-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// One section (169) — PATCH toggles whether the department is a
// production section (a packaged-goods department such as General
// Store is switched OFF: no demands, no recipes, no stock issues).
// Owner / supervisor only.
const WRITE_ROLES = ["owner", "supervisor"] as const;

async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "sections");
}

// PATCH /api/bakery/sections/[id] — { isProductionSection: boolean }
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
  const { id } = await params;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const raw =
    body.isProductionSection ?? body.is_production_section;
  if (typeof raw !== "boolean")
    return badRequest("isProductionSection must be true or false");
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      setDepartmentProductionSection(client, session, id, raw),
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ section: outcome.value });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
