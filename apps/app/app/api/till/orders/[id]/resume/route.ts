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

// POST /api/till/orders/[id]/resume — bring a held order back to 'open'
// so it can be edited and paid.
export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  // Resuming a held order is a till role's act, like payment — staff
  // roles outside the till (waiter / kitchen / rider) are refused 403.
  const roleDenied = await requireRole(session, ["owner", "supervisor", "cashier"]);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Order not found");
  const result = await withTenant(session.tenantId, async (client) => {
    const res = await client.query("SELECT status FROM orders WHERE id = $1", [id]);
    if (res.rowCount === 0) return fail(404, { error: "Order not found" });
    if (res.rows[0].status !== "held") {
      return fail(400, { error: `Only a held order can be resumed (this one is ${res.rows[0].status})` });
    }
    await client.query(
      "UPDATE orders SET status = 'open', updated_at = now() WHERE id = $1",
      [id],
    );
    await audit(client, session, "order.resume", "order", id, {});
    return fetchOrderDetail(client, id);
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  await emitTenantEvent(session.tenantId, "order.updated", {
    orderId: id, branchId: result.branch_id, reason: "resume",
    actorUserId: session.userId,
  });
  return NextResponse.json({ order: result });
}
