// Shift roster store (166, Phase 3 People/Shop) — the DB access
// for staff_roster. The caller passes the tenant-scoped client
// (withTenant), like lib/bakery-karkhana-store.ts; RLS scopes every
// row to the tenant, and the SQL never filters by tenant_id itself.

import type { PoolClient } from "pg";
import type { RosterEntryInput } from "./staff-roster.ts";

export interface RosterStaffRow {
  id: string;
  full_name: string;
  role_name: string | null;
  branch_name: string | null;
}

export interface RosterEntryRow {
  id: string;
  user_id: string;
  full_name: string;
  role_name: string | null;
  work_date: string;
  start_time: string;
  end_time: string;
  station: string;
  notes: string | null;
}

/** Active staff members, for the roster picker (name + role + branch). */
export async function fetchRosterStaff(client: PoolClient): Promise<RosterStaffRow[]> {
  const res = await client.query(
    `SELECT u.id, u.full_name, r.name AS role_name, b.name AS branch_name
       FROM users u
       LEFT JOIN roles r ON r.id = u.role_id
       LEFT JOIN branches b ON b.id = u.branch_id
      WHERE u.is_active = true
      ORDER BY u.full_name`,
  );
  return res.rows as RosterStaffRow[];
}

/** One week's shifts, with the staff member's name on each row. */
export async function fetchRosterEntries(
  client: PoolClient,
  from: string,
  to: string,
): Promise<RosterEntryRow[]> {
  const res = await client.query(
    `SELECT r.id, r.user_id, u.full_name, ro.name AS role_name,
            r.work_date::text AS work_date, r.start_time, r.end_time,
            r.station, r.notes
       FROM staff_roster r
       JOIN users u ON u.id = r.user_id
       LEFT JOIN roles ro ON ro.id = u.role_id
      WHERE r.work_date >= $1 AND r.work_date <= $2
      ORDER BY r.work_date, r.start_time, u.full_name`,
    [from, to],
  );
  return res.rows as RosterEntryRow[];
}

/**
 * Add one shift. The UNIQUE (tenant_id, user_id, work_date) is the
 * one-shift-per-day rule — a duplicate is a 409 the route turns
 * into "already has a shift that day", never a silent double shift.
 */
export async function createRosterEntry(
  client: PoolClient,
  input: RosterEntryInput,
  createdBy: string | null,
): Promise<RosterEntryRow> {
  const res = await client.query(
    `INSERT INTO staff_roster (tenant_id, user_id, work_date, start_time, end_time, station, notes, created_by)
     SELECT tenant_id, $1, $2, $3, $4, $5, $6, $7
       FROM users WHERE id = $8
     RETURNING id, user_id, work_date::text AS work_date, start_time, end_time, station, notes`,
    [
      input.userId,
      input.workDate,
      input.startTime,
      input.endTime,
      input.station,
      input.notes,
      createdBy,
      input.userId,
    ],
  );
  if (res.rowCount === 0) throw new Error("Staff member not found");
  const row = res.rows[0] as RosterEntryRow;
  const name = await client.query("SELECT full_name FROM users WHERE id = $1", [input.userId]);
  row.full_name = name.rows[0]?.full_name ?? "";
  row.role_name = null;
  return row;
}

/** Remove one shift. Returns false when the id does not exist. */
export async function deleteRosterEntry(client: PoolClient, id: string): Promise<boolean> {
  const res = await client.query("DELETE FROM staff_roster WHERE id = $1", [id]);
  return (res.rowCount ?? 0) > 0;
}
