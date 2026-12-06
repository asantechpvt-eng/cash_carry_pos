import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  readJson,
  requireRole,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { emitTenantEvent } from "@/lib/realtime";
import { fail, fetchOrderDetail, isFailure } from "@/lib/till";
import {
  isPendingSelfOrder,
  pendingSelfOrderRefusal,
} from "@/lib/staff-self-orders";

// POST /api/till/orders/[id]/customer { customerId | null }
//
// Attach, change or clear the customer of an OPEN or HELD order —
// the customer column ONLY, written without loading the order into
// a till panel and without re-stating its cart. This is the write
// behind the Saved Orders list's customer step (attach before
// paying from the list) and its per-row Customer action (fix the
// customer on a parked bill in place).
//
// The kitchen seal (Train 21) guards the CART: once the kitchen
// has acknowledged an order, its lines and totals can only change
// through the verified-identical customer-only PUT. This route
// carries no cart at all — there is nothing here for the seal to
// protect beyond the customer itself, and the customer is exactly
// the one column that exception exists to free (lib/customer-
// attach). So the write is the same one the PUT's verified path
// performs — same column, same audit shape, same realtime reason —
// reached directly. Paper mode needs no special case: its tickets
// are born acknowledged, and a customer-only write is as safe
// there as anywhere (the H-1 ruling keeps paper auto-acks from
// ever standing in for a real acknowledgement of the cart).
//
// A PAID (or voided / refunded) order refuses: its customer is
// part of the settled record and never changes. Gated like the
// cart PUT and payment — a till role's act (owner / supervisor /
// cashier); a waiter can never rewrite a saved order's customer
// from here.
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const roleDenied = await requireRole(session, ["owner", "supervisor", "cashier"]);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Order not found");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const customerId = body.customerId ?? null;
  if (customerId !== null && !isUuid(customerId)) {
    return badRequest("customerId is invalid");
  }

  const result = await withTenant(session.tenantId, async (client) => {
    const existing = await client.query(
      "SELECT * FROM orders WHERE id = $1",
      [id],
    );
    const order = existing.rows[0];
    if (!order) return fail(404, { error: "Order not found" });
    if (order.status !== "open" && order.status !== "held") {
      return fail(400, {
        error:
          order.status === "paid" ||
          order.status === "voided" ||
          order.status === "refunded"
            ? `A ${order.status} order's customer is part of the record and cannot be changed`
            : `A ${order.status} order's customer cannot be changed`,
      });
    }
    // A pending staff self order is frozen as the staff member rang
    // it — the cashier confirms or rejects it exactly as punched.
    if (isPendingSelfOrder(order)) return pendingSelfOrderRefusal();
    const till = await client.query(
      "SELECT status FROM till_sessions WHERE id = $1",
      [order.till_session_id],
    );
    if (till.rows[0]?.status !== "open") {
      return fail(400, { error: "The till session for this order is closed" });
    }
    if (customerId) {
      const customer = await client.query(
        "SELECT id FROM customers WHERE id = $1 AND is_active = true AND merged_into_id IS NULL",
        [customerId],
      );
      if (customer.rowCount === 0) {
        return fail(400, { error: "Customer not found" });
      }
    }
    if (customerId !== order.customer_id) {
      await client.query(
        "UPDATE orders SET customer_id = $2, updated_at = now() WHERE id = $1",
        [id, customerId],
      );
      await audit(client, session, "order.update", "order", id, {
        order_number: order.order_number,
        customer_only: true,
        customer_id: customerId,
        previous_customer_id: order.customer_id,
      });
    }
    const detail = await fetchOrderDetail(client, id);
    return { detail };
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  await emitTenantEvent(session.tenantId, "order.updated", {
    orderId: id,
    branchId: result.detail.branch_id,
    reason: "customer_attach",
    actorUserId: session.userId,
  });
  return NextResponse.json({ order: result.detail });
}
