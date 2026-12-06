import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  error,
  readJson,
  requireBakeryTenant,
  requireFeature,
  requireSession,
  unauthorized,
  type SessionClaims,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { parseCakeSizePatch } from "@/lib/bakery-cake-matrix";
import { updateCakeSize } from "@/lib/bakery-p1-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// PATCH /api/bakery/cake-matrix/sizes/[id] — rename / reprice /
// deactivate a cake size. Deactivating never deletes history:
// old orders keep their snapshot.
async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_advance_orders");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "advance_orders");
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseCakeSizePatch(body);
  if ("error" in parsed) return badRequest(parsed.error);
  const { id } = await params;
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      updateCakeSize(client, session, id, parsed.patch),
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ size: outcome.value });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
