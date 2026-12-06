import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  isUuid,
  notFound,
  optString,
  readJson,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { emitTenantEvent } from "@/lib/realtime";
import { isFailure, rejectOnlineOrder } from "@/lib/storefront";

// POST /api/orders/[id]/reject { reason? } — merchant refuses a pending
// online order: terminal status 'rejected' with the reason recorded.
// A rejected order is in NO sales figure (every report counts paid
// orders only) and can never be paid or cooked.
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Order not found");
  const body = (await readJson(req)) ?? {};
  const reason = optString(body.reason, 500);
  if (reason === undefined) {
    return NextResponse.json({ error: "reason must be a string" }, { status: 400 });
  }
  const result = await withTenant(session.tenantId, (client) =>
    rejectOnlineOrder(client, session, id, reason),
  );
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  await emitTenantEvent(session.tenantId, "order.updated", {
    orderId: id, branchId: result.order.branch_id, reason: "online_rejected",
    actorUserId: session.userId,
  });
  return NextResponse.json({ order: result.order });
}
