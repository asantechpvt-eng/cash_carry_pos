import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  notFound,
  readJson,
  requireSession,
  unauthorized,
  requireFeature,
  requireRestaurantTenant,
} from "@/lib/api";
import {
  assignRider,
  loadOrderLite,
  unassignRider,
} from "@/lib/delivery";
import { emitTenantEvent } from "@/lib/realtime";
import { fail, fetchOrderDetail, isFailure } from "@/lib/till";

// POST /api/delivery/orders/[id]/assign { riderUserId | null }
// The dispatch action: creates (or closes and replaces) the order's
// delivery_assignments row and keeps orders.rider_user_id in sync for
// the board. null clears the rider (only before pickup).
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const featureDenied = await requireFeature(session, "rider");
  if (featureDenied) return featureDenied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Order not found");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const riderId = body.riderUserId ?? null;
  if (riderId !== null && !isUuid(riderId)) {
    return badRequest("riderUserId must be a user id or null");
  }

  const result = await withTenant(session.tenantId, async (client) => {
    const order = await loadOrderLite(client, id);
    if (!order) return fail(404, { error: "Order not found" });
    const action = riderId
      ? await assignRider(client, session, order, riderId)
      : await unassignRider(client, session, order);
    if (isFailure(action)) return action;
    const detail = await fetchOrderDetail(client, id);
    return { detail, assignment: "id" in action ? action : null };
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  await emitTenantEvent(session.tenantId, "order.updated", {
    orderId: id,
    branchId: result.detail.branch_id,
    reason: "rider_assign",
    actorUserId: session.userId,
    riderUserId: riderId,
    orderNumber: result.detail.order_number,
  });
  return NextResponse.json({
    order: result.detail,
    assignment: result.assignment,
  });
}
