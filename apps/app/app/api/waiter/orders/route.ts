import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  readJson,
  requireSession,
  unauthorized,
  requireFeature,
  requireRestaurantTenant,
} from "@/lib/api";
import { emitTenantEvent } from "@/lib/realtime";
import { rollupKitchenState } from "@/lib/kot";
import {
  findWaiterForbiddenOrderField,
  resolveCreatorWaiterId,
  validateWaiterLines,
} from "@/lib/waiter-logic";
import {
  fail,
  fetchOrderDetail,
  findBranchOpenSession,
  isFailure,
  persistNewOrder,
  prepareOrder,
} from "@/lib/till";

// POST /api/waiter/orders — a waiter opens a table order from the tablet.
// Body: { branchId, tableId, lines: [...], customerId? }
// The order is a normal dine-in order (created_by = the waiter) on the
// branch's open till session: payment stays at the cashier's drawer, so
// with no open session there is nothing to attach the bill to — that is
// a loud 409 with the reason, never a dead button (Guarantee #9).
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const featureDenied = await requireFeature(session, "waiter");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isUuid(body.branchId)) return badRequest("branchId is required");
  if (!isUuid(body.tableId)) return badRequest("tableId is required");
  if (
    body.customerId !== undefined &&
    body.customerId !== null &&
    !isUuid(body.customerId)
  ) {
    return badRequest("customerId is invalid");
  }
  // Reservations (025): the seat hand-off deep-links here with the
  // booking's id. When present, the order this creates is linked back
  // as the booking's seated order (validated + written below, in this
  // same transaction — the order path itself is unchanged).
  if (
    body.reservationId !== undefined &&
    body.reservationId !== null &&
    !isUuid(body.reservationId)
  ) {
    return badRequest("reservationId is invalid");
  }
  // Offline idempotency (waiter-offline, Oct 25 2026): the waiter
  // mints one clientRef per send and puts it on the online request
  // AND on the queued op — a create that DID land (response lost)
  // replays as the SAME order, never a second one. A ref the
  // server already holds answers with the existing order (201, the
  // same shape as a fresh create).
  if (
    body.clientRef !== undefined &&
    body.clientRef !== null &&
    !isUuid(body.clientRef)
  ) {
    return badRequest("clientRef is invalid");
  }
  // Waiter role boundary (lib/waiter-logic): the shared preparation
  // honours discount / override / fee fields for the TILL, but a
  // waiter rings menu items at menu prices only — a waiter request
  // carrying money fields is refused loudly, never silently priced.
  const forbiddenField = findWaiterForbiddenOrderField(body);
  if (forbiddenField) {
    return badRequest(
      `${forbiddenField} is set at the till — a waiter order cannot carry discounts or bill adjustments`,
    );
  }
  const linesError = validateWaiterLines(body.lines);
  if (linesError) return badRequest(linesError);

  const result = await withTenant(session.tenantId, async (client) => {
    // Idempotent replay (waiter-offline): this clientRef already
    // opened an order — return it, exactly as created, instead of
    // opening a second one on the same table.
    if (body.clientRef) {
      const dup = await client.query<{ id: string }>(
        "SELECT id FROM orders WHERE client_ref = $1",
        [body.clientRef],
      );
      if (dup.rows[0]) {
        const detail = await fetchOrderDetail(client, dup.rows[0].id);
        const tickets = await client.query(
          `SELECT *, (SELECT name FROM kitchen_stations WHERE id = kot_tickets.station_id) AS station_name
             FROM kot_tickets WHERE order_id = $1 ORDER BY kot_round, station_id`,
          [dup.rows[0].id],
        );
        return { detail, tickets: tickets.rows };
      }
    }
    const branch = await client.query(
      "SELECT id FROM branches WHERE id = $1 AND is_active = true",
      [body.branchId],
    );
    if (branch.rowCount === 0) return fail(400, { error: "Branch not found" });
    const table = await client.query(
      "SELECT id FROM dining_tables WHERE id = $1 AND branch_id = $2 AND is_active = true",
      [body.tableId, body.branchId],
    );
    if (table.rowCount === 0) {
      return fail(400, { error: "Table not found in this branch" });
    }
    if (body.customerId) {
      const customer = await client.query(
        "SELECT id FROM customers WHERE id = $1 AND is_active = true AND merged_into_id IS NULL",
        [body.customerId],
      );
      if (customer.rowCount === 0) {
        return fail(400, { error: "Customer not found" });
      }
    }
    const till = await findBranchOpenSession(client, body.branchId as string);
    if (!till) {
      return fail(409, {
        error: "No till session is open at this branch — a cashier must open the drawer before table orders can be taken",
        code: "NO_OPEN_SESSION",
      });
    }
    // Reservations (025): a seat hand-off must still be waiting —
    // seated, on THIS table and branch, with no order linked yet.
    // Anything else means the desk's link is stale; refuse loudly
    // BEFORE any order exists so staff can open the table plainly
    // from the floor plan instead of silently double-seating.
    if (body.reservationId) {
      const booking = await client.query(
        `SELECT status, table_id, branch_id, seated_order_id
           FROM reservations WHERE id = $1`,
        [body.reservationId],
      );
      const b = booking.rows[0];
      if (
        !b ||
        b.status !== "seated" ||
        b.seated_order_id !== null ||
        b.table_id !== body.tableId ||
        b.branch_id !== body.branchId
      ) {
        return fail(409, {
          error:
            "That booking is no longer waiting to be seated on this table — open the table from the floor plan instead",
          code: "RESERVATION_LINK_FAILED",
        });
      }
    }
    const prepared = await prepareOrder(client, body, "dine_in");
    if (isFailure(prepared)) return prepared;
    // Waiter attribution (owner order, Oct 25 2026 — "waiter ka
    // name b ay ... auto setup hona chahye"): the order's creator
    // IS the waiter on this route, so stamp him as
    // order_context.waiter_user_id — the till panel picker, the
    // KDS ticket and the boards all read the context, and without
    // this stamp they showed "Unassigned" for a waiter-rung order
    // even though the slip already fell back to the creator. A
    // picked waiter still wins wherever one was picked (this route
    // picks none); a non-waiter caller stamps nothing.
    const creatorWaiterId = await resolveCreatorWaiterId(client, session.userId);
    const persisted = await persistNewOrder(client, session, {
      branchId: body.branchId as string,
      tillSessionId: till.id as string,
      type: "dine_in",
      tableId: body.tableId as string,
      customerId: (body.customerId as string | undefined) ?? null,
      status: "open",
      source: "waiter",
      orderContext: creatorWaiterId
        ? { waiter_user_id: creatorWaiterId }
        : null,
      prepared,
    });
    // Stamp the idempotency key persistNewOrder does not take, so
    // a replay of this same send finds the order above.
    if (body.clientRef) {
      await client.query(
        "UPDATE orders SET client_ref = $1 WHERE id = $2",
        [body.clientRef, persisted.detail.id],
      );
    }
    if (body.reservationId) {
      const linked = await client.query(
        `UPDATE reservations
            SET seated_order_id = $2, updated_at = now()
          WHERE id = $1 AND seated_order_id IS NULL`,
        [body.reservationId, persisted.detail.id],
      );
      if (linked.rowCount !== 1) {
        // Pre-validated above; reaching this means a race — roll the
        // whole thing back (throwing inside withTenant) rather than
        // leave an order the booking book doesn't know about.
        throw new Error("Reservation link failed after order create");
      }
    }
    return persisted;
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  await emitTenantEvent(session.tenantId, "order.created", {
    orderId: result.detail.id,
    orderNumber: result.detail.order_number,
    branchId: result.detail.branch_id,
    status: result.detail.status,
    via: "waiter",
    actorUserId: session.userId,
  });
  if (result.tickets.length > 0) {
    await emitTenantEvent(session.tenantId, "ticket.created", {
      orderId: result.detail.id,
      orderNumber: result.detail.order_number,
      branchId: result.detail.branch_id,
      // Owner order, Oct 24 2026 (no auto-open): the till's
      // doorbell skips auto-presentation for waiter-originated
      // tickets — the order still appears in Recent Orders via
      // the refresh above, and the waiter prints his own
      // kitchen slip from his device.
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
  return NextResponse.json(
    { order: result.detail, tickets: result.tickets },
    { status: 201 },
  );
}

// GET /api/waiter/orders?branchId= — the waiter's OWN order history:
// only orders created by the signed-in waiter (created_by = session
// user), never another waiter's orders — so the waiter can look an
// old order up without ever seeing another staff member's money.
// Each row carries its table, its state inputs (status / paid_at /
// bill_requested + the shared kitchen rollup, so the client renders
// the same waiterOrderState words as the order panel) and its total
// — totals the waiter already sees on the table cards today.
// Newest first, 50 rows: a shift's history, not an archive.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const featureDenied = await requireFeature(session, "waiter");
  if (featureDenied) return featureDenied;
  const branchId = new URL(req.url).searchParams.get("branchId");
  if (branchId !== null && !isUuid(branchId)) {
    return badRequest("branchId is invalid");
  }

  const data = await withTenant(session.tenantId, async (client) => {
    const orders = await client.query(
      `SELECT o.id, o.order_number, o.table_id, dt.name AS table_name,
              o.status, o.grand_total_paisa, o.bill_requested,
              o.paid_at, o.created_at
         FROM orders o
         LEFT JOIN dining_tables dt ON dt.id = o.table_id
        WHERE o.created_by = $1
          ${branchId ? "AND o.branch_id = $2" : ""}
        ORDER BY o.created_at DESC
        LIMIT 50`,
      branchId ? [session.userId, branchId] : [session.userId],
    );
    const ids = orders.rows.map((r: { id: string }) => r.id);
    const tickets =
      ids.length > 0
        ? await client.query(
            `SELECT order_id, status, acknowledged_at
               FROM kot_tickets WHERE order_id = ANY($1)`,
            [ids],
          )
        : { rows: [] as { order_id: string; status: string; acknowledged_at: unknown }[] };
    const byOrder = new Map<string, { status: string; acknowledged_at: unknown }[]>();
    for (const t of tickets.rows) {
      const list = byOrder.get(t.order_id) ?? [];
      list.push(t);
      byOrder.set(t.order_id, list);
    }
    return {
      orders: orders.rows.map((o: Record<string, unknown>) => {
        const roll = rollupKitchenState(byOrder.get(o.id as string) ?? []);
        return {
          ...o,
          kitchen: { state: roll.state, acknowledged: roll.acknowledged },
        };
      }),
    };
  });
  return NextResponse.json(data);
}
