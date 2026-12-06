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
import { fetchBakePlan } from "@/lib/bakery-p1-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// GET /api/bakery/bake-plan/[id] — one plan with its lines.
async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "production");
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const { id } = await params;
  try {
    const plan = await withTenant(session.tenantId, (client) =>
      fetchBakePlan(client, id),
    );
    if (!plan) return error(404, "Bake plan not found");
    return NextResponse.json({ plan });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
