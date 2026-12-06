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
  loadOrderLite,
  transitionAssignment,
  type AssignmentAction,
} from "@/lib/delivery";
import { emitTenantEvent } from "@/lib/realtime";
import { fail, isFailure } from "@/lib/till";

// POST /api/rider/assignments/[id]/transition { action: "picked_up" | "delivered" }
// The rider advances ONLY their own assignment — anyone else's id is a
// 403, and the state machine refuses skips (no delivered without a
// pickup first) with a named INVALID_TRANSITION code.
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
  if (!isUuid(id)) return notFound("Assignment not found");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const action = body.action;
  if (action !== "picked_up" && action !== "delivered") {
    return badRequest('action must be "picked_up" or "delivered"');
  }

  const result = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      "SELECT * FROM delivery_assignments WHERE id = $1",
      [id],
    );
    const assignment = res.rows[0];
    if (!assignment) return fail(404, { error: "Assignment not found" });
    if (assignment.rider_user_id !== session.userId) {
      return fail(403, { error: "This delivery is not assigned to you" });
    }
    const order = await loadOrderLite(client, assignment.order_id);
    if (!order) return fail(404, { error: "Order not found" });
    const updated = await transitionAssignment(
      client,
      session,
      assignment,
      order,
      action as AssignmentAction,
    );
    if (isFailure(updated)) return updated;
    return {
      assignment: updated,
      branchId: order.branch_id,
      orderId: order.id,
      orderNumber: order.order_number,
    };
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  await emitTenantEvent(session.tenantId, "order.updated", {
    orderId: result.orderId,
    branchId: result.branchId,
    reason: `delivery_${action}`,
    actorUserId: session.userId,
    orderNumber: result.orderNumber,
  });
  return NextResponse.json({ assignment: result.assignment });
}
