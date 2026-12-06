import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  notFound,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { emitTenantEvent } from "@/lib/realtime";
import {
  convertOrderToSelfOrder,
  isFailure,
  SELF_ORDER_CREATOR_ROLES,
  SELF_ORDER_DECIDE_ROLES,
} from "@/lib/staff-self-orders";
import { notifySelfOrderPending } from "@/lib/notifications";

// POST /api/till/orders/:id/convert-self — turn a bill that was
// saved as a REGULAR order into a staff self order IN PLACE
// (owner's ruling, Oct 23 2026: Send Self Order on a saved bill
// must work — no clearing and re-ringing). The lib stamps the
// SAME order pending for the named staff member: no new order,
// no void, and its kitchen tickets are left exactly as they
// stand (no cancel, no re-fire). Eligibility — open, unpaid, not
// a delivery, not an Owner Khata bill — is validated server-side
// in the lib's pure rule; a paid order can never convert.
//
// Gates mirror the self-order create route exactly: every staff
// role may convert (SELF_ORDER_CREATOR_ROLES); the body may name
// staffUserId for the staff member the cashier picked in the
// panel — naming SOMEONE ELSE requires a queue-deciding role
// (owner / supervisor / cashier) and an active user of this
// tenant; naming yourself (or naming nobody) is the classic flow.
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const featureDenied = await requireFeature(session, "staff_self_orders");
  if (featureDenied) return featureDenied;
  const roleDenied = await requireRole(session, SELF_ORDER_CREATOR_ROLES);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Order not found");
  const body = (await readJson(req)) ?? {};

  // The panel's staff pick, resolved exactly as at create: the lib
  // stamps THIS identity; created_by / audit stay the session user,
  // so who converted the bill is never hidden.
  let staff: { userId: string; fullName: string } | undefined;
  if (body.staffUserId !== undefined && body.staffUserId !== null) {
    if (!isUuid(body.staffUserId)) return badRequest("staffUserId is invalid");
    if (body.staffUserId !== session.userId) {
      const decideDenied = await requireRole(session, SELF_ORDER_DECIDE_ROLES);
      if (decideDenied) return decideDenied;
      const target = await withTenant(session.tenantId, async (client) => {
        const r = await client.query<{ full_name: string }>(
          "SELECT full_name FROM users WHERE id = $1 AND is_active = true",
          [body.staffUserId as string],
        );
        return r.rows[0] ?? null;
      });
      if (!target) {
        return badRequest("That staff member is not an active user on this account");
      }
      staff = { userId: body.staffUserId as string, fullName: target.full_name };
    }
  }

  const result = await withTenant(session.tenantId, async (client) => {
    const converted = await convertOrderToSelfOrder(client, session, id, staff);
    if (isFailure(converted)) return converted;
    await notifySelfOrderPending(client, session.tenantId, {
      orderId: converted.detail.id as string,
      orderNumber: converted.detail.order_number as number,
      staffName: (converted.detail.staff_self_name as string | null) ?? null,
      amountPaisa: converted.detail.grand_total_paisa as number,
      actorUserId: session.userId,
    });
    return converted;
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  await emitTenantEvent(session.tenantId, "order.updated", {
    orderId: result.detail.id,
    branchId: result.detail.branch_id,
    reason: "self_order_pending",
    actorUserId: session.userId,
  });
  return NextResponse.json({ order: result.detail });
}
