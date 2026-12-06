// Realtime doorbell — the app tells the Socket.IO service "something
// changed for this tenant" AFTER the database transaction has committed.
//
// Events are pings, not data: every payload carries the ids a screen needs
// to refetch the authoritative state over REST. A missed event can never
// strand an order (the ticket itself is committed data; KDS screens also
// poll), and a failed publish can never fail a sale — errors are logged
// and swallowed here by design.
//
// Events used: order.created, order.updated, ticket.created,
// ticket.acknowledged, ticket.ready, ticket.updated.
//
// Phase 3 (order alerts): session-backed emits also carry
// actorUserId (who did it — alert consumers never alert the actor
// about their own action) and, where natural, orderNumber /
// riderUserId so toasts can name the order and rider assignment
// alerts reach exactly the assigned rider.

const REALTIME_URL = process.env.REALTIME_URL || "http://realtime:4000";

export async function emitTenantEvent(
  tenantId: string,
  event: string,
  payload: Record<string, unknown>,
): Promise<void> {
  try {
    const headers: Record<string, string> = {
      "content-type": "application/json",
    };
    if (process.env.REALTIME_PUBLISH_KEY) {
      headers["x-publish-key"] = process.env.REALTIME_PUBLISH_KEY;
    }
    await fetch(`${REALTIME_URL}/publish`, {
      method: "POST",
      headers,
      body: JSON.stringify({ tenantId, event, payload }),
      signal: AbortSignal.timeout(2000),
    });
  } catch (err) {
    console.error(`[realtime] publish ${event} failed:`, err);
  }
}
