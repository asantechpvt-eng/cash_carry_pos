import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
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

// POST /api/till/orders/[id]/rider { riderUserId | null }
// Assign (or clear) the rider from the Live Orders board.
// Phase 6: for DELIVERY orders this delegates to lib/delivery, which
// maintains the delivery_assignments lifecycle alongside the display
// field — one writer, no drift. Other order types keep the Phase 3
// display-field behaviour. The rider must be an active user OF THIS
// TENANT with the rider role.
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

    if (order.type === "delivery") {
      const action = riderId
        ? await assignRider(client, session, order, riderId)
        : await unassignRider(client, session, order);
      if (isFailure(action)) return action;
      return fetchOrderDetail(client, id);
    }

    if (riderId) {
      const rider = await client.query(
        `SELECT u.id FROM users u
           JOIN roles r ON r.id = u.role_id
          WHERE u.id = $1 AND r.name = 'rider' AND u.is_active = true`,
        [riderId],
      );
      if (rider.rowCount === 0) {
        return fail(400, { error: "That user is not an active rider of this restaurant" });
      }
    }
    await client.query(
      "UPDATE orders SET rider_user_id = $1, updated_at = now() WHERE id = $2",
      [riderId, id],
    );
    await audit(client, session, "order.rider_assign", "order", id, {
      rider_user_id: riderId,
    });
    return fetchOrderDetail(client, id);
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  await emitTenantEvent(session.tenantId, "order.updated", {
    orderId: id,
    branchId: result.branch_id,
    reason: "rider_assign",
    actorUserId: session.userId,
    riderUserId: riderId,
    orderNumber: result.order_number,
  });
  return NextResponse.json({ order: result });
}
