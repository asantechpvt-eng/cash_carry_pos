import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  error,
  isUuid,
  notFound,
  optInt,
  optString,
  optTimestamp,
  readJson,
  reqString,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import {
  ACTIVE_RESERVATION_STATUSES,
  fetchReservation,
  findTableConflicts,
  isTooFarPast,
  type ReservationStatus,
} from "@/lib/reservations";

type Ctx = { params: Promise<{ id: string }> };

const ROLES = ["owner", "supervisor", "cashier", "waiter"] as const;

async function gate(session: Parameters<typeof requireRole>[0]) {
  const featureDenied = await requireFeature(session, "reservations");
  if (featureDenied) return featureDenied;
  return requireRole(session, ROLES);
}

// GET /api/reservations/:id — one booking in the canonical shape.
export async function GET(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const denied = await gate(session);
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid reservation id");
  const row = await withTenant(session.tenantId, (client) =>
    fetchReservation(client, id),
  );
  if (!row) return notFound("Reservation not found");
  return NextResponse.json({ reservation: row });
}

// PUT /api/reservations/:id — edit a live booking (booked/confirmed
// only; seated/cancelled/no-show rows are history). The branch never
// changes — the wrong branch means cancel + re-book. The same ±90
// minute table-clash rule as create applies, excluding this booking.
// Body: { customerId?, guestName?, guestPhone?, tableId?,
//         reservedFor?, guests?, notes?, acknowledgeConflict? }
export async function PUT(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const denied = await gate(session);
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid reservation id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (body.branchId !== undefined) {
    return badRequest("A booking's branch cannot be changed — cancel it and book again at the right branch");
  }

  const result = await withTenant(session.tenantId, async (client) => {
    const current = await fetchReservation(client, id);
    if (!current) return { kind: "error" as const, status: 404, message: "Reservation not found" };
    if (!ACTIVE_RESERVATION_STATUSES.includes(current.status as ReservationStatus)) {
      return {
        kind: "error" as const,
        status: 409,
        message: `This booking is ${current.status.replace("_", " ")} — it can no longer be edited`,
      };
    }

    // Resolve the merged next state field by field.
    let customerId = current.customer_id;
    let guestName = current.guest_name;
    let guestPhone = current.guest_phone;
    if (body.customerId !== undefined) {
      if (body.customerId !== null && !isUuid(body.customerId)) {
        return { kind: "error" as const, status: 400, message: "customerId is invalid" };
      }
      customerId = body.customerId as string | null;
      if (customerId) {
        const cust = await client.query<{ name: string; phone: string }>(
          "SELECT name, phone FROM customers WHERE id = $1 AND is_active = true AND merged_into_id IS NULL",
          [customerId],
        );
        if (cust.rowCount === 0) {
          return { kind: "error" as const, status: 400, message: "Customer not found" };
        }
        // Attaching a customer refreshes the snapshot UNLESS the desk
        // also typed explicit values in this same save (handled below,
        // explicit fields win because they are applied after).
        guestName = cust.rows[0].name;
        guestPhone = cust.rows[0].phone;
      }
    }
    if (body.guestName !== undefined) {
      const name = reqString(body.guestName, 120);
      if (!name) return { kind: "error" as const, status: 400, message: "Guest name is required" };
      guestName = name;
    }
    if (body.guestPhone !== undefined) {
      const phone = optString(body.guestPhone, 40);
      if (phone === undefined) {
        return { kind: "error" as const, status: 400, message: "guestPhone must be a string" };
      }
      guestPhone = phone;
    }

    let tableId = current.table_id;
    if (body.tableId !== undefined) {
      if (body.tableId !== null && !isUuid(body.tableId)) {
        return { kind: "error" as const, status: 400, message: "tableId is invalid" };
      }
      tableId = body.tableId as string | null;
      if (tableId) {
        const table = await client.query(
          "SELECT id FROM dining_tables WHERE id = $1 AND branch_id = $2 AND is_active = true",
          [tableId, current.branch_id],
        );
        if (table.rowCount === 0) {
          return { kind: "error" as const, status: 400, message: "Table not found in this branch" };
        }
      }
    }

    let reservedFor = new Date(current.reserved_for).toISOString();
    if (body.reservedFor !== undefined) {
      const ts = optTimestamp(body.reservedFor);
      if (!ts) return { kind: "error" as const, status: 400, message: "reservedFor must be a valid date/time" };
      // The not-in-the-past rule guards the NEW time only: fixing a
      // phone number on a booking whose moment has just passed must
      // not become impossible.
      if (ts !== reservedFor && isTooFarPast(ts)) {
        return {
          kind: "error" as const,
          status: 400,
          message: "That time is in the past — pick the booking's actual date and time",
        };
      }
      reservedFor = ts;
    }

    let guests = current.guests;
    if (body.guests !== undefined) {
      const g = optInt(body.guests, current.guests, 1, 200);
      if (g === null) return { kind: "error" as const, status: 400, message: "guests must be between 1 and 200" };
      guests = g;
    }

    let notes = current.notes;
    if (body.notes !== undefined) {
      const n = optString(body.notes, 1000);
      if (n === undefined) return { kind: "error" as const, status: 400, message: "notes must be a string" };
      notes = n;
    }

    const conflicts = tableId
      ? await findTableConflicts(client, { tableId, reservedFor, excludeId: id })
      : [];
    if (conflicts.length > 0 && body.acknowledgeConflict !== true) {
      return { kind: "conflict" as const, conflicts };
    }

    await client.query(
      `UPDATE reservations
          SET customer_id = $2, guest_name = $3, guest_phone = $4,
              table_id = $5, reserved_for = $6, guests = $7, notes = $8,
              updated_at = now()
        WHERE id = $1`,
      [id, customerId, guestName, guestPhone, tableId, reservedFor, guests, notes],
    );
    await audit(client, session, "reservation.update", "reservation", id, {
      table_id: tableId,
      reserved_for: reservedFor,
      guests,
      conflict_acknowledged: conflicts.length > 0,
    });
    const row = await fetchReservation(client, id);
    return { kind: "ok" as const, row, warnings: conflicts };
  });

  if (result.kind === "error") return error(result.status, result.message);
  if (result.kind === "conflict") {
    return NextResponse.json(
      {
        error:
          "That table already has a booking close to this time — review the clash, then save anyway if it's deliberate",
        code: "TABLE_CONFLICT",
        conflicts: result.conflicts,
      },
      { status: 409 },
    );
  }
  return NextResponse.json({ reservation: result.row, warnings: result.warnings });
}
