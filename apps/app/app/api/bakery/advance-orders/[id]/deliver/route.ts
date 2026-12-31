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
import { parseAdvanceDeliverBody } from "@/lib/bakery-advance-orders";
import { deliverAdvanceOrder } from "@/lib/bakery-advance-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// POST /api/bakery/advance-orders/[id]/deliver — deliver the order:
//   { balanceMethod: cash|card|credit, counterNo?, approvalPassword? }
// Creates ONE normal retail sale (FEFO, fail-closed on short stock)
// in the same transaction, applies the advance against its total,
// and settles the balance (cash/card paid now, or 'credit' to leave
// it outstanding). A short-stock delivery fails having written
// nothing — the order stays open / partial.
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
  const parsed = parseAdvanceDeliverBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  const { id } = await params;
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      deliverAdvanceOrder(client, session, id, parsed),
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({
      order: outcome.value.order,
      sale: outcome.value.sale,
      balance_due_paisa: outcome.value.balanceDuePaisa,
      balance_method: outcome.value.balanceMethod,
      balance_paid_paisa: outcome.value.balancePaidPaisa,
    });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
