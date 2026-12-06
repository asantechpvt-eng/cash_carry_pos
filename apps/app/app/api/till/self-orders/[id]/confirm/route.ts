import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { emitTenantEvent } from "@/lib/realtime";
import {
  confirmSelfOrder,
  isFailure,
  SELF_ORDER_DECIDE_ROLES,
} from "@/lib/staff-self-orders";
import { notifySelfOrderDecided } from "@/lib/notifications";

// POST /api/till/self-orders/:id/confirm — the cashier's decision
// that turns a pending self order into a recorded sale: paid with
// the "Staff Self Order — Salary Deduction" tender, kitchen tickets
// fired now, stock + FBR settled — one transaction in the lib.
export async function POST(
  _req: Request,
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

  const result = await withTenant(session.tenantId, async (client) => {
    const confirmed = await confirmSelfOrder(client, session, id);
    if (isFailure(confirmed)) return confirmed;
    await notifySelfOrderDecided(client, session.tenantId, {
      orderId: id,
      orderNumber: confirmed.order!.order_number as number,
      staffUserId: confirmed.order!.staff_self_by as string,
      decided: "confirmed",
      amountPaisa: confirmed.order!.grand_total_paisa as number,
    });
    return confirmed;
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  const branchId = (result.order!.branch_id as string) ?? null;
  await emitTenantEvent(session.tenantId, "order.updated", {
    orderId: id,
    branchId,
    reason: "self_order_confirmed",
    actorUserId: session.userId,
  });
  await emitTenantEvent(session.tenantId, "ticket.created", {
    orderId: id,
    branchId,
  });
  // tickets_preexisting: a CONVERTED self order already had its
  // kitchen tickets before this confirm (they were fired when the
  // bill was saved as a regular order) — the confirming till
  // presents the slip set as a REPRINT so the kitchen never cooks
  // it twice. A fresh self order's tickets were born just now:
  // its presentation is the send moment, unmarked.
  return NextResponse.json({
    order: result.order,
    tickets_preexisting: result.ticketsPreexisting,
  });
}
