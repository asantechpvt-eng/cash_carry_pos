import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  isUuid,
  notFound,
  readJson,
  requireSession,
  unauthorized,
  badRequest,
  requireFeature,
  requireRestaurantTenant,
} from "@/lib/api";
import { emitTenantEvent } from "@/lib/realtime";
import {
  findRoundReplay,
  findWaiterForbiddenOrderField,
  validateWaiterLines,
} from "@/lib/waiter-logic";
import {
  appendRoundToOrder,
  fail,
  fetchOrderDetail,
  isFailure,
} from "@/lib/till";

// POST /api/waiter/orders/[id]/rounds — add one kitchen round to a live
// table order. Body: { lines: [...], approvalPassword? }
// Existing lines are NEVER rewritten (earlier rounds may be cooking);
// the new lines are appended at the next round number, the order's
// totals are recomputed by the engine over the whole cart, and the new
// round's tickets are created in this transaction — the KDS sees the
// round the moment this commits (Guarantee #7).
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
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  // Waiter role boundary (lib/waiter-logic): a round is new menu
  // lines at menu prices. The order's stored discount carries over
  // inside prepareAppendRound untouched — but a line carrying its
  // own discount or a client-stated price is refused loudly.
  // Audit v2 #18: the SAME refusal covers a TOP-LEVEL discount
  // field on the round body — the create route refused it loudly
  // while rounds silently ignored it (200, discount 0). The
  // coupon/loyalty round block (PROMOTION_DISCOUNT_LOCKED) is
  // untouched: that parked behaviour is a product decision, not
  // this fix.
  const forbiddenField = findWaiterForbiddenOrderField(body);
  if (forbiddenField) {
    return badRequest(
      `${forbiddenField} is set at the till — a waiter order cannot carry discounts or bill adjustments`,
    );
  }
  const linesError = validateWaiterLines(body.lines);
  if (linesError) return badRequest(linesError);
  // Offline idempotency (waiter-offline, Oct 25 2026): the waiter
  // mints one clientRef per send and puts it on the online request
  // AND on the queued op — a round that DID land (response lost)
  // replays as the SAME round, never a second one. A ref whose
  // tickets already exist answers with the existing order + round.
  if (
    body.clientRef !== undefined &&
    body.clientRef !== null &&
    !isUuid(body.clientRef)
  ) {
    return badRequest("clientRef is invalid");
  }

  const result = await withTenant(session.tenantId, async (client) => {
    // Lock the order row first: two appends to the same order
    // serialise here, so the round number and the replay checks
    // below cannot race each other (same discipline as the waiter
    // sync endpoint, lib/waiter-sync.ts).
    const existing = await client.query(
      "SELECT * FROM orders WHERE id = $1 FOR UPDATE",
      [id],
    );
    const order = existing.rows[0];
    if (!order) return fail(404, { error: "Order not found" });
    if (body.clientRef) {
      const stamped = await client.query(
        `SELECT *, (SELECT name FROM kitchen_stations WHERE id = kot_tickets.station_id) AS station_name
           FROM kot_tickets WHERE order_id = $1 AND client_ref = $2 ORDER BY station_id`,
        [id, body.clientRef],
      );
      if (stamped.rows.length > 0) {
        const detail = await fetchOrderDetail(client, id);
        return {
          detail,
          tickets: stamped.rows,
          round: stamped.rows[0].kot_round,
          deduped: true,
        };
      }
    }
    // O2 (re-audit v2 Pass 2): an exact re-send of the latest round
    // — same lines, fresh clientRef or none (double-tap, retry,
    // driver re-POST) — answers with the existing round: no lines
    // appended, no totals moved, no new tickets. A different round,
    // or the same dishes after the replay window, appends normally.
    const replay = await findRoundReplay(client, id, body.lines);
    if (replay) {
      const detail = await fetchOrderDetail(client, id);
      return {
        detail,
        tickets: replay.tickets,
        round: replay.round,
        deduped: true,
      };
    }
    if (order.status !== "open" && order.status !== "held") {
      return fail(400, { error: `A ${order.status} order cannot take new rounds` });
    }
    const till = await client.query(
      "SELECT status FROM till_sessions WHERE id = $1",
      [order.till_session_id],
    );
    if (till.rows[0]?.status !== "open") {
      return fail(400, { error: "The till session for this order is closed" });
    }

    const prepared = await appendRoundToOrder(client, session, order, body.lines, {
      clientRef: (body.clientRef as string | null) ?? null,
    });
    if (isFailure(prepared)) return prepared;
    return { ...prepared, deduped: false };
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  // A replay already landed (same clientRef, or an exact re-send of
  // the latest round): answer with the existing round and do NOT
  // re-fire order.updated / ticket.created — the kitchen already
  // has this round, and re-announcing it would double-show it.
  if (!result.deduped) {
    await emitTenantEvent(session.tenantId, "order.updated", {
      orderId: id,
      branchId: result.detail.branch_id,
      reason: "round_add",
      round: result.round,
      actorUserId: session.userId,
    });
    if (result.tickets.length > 0) {
      await emitTenantEvent(session.tenantId, "ticket.created", {
        orderId: id,
        orderNumber: result.detail.order_number,
        branchId: result.detail.branch_id,
        // Owner order, Oct 24 2026 (no auto-open): see the waiter
        // create route — the till doorbell skips waiter tickets.
        via: "waiter",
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
  }
  return NextResponse.json({
    order: result.detail,
    tickets: result.tickets,
    round: result.round,
    ...(result.deduped ? { deduped: true } : {}),
  });
}
