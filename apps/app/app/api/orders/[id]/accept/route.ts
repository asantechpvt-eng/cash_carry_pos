import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { isUuid, notFound, requireSession, unauthorized, requireRestaurantTenant } from "@/lib/api";
import { emitTenantEvent } from "@/lib/realtime";
import { acceptOnlineOrder, isFailure } from "@/lib/storefront";

// POST /api/orders/[id]/accept — merchant accepts a pending online
// order: online_status flips to accepted AND the kitchen tickets are
// created at this moment, through the normal ticket path (they never
// exist before acceptance).
export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Order not found");
  const result = await withTenant(session.tenantId, (client) =>
    acceptOnlineOrder(client, session, id),
  );
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  await emitTenantEvent(session.tenantId, "order.updated", {
    orderId: id, branchId: result.order.branch_id, reason: "online_accepted",
    actorUserId: session.userId,
  });
  if (result.tickets.length > 0) {
    await emitTenantEvent(session.tenantId, "ticket.created", {
      orderId: id,
      orderNumber: result.order.order_number,
      branchId: result.order.branch_id,
      actorUserId: session.userId,
      tickets: result.tickets.map((t) => ({
        id: t.id,
        stationId: t.station_id,
        stationName: t.station_name,
        round: t.kot_round,
        status: t.status,
      })),
    });
  }
  return NextResponse.json({ order: result.order, tickets: result.tickets });
}
