import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { emitTenantEvent } from "@/lib/realtime";
import {
  isFailure,
  rejectSelfOrder,
  SELF_ORDER_DECIDE_ROLES,
} from "@/lib/staff-self-orders";
import { notifySelfOrderDecided } from "@/lib/notifications";

// POST /api/till/self-orders/:id/reject — the cashier turns a pending
// self order away. It never becomes a sale; the rejection stays on
// the record with the decider, the time and the reason.
// Body (optional): { reason }
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const featureDenied = await requireFeature(session, "staff_self_orders");
  if (featureDenied) return featureDenied;
  const roleDenied = await requireRole(session, SELF_ORDER_DECIDE_ROLES);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid id");
  const body = (await readJson(req)) ?? {};
  const reason =
    typeof body.reason === "string" && body.reason.trim()
      ? body.reason.trim().slice(0, 300)
      : null;

  const result = await withTenant(session.tenantId, async (client) => {
    const rejected = await rejectSelfOrder(client, session, id, reason);
    if (isFailure(rejected)) return rejected;
    await notifySelfOrderDecided(client, session.tenantId, {
      orderId: id,
      orderNumber: rejected.order!.order_number as number,
      staffUserId: rejected.order!.staff_self_by as string,
      decided: "rejected",
      amountPaisa: rejected.order!.grand_total_paisa as number,
      reason,
    });
    return rejected;
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  await emitTenantEvent(session.tenantId, "order.updated", {
    orderId: id,
    branchId: (result.order!.branch_id as string) ?? null,
    reason: "self_order_rejected",
    actorUserId: session.userId,
  });
  return NextResponse.json({ order: result.order });
}
