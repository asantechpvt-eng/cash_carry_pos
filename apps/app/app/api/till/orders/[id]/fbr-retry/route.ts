import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { isUuid, notFound, requireSession, unauthorized, requireRestaurantTenant } from "@/lib/api";
import { retryFbrForOrder } from "@/lib/fbr";
import { isFailure } from "@/lib/till";
import { emitTenantEvent } from "@/lib/realtime";

// POST /api/till/orders/[id]/fbr-retry — re-submit a FAILED FBR
// invoice under the branch's current settings (same invoice number;
// a number is never re-issued). The sale itself is long settled —
// this only moves the fiscal verdict failed → test|live.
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
    retryFbrForOrder(client, session, id),
  );
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  await emitTenantEvent(session.tenantId, "order.updated", {
    orderId: id, reason: "fbr_retry",
    actorUserId: session.userId,
  });
  return NextResponse.json({ fbr: result });
}
