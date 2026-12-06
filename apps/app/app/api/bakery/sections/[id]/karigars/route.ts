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
import {
  assignKarigar,
  fetchKarigarUsers,
  unassignKarigar,
} from "@/lib/bakery-demand-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// A section's karigars (169) — one department per karigar. Owner /
// supervisor only: the assignment is what scopes a karigar to a
// department (their demands, their recipes, their stock).
const WRITE_ROLES = ["owner", "supervisor"] as const;

async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "sections");
}

// GET /api/bakery/sections/[id]/karigars — karigar-role users with
// their assigned department (the assign picker's list).
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, [...WRITE_ROLES]);
  if (roleDenied) return roleDenied;
  await params;
  const karigars = await withTenant(session.tenantId, (client) =>
    fetchKarigarUsers(client, session.tenantId),
  );
  return NextResponse.json({ karigars });
}

// POST /api/bakery/sections/[id]/karigars — { userId }
export async function POST(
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
  const userId = body.userId ?? body.user_id;
  if (typeof userId !== "string" || userId.length === 0)
    return badRequest("Choose the karigar to assign");
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      assignKarigar(client, session, id, userId),
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ assigned: outcome.value }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

// DELETE /api/bakery/sections/[id]/karigars?userId=… — unassign.
export async function DELETE(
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
  const userId = new URL(req.url).searchParams.get("userId");
  if (!userId) return badRequest("Choose the karigar to remove");
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      unassignKarigar(client, session, id, userId),
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ removed: outcome.value });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
