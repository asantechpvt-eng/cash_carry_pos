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
import { createTicketsForRound } from "@/lib/kot";
import { emitTenantEvent } from "@/lib/realtime";
import { fail, isFailure } from "@/lib/till";
import { isPendingSelfOrder, pendingSelfOrderRefusal } from "@/lib/staff-self-orders";

// POST /api/till/orders/[id]/kot — fire the next kitchen round.
// Body: { lineIds?: string[] } — omitted = every live line of the order
// that has NOT been sent to the kitchen yet. Re-firing sent lines
// (which renumbers them and duplicates tickets) is refused here:
// the till's fireKot already expects this — its "No new items"
// notice answers the 400 below. (Re-audit v2 Pass 1: a second KOT
// tap on a fully-sent order duplicated every line into a new
// ADDITIONAL round — order #81 got rounds 1, 2 and 3 with the same
// two lines, all acknowledged, so the kitchen would cook each dish
// three times. The change flow (add/remove a line) belongs to the
// change-save PUT, which rewrites tickets and earns the CANCEL /
// UPDATED slips; /kot only ever fires lines the kitchen has not
// seen. Explicit lineIds keep their old meaning: the caller asked
// for those lines by id.)
// Phase 3: the fired lines get their kot_tickets in THIS transaction —
// a round that commits has tickets on the KDS, guaranteed.
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  // Re-firing kitchen rounds from the till is a till role's act — a
  // waiter sends NEW rounds through the waiter routes; re-firing sent
  // lines (which renumbers them and duplicates tickets) is refused
  // 403 for staff roles outside the till.
  const roleDenied = await requireRole(session, ["owner", "supervisor", "cashier"]);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Order not found");
  const body = (await readJson(req)) ?? {};
  let lineIds: string[] | null = null;
  if (body.lineIds !== undefined) {
    if (!Array.isArray(body.lineIds) || body.lineIds.some((x) => !isUuid(x))) {
      return badRequest("lineIds must be an array of line ids");
    }
    lineIds = body.lineIds as string[];
  }

  const result = await withTenant(session.tenantId, async (client) => {
    const orderRes = await client.query(
      "SELECT status, branch_id, order_number, staff_self_by, self_status FROM orders WHERE id = $1",
      [id],
    );
    if (orderRes.rowCount === 0) return fail(404, { error: "Order not found" });
    const status = orderRes.rows[0].status as string;
    const branchId = orderRes.rows[0].branch_id as string;
    const orderNumber = orderRes.rows[0].order_number as number;
    if (status === "voided" || status === "refunded") {
      return fail(400, { error: `A ${status} order has no kitchen rounds` });
    }
    // The kitchen must not see a self order before the cashier
    // confirms it — confirmation is what fires its tickets.
    if (isPendingSelfOrder(orderRes.rows[0])) return pendingSelfOrderRefusal();
    const updated = lineIds
      ? await client.query(
          `UPDATE order_items SET kot_round = kot_round + 1
            WHERE order_id = $1 AND is_voided = false AND id = ANY($2)
            RETURNING id, kot_round`,
          [id, lineIds],
        )
      : await client.query(
          `UPDATE order_items SET kot_round = kot_round + 1
            WHERE order_id = $1 AND is_voided = false
              AND NOT EXISTS (
                SELECT 1 FROM kot_ticket_items ti
                JOIN kot_tickets t ON t.id = ti.ticket_id
                WHERE ti.order_item_id = order_items.id
              )
            RETURNING id, kot_round`,
          [id],
        );
    if (updated.rowCount === 0) {
      return fail(400, { error: "No live lines to send to the kitchen" });
    }
    const round = Math.max(...updated.rows.map((r) => r.kot_round as number));
    // Tickets for every fired round, grouped per round, same transaction.
    const byRound = new Map<number, string[]>();
    for (const r of updated.rows) {
      const list = byRound.get(r.kot_round as number) ?? [];
      list.push(r.id as string);
      byRound.set(r.kot_round as number, list);
    }
    const tickets = [];
    for (const [r, ids] of byRound) {
      tickets.push(
        ...(await createTicketsForRound(
          client,
          session.tenantId,
          { id, branch_id: branchId },
          r,
          ids,
        )),
      );
    }
    await audit(client, session, "order.kot", "order", id, {
      round,
      lines: updated.rowCount,
      tickets: tickets.length,
    });
    const items = await client.query(
      "SELECT * FROM order_items WHERE order_id = $1 ORDER BY sort_order, created_at",
      [id],
    );
    return { round, items: items.rows, tickets, branchId, orderNumber };
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  if (result.tickets.length > 0) {
    await emitTenantEvent(session.tenantId, "ticket.created", {
      orderId: id,
      orderNumber: result.orderNumber,
      branchId: result.branchId,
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
  return NextResponse.json({
    round: result.round,
    items: result.items,
    tickets: result.tickets,
  });
}
