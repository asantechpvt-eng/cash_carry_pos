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
import { parseDeliveryAssignBody } from "@/lib/bakery-deliveries";
import { assignDeliveryRider } from "@/lib/bakery-p1-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// POST /api/bakery/deliveries/[id]/assign — put a rider on a
// scheduled delivery: { riderId }. A delivery that is out,
// delivered or failed cannot be re-assigned.
async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_advance_orders");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "advance_orders");
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseDeliveryAssignBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  const { id } = await params;
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      assignDeliveryRider(client, session, id, parsed.assign.riderId),
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ delivery: outcome.value });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
