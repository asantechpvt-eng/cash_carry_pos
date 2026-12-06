import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireBakeryTenant,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
  type SessionClaims,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { fetchAdvanceOrder } from "@/lib/bakery-advance-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// GET /api/bakery/advance-orders/[id] — one order with its items,
// payments and customer-facing receipt (advance paid + balance due).
const READ_ROLES = ["owner", "supervisor", "cashier"] as const;

async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_advance_orders");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "advance_orders");
}

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, [...READ_ROLES]);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  try {
    const order = await withTenant(session.tenantId, (client) =>
      fetchAdvanceOrder(client, id),
    );
    if (!order) return NextResponse.json({ error: "Advance order not found" }, { status: 404 });
    return NextResponse.json({ order });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
