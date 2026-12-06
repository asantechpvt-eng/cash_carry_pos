import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  error,
  requireBakeryTenant,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
  type SessionClaims,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { cancelAdvanceOrder } from "@/lib/bakery-advance-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// POST /api/bakery/advance-orders/[id]/cancel — cancel the order.
// Owner/supervisor only: the advance stays as customer credit (no
// auto-refund, no ledger write). A delivered / cancelled order
// never moves again.
const WRITE_ROLES = ["owner", "supervisor"] as const;

async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_advance_orders");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "advance_orders");
}

type Ctx = { params: Promise<{ id: string }> };

export async function POST(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, [...WRITE_ROLES]);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      cancelAdvanceOrder(client, session, id),
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ order: outcome.value });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
