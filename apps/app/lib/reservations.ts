// Reservations (schema 025) — the front-desk booking book.
//
// One canonical read shape (RESERVATION_COLUMNS + RESERVATION_JOINS)
// feeds the list, the single read, and every mutation's response, so
// the screen can never show a booking differently from how the API
// stored it. Names that a screen displays are resolved by join at
// read time (branch, table, customer, seated order), while the
// guest's own name/phone are SNAPSHOTS stored on the row (see 025):
// a booking taken for "Ahmed, 0300…" keeps reading "Ahmed" even if
// the customer record is later edited or merged.

import type { PoolClient } from "pg";

export const RESERVATION_STATUSES = [
  "booked",
  "confirmed",
  "seated",
  "cancelled",
  "no_show",
] as const;

export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

/** Statuses that still hold their table slot (conflict checks, the
 *  upcoming list's default view, editability). */
export const ACTIVE_RESERVATION_STATUSES: readonly ReservationStatus[] = [
  "booked",
  "confirmed",
];

/**
 * The double-booking window: an active booking on the same table
 * whose time falls within ±90 minutes of the new one is a CONFLICT.
 * A conflict is a warning, never a block — restaurants double-book
 * deliberately (a party that may not show, a table that turns fast);
 * the desk sees the clash named and explicitly accepts it.
 */
export const CONFLICT_WINDOW_MINUTES = 90;

/** How far in the past a brand-new booking's time may sit (clock
 *  skew / "they just called, seat them at 7" typed at 7:03). */
export const PAST_GRACE_MINUTES = 5;

export const RESERVATION_COLUMNS = `
  r.id, r.branch_id, b.name AS branch_name,
  r.customer_id, c.name AS customer_name,
  r.guest_name, r.guest_phone,
  r.table_id, t.name AS table_name,
  r.reserved_for, r.guests, r.status, r.notes,
  r.created_by, r.seated_order_id, o.order_number AS seated_order_number,
  r.created_at, r.updated_at
`;

export const RESERVATION_JOINS = `
  FROM reservations r
  JOIN branches b ON b.id = r.branch_id
  LEFT JOIN customers c ON c.id = r.customer_id
  LEFT JOIN dining_tables t ON t.id = r.table_id
  LEFT JOIN orders o ON o.id = r.seated_order_id
`;

export interface ReservationRowDb {
  id: string;
  branch_id: string;
  branch_name: string;
  customer_id: string | null;
  customer_name: string | null;
  guest_name: string;
  guest_phone: string | null;
  table_id: string | null;
  table_name: string | null;
  reserved_for: string;
  guests: number;
  status: ReservationStatus;
  notes: string | null;
  created_by: string;
  seated_order_id: string | null;
  seated_order_number: number | null;
  created_at: string;
  updated_at: string;
}

/** One booking by id, in the canonical read shape (RLS-scoped). */
export async function fetchReservation(
  client: PoolClient,
  id: string,
): Promise<ReservationRowDb | null> {
  const res = await client.query<ReservationRowDb>(
    `SELECT ${RESERVATION_COLUMNS} ${RESERVATION_JOINS} WHERE r.id = $1`,
    [id],
  );
  return res.rows[0] ?? null;
}

export interface TableConflict {
  id: string;
  guest_name: string;
  guest_phone: string | null;
  reserved_for: string;
  guests: number;
  status: ReservationStatus;
}

/**
 * Active bookings on one table within ±CONFLICT_WINDOW_MINUTES of a
 * proposed time, soonest first. `excludeId` skips the booking being
 * edited (it never conflicts with itself).
 */
export async function findTableConflicts(
  client: PoolClient,
  args: { tableId: string; reservedFor: string; excludeId?: string | null },
): Promise<TableConflict[]> {
  const res = await client.query<TableConflict>(
    `SELECT id, guest_name, guest_phone, reserved_for, guests, status
       FROM reservations
      WHERE table_id = $1
        AND status IN ('booked', 'confirmed')
        AND reserved_for BETWEEN ($2::timestamptz - make_interval(mins => $3))
                             AND ($2::timestamptz + make_interval(mins => $3))
        AND ($4::uuid IS NULL OR id <> $4)
      ORDER BY reserved_for`,
    [
      args.tableId,
      args.reservedFor,
      CONFLICT_WINDOW_MINUTES,
      args.excludeId ?? null,
    ],
  );
  return res.rows;
}

/** Today's date (YYYY-MM-DD) in the business timezone — the list's
 *  default day, matching how the rest of the product dates things. */
export function karachiToday(): string {
  return new Date().toLocaleDateString("en-CA", {
    timeZone: "Asia/Karachi",
  });
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The [start, end) UTC instants of one Asia/Karachi calendar day.
 * Pakistan is UTC+5 year-round (no DST), so a fixed offset is exact.
 * Returns null for a malformed or impossible date.
 */
export function karachiDayWindow(
  date: string,
): { start: string; end: string } | null {
  if (!DATE_RE.test(date)) return null;
  const start = new Date(`${date}T00:00:00+05:00`);
  if (Number.isNaN(start.getTime())) return null;
  // Round-trip guard: "2026-02-31" parses leniently on some engines.
  if (start.toLocaleDateString("en-CA", { timeZone: "Asia/Karachi" }) !== date) {
    return null;
  }
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start: start.toISOString(), end: end.toISOString() };
}

/** True when a proposed booking time is too far in the past to be a
 *  new booking (beyond the small grace). */
export function isTooFarPast(iso: string): boolean {
  return new Date(iso).getTime() < Date.now() - PAST_GRACE_MINUTES * 60_000;
}
