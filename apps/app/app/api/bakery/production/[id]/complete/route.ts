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
import { parseCompleteBody } from "@/lib/bakery-production";
import { completeProductionOrder } from "@/lib/bakery-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// POST /api/bakery/production/[id]/complete — in_progress → completed.
// Deducts raw batches FEFO at the karkhana (writing the consumption
// rows), creates the finished batch at the karkhana with
// qty = actual yield, expiry = today + shelf_life_days, cost = actual
// raw cost per unit. Short stock at completion refuses 400 RAW_SHORT
// and the order stays in_progress. Over-yield (actual > planned)
// needs { approvalPassword } unless the actor is owner/supervisor.
//   { actualYieldQty, wastageQty?, wastageReason?, approvalPassword? }
const WRITE_ROLES = ["owner", "supervisor", "karigar"] as const;

async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "production");
}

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
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseCompleteBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  const { id } = await params;
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      completeProductionOrder(client, session, id, parsed.complete),
    );
    if ("error" in outcome) {
      if (outcome.code) {
        return NextResponse.json(
          { error: outcome.error, code: outcome.code },
          { status: outcome.status },
        );
      }
      return error(outcome.status, outcome.error);
    }
    return NextResponse.json({ order: outcome.value });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
