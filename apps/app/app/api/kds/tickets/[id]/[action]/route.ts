import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  error,
  isUuid,
  notFound,
  requireSession,
  unauthorized,
  requireFeature,
  requireRestaurantTenant,
} from "@/lib/api";
import {
  TICKET_TRANSITIONS,
  fetchKitchenMode,
  fetchOrderTickets,
  fetchTicketDetail,
  rollupKitchenState,
  type TicketAction,
} from "@/lib/kot";
import { paperServeAllowedFrom } from "@/lib/kitchen-mode";
import { emitTenantEvent } from "@/lib/realtime";
import {
  notifyOrderPreparing,
  notifyOrderReady,
  notifyOrderServed,
} from "@/lib/notifications";

type Ctx = { params: Promise<{ id: string; action: string }> };

const ACTIONS = Object.keys(TICKET_TRANSITIONS) as TicketAction[];

// POST /api/kds/tickets/[id]/acknowledge|start|ready|serve
// The kitchen flow. Acknowledge is the Guarantee #7 receipt: it stamps
// WHO confirmed the ticket and WHEN, and the till/board see it happen
// live (ticket.acknowledged event). Invalid jumps are a 400 that names
// the current state — never a silent no-op.
export async function POST(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const featureDenied = await requireFeature(session, "kds");
  if (featureDenied) return featureDenied;
  const { id, action } = await params;
  if (!isUuid(id)) return notFound("Ticket not found");
  if (!ACTIONS.includes(action as TicketAction)) {
    return notFound("Unknown ticket action");
  }
  const act = action as TicketAction;
  const rule = TICKET_TRANSITIONS[act];

  // Notification recipients, filled inside the transaction when
  // this action tips the ORDER into ready (order_ready), starts its
  // first ticket (order_preparing), or serves its last live ticket
  // (order_served).
  let readyUserIds: string[] = [];
  let preparingUserIds: string[] = [];
  let servedUserIds: string[] = [];
  const result = await withTenant(session.tenantId, async (client) => {
    const current = await fetchTicketDetail(client, id);
    if (!current) return { status: 404, payload: { error: "Ticket not found" } } as const;
    if (current.status === rule.to) {
      // Idempotent replay (double tap): return the ticket as it stands.
      return { status: 200, payload: { ticket: current } } as const;
    }
    // Paper mode (schema 050): with no kitchen screen there is nobody
    // to walk a ticket acknowledged -> preparing -> ready, so a serve
    // may start from any post-acknowledgement state — the waiter who
    // carried the food out closes the loop. The ready stamp is filled
    // in by the same update (below), so the ticket's timeline stays
    // truthful. In kds mode this branch never opens.
    const paperServe =
      act === "serve" &&
      !rule.from.includes(current.status) &&
      paperServeAllowedFrom(current.status) &&
      (await fetchKitchenMode(client, session.tenantId)) === "paper";
    if (!rule.from.includes(current.status) && !paperServe) {
      return {
        status: 400,
        payload: {
          error: `Ticket is "${current.status}" — it cannot move to "${rule.to}" from here`,
          code: "INVALID_TICKET_TRANSITION",
          status: current.status,
        },
      } as const;
    }
    // Order-ready is a TRANSITION, not a state: capture the order's
    // kitchen rollup before the update so a second ticket of the
    // same order going ready does not re-notify.
    const wasReady =
      act === "ready"
        ? rollupKitchenState(await fetchOrderTickets(client, current.order_id))
            .state === "ready"
        : true;
    // Same discipline for the two lifecycle hand-offs: preparing
    // fires only when NO live ticket of the order had started yet
    // (a later round starting is not a new hand-off), served only
    // when the rollup was not already fully served.
    const wasStarted =
      act === "start"
        ? (
            await client.query<{ n: number }>(
              `SELECT count(*)::int AS n FROM kot_tickets
                WHERE order_id = $1 AND status IN ('preparing', 'ready', 'served')`,
              [current.order_id],
            )
          ).rows[0].n > 0
        : true;
    const wasServed =
      act === "serve"
        ? rollupKitchenState(await fetchOrderTickets(client, current.order_id))
            .state === "served"
        : true;
    const stampSet = rule.stamp ? `, ${rule.stamp} = now()` : "";
    // A paper-mode serve fills the ready stamp it skipped past, so
    // reports reading created -> ready -> served stay truthful.
    const paperStampSet = paperServe
      ? ", ready_at = COALESCE(ready_at, now())"
      : "";
    const ackSet =
      act === "acknowledge"
        ? ", acknowledged_by = $2, acknowledged_via = 'user'"
        : "";
    await client.query(
      `UPDATE kot_tickets SET status = $1, updated_at = now()${stampSet}${paperStampSet}${ackSet}
        WHERE id = $${act === "acknowledge" ? 3 : 2}`,
      act === "acknowledge"
        ? [rule.to, session.userId, id]
        : [rule.to, id],
    );
    if (act === "ready" && !wasReady) {
      const nowReady =
        rollupKitchenState(await fetchOrderTickets(client, current.order_id))
          .state === "ready";
      if (nowReady) {
        readyUserIds = await notifyOrderReady(client, session.tenantId, {
          orderId: current.order_id,
          orderNumber: current.order_number,
          actorUserId: session.userId,
        });
      }
    }
    if (act === "start" && !wasStarted) {
      preparingUserIds = await notifyOrderPreparing(client, session.tenantId, {
        orderId: current.order_id,
        orderNumber: current.order_number,
        actorUserId: session.userId,
      });
    }
    if (act === "serve" && !wasServed) {
      const nowServed =
        rollupKitchenState(await fetchOrderTickets(client, current.order_id))
          .state === "served";
      if (nowServed) {
        servedUserIds = await notifyOrderServed(client, session.tenantId, {
          orderId: current.order_id,
          orderNumber: current.order_number,
          actorUserId: session.userId,
        });
      }
    }
    await audit(client, session, `kot.ticket.${act}`, "kot_ticket", id, {
      order_id: current.order_id,
      order_number: current.order_number,
      station: current.station_name,
      from: current.status,
      to: rule.to,
      ...(paperServe ? { paper_mode: true } : {}),
    });
    const updated = await fetchTicketDetail(client, id);
    return { status: 200, payload: { ticket: updated } } as const;
  });

  if (result.status !== 200) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  const ticket = result.payload.ticket;
  const event =
    act === "acknowledge"
      ? "ticket.acknowledged"
      : act === "ready"
        ? "ticket.ready"
        : "ticket.updated";
  await emitTenantEvent(session.tenantId, event, {
    ticketId: id,
    orderId: ticket.order_id,
    orderNumber: ticket.order_number,
    branchId: ticket.branch_id,
    stationId: ticket.station_id,
    status: ticket.status,
    actorUserId: session.userId,
  });
  if (act === "serve" || act === "ready") {
    await emitTenantEvent(session.tenantId, "order.updated", {
      orderId: ticket.order_id,
      orderNumber: ticket.order_number,
      branchId: ticket.branch_id,
      reason: `ticket_${act}`,
      actorUserId: session.userId,
    });
  }
  if (readyUserIds.length > 0) {
    await emitTenantEvent(session.tenantId, "notification.created", {
      kind: "order_ready",
      userIds: readyUserIds,
    });
  }
  if (preparingUserIds.length > 0) {
    await emitTenantEvent(session.tenantId, "notification.created", {
      kind: "order_preparing",
      userIds: preparingUserIds,
    });
  }
  if (servedUserIds.length > 0) {
    await emitTenantEvent(session.tenantId, "notification.created", {
      kind: "order_served",
      userIds: servedUserIds,
    });
  }
  return NextResponse.json(result.payload);
}
