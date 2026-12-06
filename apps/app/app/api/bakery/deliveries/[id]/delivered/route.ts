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
import { parseDeliveryDeliveredBody } from "@/lib/bakery-deliveries";
import { markDeliveryDelivered } from "@/lib/bakery-p1-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// POST /api/bakery/deliveries/[id]/delivered — the rider is back
// (or the customer confirms receipt):
//   { balanceMethod: cash|card|credit, cashCollectedPaisa?, notes? }
// When the advance order is still open, the delivery sale runs
// first and the balance is settled by balanceMethod; the cash the
// rider brought back is recorded on the delivery (never more than
// the balance due). When the order is already delivered, only the
// cash collected is recorded.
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
  const parsed = parseDeliveryDeliveredBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  const { id } = await params;
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      markDeliveryDelivered(client, session, id, parsed.delivered),
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ delivery: outcome.value });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
