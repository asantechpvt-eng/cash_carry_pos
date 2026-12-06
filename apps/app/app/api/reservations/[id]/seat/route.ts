import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  error,
  isUuid,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { featureEnabledWithClient } from "@/lib/features";
import { fetchReservation } from "@/lib/reservations";

type Ctx = { params: Promise<{ id: string }> };

const ROLES = ["owner", "supervisor", "cashier", "waiter"] as const;

// POST /api/reservations/:id/seat — the party has arrived.
// Body: { tableId? } — the booking's own table, overridable at the
// door (the desk may move the party); required when the booking has
// no table yet ("Any table").
//
// SEAT NEVER CREATES AN ORDER. In this system an order is born with
// its first food round (lib/till.ts prepareOrder refuses an empty
// cart), and the kitchen must never see a phantom empty ticket — so
// seating is the hand-off, not the order:
//   * the booking becomes status=seated on the resolved table;
//   * if that table ALREADY has an open/held dine-in order (staff
//     started it, or the party was pre-seated), seated_order_id links
//     to it immediately;
//   * otherwise the response carries waiterUrl — a deep link into the
//     waiter view with branch + table + booking preselected. The
//     waiter opens the order there through the EXISTING
//     POST /api/waiter/orders path, which links seated_order_id back
//     to this booking when it carries the reservationId (same
//     transaction — no parallel order engine, no forked billing).
// When the waiter feature is off for the tenant there is no waiter
// view to hand off to: the booking still seats honestly, waiterUrl is
// null, and the desk rings the party up at the till as usual.
export async function POST(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const featureDenied = await requireFeature(session, "reservations");
  if (featureDenied) return featureDenied;
  const roleDenied = await requireRole(session, ROLES);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid reservation id");
  const body = (await readJson(req)) ?? {};
  const tableOverride = body.tableId ?? null;
  if (tableOverride !== null && !isUuid(tableOverride)) {
    return badRequest("tableId is invalid");
  }

  const result = await withTenant(session.tenantId, async (client) => {
    const current = await fetchReservation(client, id);
    if (!current) {
      return { kind: "error" as const, status: 404, message: "Reservation not found" };
    }
    if (current.status !== "booked" && current.status !== "confirmed") {
      return {
        kind: "error" as const,
        status: 409,
        message: `This booking is ${current.status.replace("_", " ")} — only a booked or confirmed party can be seated`,
      };
    }
    const tableId = (tableOverride as string | null) ?? current.table_id;
    if (!tableId) {
      return {
        kind: "error" as const,
        status: 400,
        message: "Choose a table to seat these guests at",
        code: "NO_TABLE",
      };
    }
    const table = await client.query<{ name: string }>(
      "SELECT name FROM dining_tables WHERE id = $1 AND branch_id = $2 AND is_active = true",
      [tableId, current.branch_id],
    );
    if (table.rowCount === 0) {
      return { kind: "error" as const, status: 400, message: "Table not found in this branch" };
    }

    // A live order already running on this table is the party's bill:
    // link it now instead of waiting for a hand-off that already
    // happened in the real world.
    const open = await client.query<{ id: string; order_number: number }>(
      `SELECT id, order_number FROM orders
        WHERE table_id = $1 AND type = 'dine_in' AND status IN ('open', 'held')
        ORDER BY created_at
        LIMIT 1`,
      [tableId],
    );
    const linkedOrder = open.rows[0] ?? null;

    await client.query(
      `UPDATE reservations
          SET status = 'seated', table_id = $2, seated_order_id = $3,
              updated_at = now()
        WHERE id = $1`,
      [id, tableId, linkedOrder?.id ?? current.seated_order_id],
    );
    await audit(client, session, "reservation.seat", "reservation", id, {
      table_id: tableId,
      table_name: table.rows[0].name,
      order_id: linkedOrder?.id ?? null,
      order_number: linkedOrder?.order_number ?? null,
    });

    const waiterOn = await featureEnabledWithClient(
      client,
      session.tenantId,
      "waiter",
    );
    const waiterUrl = waiterOn
      ? `/waiter?branchId=${current.branch_id}&tableId=${tableId}&reservationId=${id}` +
        (current.customer_id ? `&customerId=${current.customer_id}` : "")
      : null;
    const row = await fetchReservation(client, id);
    return {
      kind: "ok" as const,
      row,
      orderId: linkedOrder?.id ?? null,
      orderNumber: linkedOrder?.order_number ?? null,
      waiterUrl,
    };
  });

  if (result.kind === "error") {
    const code = "code" in result ? result.code : undefined;
    return NextResponse.json(
      { error: result.message, ...(code ? { code } : {}) },
      { status: result.status },
    );
  }
  return NextResponse.json({
    reservation: result.row,
    orderId: result.orderId,
    orderNumber: result.orderNumber,
    waiterUrl: result.waiterUrl,
  });
}
