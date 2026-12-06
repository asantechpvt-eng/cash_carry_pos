import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  isUuid,
  notFound,
  requireRole,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { emitTenantEvent } from "@/lib/realtime";
import { fail, fetchOrderDetail, isFailure } from "@/lib/till";
import { isPendingSelfOrder, pendingSelfOrderRefusal } from "@/lib/staff-self-orders";

// POST /api/till/orders/[id]/hold — park an open order (customer steps
// away, table is waiting on more guests...). Status is the single truth:
// 'held' orders are listed on the resume bar and can be edited/paid later.
export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  // Parking an order is a till role's act, like payment — staff roles
  // outside the till (waiter / kitchen / rider) are refused 403.
  const roleDenied = await requireRole(session, ["owner", "supervisor", "cashier"]);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Order not found");
  const result = await withTenant(session.tenantId, async (client) => {
    const res = await client.query("SELECT status, staff_self_by, self_status FROM orders WHERE id = $1", [id]);
    if (res.rowCount === 0) return fail(404, { error: "Order not found" });
    // A pending self order is not the till's to park — only the
    // cashier queue decision (confirm/reject) moves it.
    if (isPendingSelfOrder(res.rows[0])) return pendingSelfOrderRefusal();
    if (res.rows[0].status !== "open") {
      return fail(400, { error: `Only an open order can be held (this one is ${res.rows[0].status})` });
    }
    await client.query(
      "UPDATE orders SET status = 'held', updated_at = now() WHERE id = $1",
      [id],
    );
    await audit(client, session, "order.hold", "order", id, {});
    return fetchOrderDetail(client, id);
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  await emitTenantEvent(session.tenantId, "order.updated", {
    orderId: id, branchId: result.branch_id, reason: "hold",
    actorUserId: session.userId,
  });
  return NextResponse.json({ order: result });
}
