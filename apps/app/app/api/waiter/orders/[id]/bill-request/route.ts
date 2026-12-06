import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  isUuid,
  notFound,
  readJson,
  requireSession,
  unauthorized,
  requireFeature,
  requireRestaurantTenant,
} from "@/lib/api";
import { emitTenantEvent } from "@/lib/realtime";
import { notifyBillRequested } from "@/lib/notifications";
import { fail, fetchOrderDetail, isFailure } from "@/lib/till";

// POST /api/waiter/orders/[id]/bill-request { requested?: boolean }
// The table has asked for the bill: raise the flag the cashier sees on
// the Live Orders board and in the till's order list. Pure signalling —
// no totals change, and the order stays editable until it is paid.
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const featureDenied = await requireFeature(session, "waiter");
  if (featureDenied) return featureDenied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Order not found");
  const body = (await readJson(req)) ?? {};
  const requested = body.requested !== false;

  const result = await withTenant(session.tenantId, async (client) => {
    const existing = await client.query(
      "SELECT id, branch_id, status, order_number FROM orders WHERE id = $1",
      [id],
    );
    const order = existing.rows[0];
    if (!order) return fail(404, { error: "Order not found" });
    if (order.status !== "open" && order.status !== "held") {
      return fail(400, {
        error: `A ${order.status} order cannot request a bill`,
      });
    }
    await client.query(
      `UPDATE orders
          SET bill_requested = $2,
              bill_requested_at = CASE WHEN $2 THEN now() ELSE NULL END,
              updated_at = now()
        WHERE id = $1`,
      [id, requested],
    );
    await audit(client, session, "order.bill_request", "order", id, {
      requested,
    });
    // Sound pass (Oct 2026): raising the request also RINGS the
    // cashier who owns the order (bell + sound), not just the board
    // flag — the producer can never throw, so it can never fail
    // the request it announces. Un-requesting stays silent.
    if (requested) {
      await notifyBillRequested(client, session.tenantId, {
        orderId: id,
        orderNumber: order.order_number as number,
        actorUserId: session.userId,
      });
    }
    return fetchOrderDetail(client, id);
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  await emitTenantEvent(session.tenantId, "order.updated", {
    orderId: id,
    branchId: result.branch_id,
    reason: requested ? "bill_requested" : "bill_unrequested",
    actorUserId: session.userId,
  });
  return NextResponse.json({ order: result });
}
