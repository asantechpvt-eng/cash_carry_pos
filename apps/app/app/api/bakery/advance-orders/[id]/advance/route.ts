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
import { parseAdvancePaymentBody } from "@/lib/bakery-advance-orders";
import { collectAdvance } from "@/lib/bakery-advance-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// POST /api/bakery/advance-orders/[id]/advance — collect an advance:
//   { amountPaisa | amount (rupees), method: cash|card|bank }
// One payment row + exactly one ledger receipt (kind 'payment',
// negative). The advance can never exceed the balance due.
const WRITE_ROLES = ["owner", "supervisor", "cashier"] as const;

async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_advance_orders");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "advance_orders");
}

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, [...WRITE_ROLES]);
  if (roleDenied) return roleDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseAdvancePaymentBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  const { id } = await params;
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      collectAdvance(client, session, id, parsed),
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ order: outcome.value });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
