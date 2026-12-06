import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  error,
  isUuid,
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
  RESERVATION_COLUMNS,
  RESERVATION_JOINS,
  RESERVATION_STATUSES,
  ACTIVE_RESERVATION_STATUSES,
  fetchReservation,
  findTableConflicts,
  isTooFarPast,
  karachiDayWindow,
  karachiToday,
  type ReservationStatus,
} from "@/lib/reservations";
import { notifyReservationNew } from "@/lib/notifications";
import { emitTenantEvent } from "@/lib/realtime";

// Reservations (schema 025) — the front-desk booking book. Front-desk
// roles only: owner / supervisor / cashier / waiter view and manage
// bookings; kitchen and rider never see the module (their nav entry
// is hidden and this gate refuses them regardless).
const ROLES = ["owner", "supervisor", "cashier", "waiter"] as const;

async function gate(session: Parameters<typeof requireRole>[0]) {
  const featureDenied = await requireFeature(session, "reservations");
  if (featureDenied) return featureDenied;
  return requireRole(session, ROLES);
}

// GET /api/reservations?branchId=&date=YYYY-MM-DD&status=&mode=upcoming
// Default: one Karachi calendar day (today), time order, every status.
// mode=upcoming: from now onward, soonest first (active bookings
// unless a status filter says otherwise).
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const denied = await gate(session);
  if (denied) return denied;

  const q = new URL(req.url).searchParams;
  const branchId = q.get("branchId");
  if (branchId !== null && branchId !== "" && !isUuid(branchId)) {
    return badRequest("branchId is invalid");
  }
  const statusRaw = q.get("status");
  if (
    statusRaw !== null &&
    statusRaw !== "" &&
    !(RESERVATION_STATUSES as readonly string[]).includes(statusRaw)
  ) {
    return badRequest(`status must be one of: ${RESERVATION_STATUSES.join(", ")}`);
  }
  const status = (statusRaw || null) as ReservationStatus | null;
  const mode = q.get("mode") === "upcoming" ? "upcoming" : "day";

  const rows = await withTenant(session.tenantId, async (client) => {
    const values: unknown[] = [];
    const where: string[] = [];
    if (branchId) {
      values.push(branchId);
      where.push(`r.branch_id = $${values.length}`);
    }
    if (mode === "upcoming") {
      where.push(`r.reserved_for >= now()`);
      if (status) {
        values.push(status);
        where.push(`r.status = $${values.length}`);
      } else {
        where.push(
          `r.status IN (${ACTIVE_RESERVATION_STATUSES.map((s) => `'${s}'`).join(", ")})`,
        );
      }
      values.push(200);
      const res = await client.query(
        `SELECT ${RESERVATION_COLUMNS} ${RESERVATION_JOINS}
          WHERE ${where.join(" AND ")}
          ORDER BY r.reserved_for ASC
          LIMIT $${values.length}`,
        values,
      );
      return res.rows;
    }
    const date = q.get("date") || karachiToday();
    const window = karachiDayWindow(date);
    if (!window) return null;
    values.push(window.start, window.end);
    where.push(
      `r.reserved_for >= $${values.length - 1} AND r.reserved_for < $${values.length}`,
    );
    if (status) {
      values.push(status);
      where.push(`r.status = $${values.length}`);
    }
    const res = await client.query(
      `SELECT ${RESERVATION_COLUMNS} ${RESERVATION_JOINS}
        WHERE ${where.join(" AND ")}
        ORDER BY r.reserved_for ASC`,
      values,
    );
    return res.rows;
  });
  if (rows === null) return badRequest("date must be YYYY-MM-DD");
  return NextResponse.json({ reservations: rows });
}

// POST /api/reservations — take a booking.
// Body: { branchId, customerId?, guestName?, guestPhone?, tableId?,
//         reservedFor, guests?, notes?, acknowledgeConflict? }
// A table clash within ±90 minutes is a WARNING, never a block: the
// first POST answers 409 { code: "TABLE_CONFLICT", conflicts } naming
// the other parties; the desk re-posts with acknowledgeConflict: true
// to book anyway (double-booking is a legitimate restaurant choice).
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const denied = await gate(session);
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");

  if (!isUuid(body.branchId)) return badRequest("branchId is required");
  const branchId = body.branchId;

  const customerIdRaw = body.customerId ?? null;
  if (customerIdRaw !== null && !isUuid(customerIdRaw)) {
    return badRequest("customerId is invalid");
  }
  const customerId = customerIdRaw as string | null;

  const tableIdRaw = body.tableId ?? null;
  if (tableIdRaw !== null && !isUuid(tableIdRaw)) {
    return badRequest("tableId is invalid");
  }
  const tableId = tableIdRaw as string | null;

  const reservedFor = optTimestamp(body.reservedFor);
  if (!reservedFor) return badRequest("reservedFor must be a valid date/time");
  if (isTooFarPast(reservedFor)) {
    return badRequest("That time is in the past — pick the booking's actual date and time");
  }
  const guests = optInt(body.guests, 2, 1, 200);
  if (guests === null) return badRequest("guests must be between 1 and 200");
  const guestNameGiven = body.guestName === undefined ? undefined : reqString(body.guestName, 120);
  if (guestNameGiven === null) return badRequest("Guest name is required");
  const guestPhoneGiven = optString(body.guestPhone, 40);
  if (guestPhoneGiven === undefined) return badRequest("guestPhone must be a string");
  const notes = optString(body.notes, 1000);
  if (notes === undefined) return badRequest("notes must be a string");
  const acknowledgeConflict = body.acknowledgeConflict === true;

  const result = await withTenant(session.tenantId, async (client) => {
    const branch = await client.query(
      "SELECT id FROM branches WHERE id = $1 AND is_active = true",
      [branchId],
    );
    if (branch.rowCount === 0) {
      return { kind: "error" as const, status: 400, message: "Branch not found" };
    }
    // Guest identity: an attached customer record provides the
    // snapshot defaults; explicit guestName/guestPhone in the body
    // win (the person on the phone may differ from the record holder).
    let snapshotName = guestNameGiven ?? null;
    let snapshotPhone = guestPhoneGiven ?? null;
    if (customerId) {
      const cust = await client.query<{ name: string; phone: string }>(
        "SELECT name, phone FROM customers WHERE id = $1 AND is_active = true AND merged_into_id IS NULL",
        [customerId],
      );
      if (cust.rowCount === 0) {
        return { kind: "error" as const, status: 400, message: "Customer not found" };
      }
      snapshotName = snapshotName ?? cust.rows[0].name;
      snapshotPhone = snapshotPhone ?? cust.rows[0].phone;
    }
    if (!snapshotName) {
      return {
        kind: "error" as const,
        status: 400,
        message: "Guest name is required — attach a customer or type the caller's name",
      };
    }
    if (tableId) {
      const table = await client.query(
        "SELECT id FROM dining_tables WHERE id = $1 AND branch_id = $2 AND is_active = true",
        [tableId, branchId],
      );
      if (table.rowCount === 0) {
        return { kind: "error" as const, status: 400, message: "Table not found in this branch" };
      }
    }
    const conflicts = tableId
      ? await findTableConflicts(client, { tableId, reservedFor })
      : [];
    if (conflicts.length > 0 && !acknowledgeConflict) {
      return { kind: "conflict" as const, conflicts };
    }
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO reservations
         (tenant_id, branch_id, customer_id, guest_name, guest_phone,
          table_id, reserved_for, guests, status, notes, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'booked',$9,$10)
       RETURNING id`,
      [
        session.tenantId,
        branchId,
        customerId,
        snapshotName,
        snapshotPhone,
        tableId,
        reservedFor,
        guests,
        notes,
        session.userId,
      ],
    );
    await audit(client, session, "reservation.create", "reservation", inserted.rows[0].id, {
      branch_id: branchId,
      table_id: tableId,
      reserved_for: reservedFor,
      guests,
      conflict_acknowledged: conflicts.length > 0,
    });
    // Notification (reservation_new): owner + cashier bells. The
    // creator is excluded — they just took the booking.
    const notifiedUserIds = await notifyReservationNew(client, session.tenantId, {
      reservationId: inserted.rows[0].id,
      guestName: snapshotName,
      guests,
      reservedForIso: reservedFor,
      actorUserId: session.userId,
    });
    const row = await fetchReservation(client, inserted.rows[0].id);
    return { kind: "ok" as const, row, warnings: conflicts, notifiedUserIds };
  });

  if (result.kind === "error") return error(result.status, result.message);
  if (result.kind === "conflict") {
    return NextResponse.json(
      {
        error:
          "That table already has a booking close to this time — review the clash, then book anyway if it's deliberate",
        code: "TABLE_CONFLICT",
        conflicts: result.conflicts,
      },
      { status: 409 },
    );
  }
  if (result.notifiedUserIds.length > 0) {
    await emitTenantEvent(session.tenantId, "notification.created", {
      kind: "reservation_new",
      userIds: result.notifiedUserIds,
    });
  }
  return NextResponse.json(
    { reservation: result.row, warnings: result.warnings },
    { status: 201 },
  );
}
