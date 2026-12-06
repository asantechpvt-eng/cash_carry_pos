import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  error,
  requireBakeryTenant,
  requireFeature,
  requireSession,
  unauthorized,
  type SessionClaims,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { cancelBakePlan } from "@/lib/bakery-p1-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// POST /api/bakery/bake-plan/[id]/cancel — drop a draft plan.
// An applied or cancelled plan never moves again.
async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "production");
}

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const { id } = await params;
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      cancelBakePlan(client, session, id),
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ plan: outcome.value });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
