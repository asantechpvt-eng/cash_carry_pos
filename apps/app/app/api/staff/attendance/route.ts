import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { DATE_RE } from "@/lib/accounting";
import {
  ATTENDANCE_MANAGER_ROLES,
  karachiInstant,
  validateCorrectionInput,
} from "@/lib/staff-attendance";

// Attendance writes for OTHER people — Owner + Manager (supervisor)
// ONLY (owner order, Oct 19 2026). Two first-class flows share this
// route, distinguished by whether the day already has a record:
//
//   ADD (no record yet) — the manual fallback for when the fingerprint
//   machine is down: the manager adds the day directly (status +
//   clock in/out). Written with source='manual' and marked_by = the
//   actor, so a hand-added day is always distinguishable from machine
//   punches in the record and the staff detail. Audit:
//   staff.attendance_add.
//
//   CORRECT (record exists) — an audited correction layered over
//   whatever the machine/clock/manual flow produced: source becomes
//   'correction', corrected_at is stamped, marked_by = the actor, and
//   the audit row (staff.attendance_correct) carries before + after.
//   The day's RAW punches in attendance_punches are never touched —
//   the original machine evidence survives any correction.
//
// DELETE removes the day record entirely (audit staff.attendance_delete
// with the full snapshot). Raw punches still survive a delete.
//
// Salary safety: these routes sit OUTSIDE the /api/payroll family and
// return no pay data; Payroll & HR's owner-only + PIN gates are
// untouched. The payroll feature gate still applies. No PIN is
// required here — attendance correction is a floor operation the
// manager performs all day (the same owner+supervisor pairing the
// accounting gates use, minus the money).

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ATTENDANCE_MANAGER_ROLES);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;

  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const v = validateCorrectionInput(body);
  if (!v.ok) return badRequest(v.error);
  const input = v.value;
  const clockInAt = input.clockIn ? karachiInstant(input.workDate, input.clockIn) : null;
  const clockOutAt = input.clockOut ? karachiInstant(input.workDate, input.clockOut) : null;

  const result = await withTenant(session.tenantId, async (client) => {
    const user = await client.query(
      "SELECT id, branch_id FROM users WHERE id = $1",
      [input.userId],
    );
    if (user.rowCount === 0) return null;

    const beforeRes = await client.query(
      `SELECT id, status, note, clock_in_at, clock_out_at, source
         FROM attendance_records
        WHERE user_id = $1 AND work_date = $2::date`,
      [input.userId, input.workDate],
    );
    const before = beforeRes.rows[0] ?? null;
    const mode = before ? "corrected" : "added";

    const res = await client.query(
      `INSERT INTO attendance_records
         (tenant_id, user_id, branch_id, work_date, clock_in_at,
          clock_out_at, status, note, marked_by, source, corrected_at)
       VALUES ($1,$2,$3,$4::date,$5,$6,$7,$8,$9,$10,
               CASE WHEN $10 = 'correction' THEN now() ELSE NULL END)
       ON CONFLICT (tenant_id, user_id, work_date) DO UPDATE SET
         clock_in_at = EXCLUDED.clock_in_at,
         clock_out_at = EXCLUDED.clock_out_at,
         status = EXCLUDED.status, note = EXCLUDED.note,
         marked_by = EXCLUDED.marked_by, source = EXCLUDED.source,
         corrected_at = CASE WHEN EXCLUDED.source = 'correction'
                             THEN now() ELSE attendance_records.corrected_at END,
         updated_at = now()
       RETURNING id, work_date::text AS work_date, status, source, corrected_at`,
      [
        session.tenantId,
        input.userId,
        user.rows[0].branch_id ?? null,
        input.workDate,
        clockInAt,
        clockOutAt,
        input.status,
        input.note,
        session.userId,
        mode === "corrected" ? "correction" : "manual",
      ],
    );
    const after = {
      status: input.status,
      note: input.note,
      clock_in_at: clockInAt,
      clock_out_at: clockOutAt,
    };
    if (mode === "added") {
      await audit(client, session, "staff.attendance_add", "user", input.userId, {
        work_date: input.workDate,
        source: "manual",
        ...after,
      });
    } else {
      await audit(client, session, "staff.attendance_correct", "user", input.userId, {
        work_date: input.workDate,
        before: {
          status: before.status,
          note: before.note,
          clock_in_at: before.clock_in_at,
          clock_out_at: before.clock_out_at,
          source: before.source,
        },
        after,
      });
    }
    return { record: res.rows[0], mode };
  });
  if (!result) return badRequest("User not found");
  return NextResponse.json(result);
}

// DELETE /api/staff/attendance?userId=&workDate= — remove one day's
// record (owner + manager only). The audit row keeps the snapshot;
// raw device punches are NOT deleted.
export async function DELETE(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ATTENDANCE_MANAGER_ROLES);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;

  const q = new URL(req.url).searchParams;
  const userId = q.get("userId");
  const workDate = q.get("workDate");
  if (!userId || !isUuid(userId)) return badRequest("userId is required");
  if (!workDate || !DATE_RE.test(workDate)) return badRequest("workDate must be YYYY-MM-DD");

  const deleted = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `SELECT id, status, note, clock_in_at, clock_out_at, source
         FROM attendance_records
        WHERE user_id = $1 AND work_date = $2::date`,
      [userId, workDate],
    );
    const row = res.rows[0];
    if (!row) return null;
    await client.query("DELETE FROM attendance_records WHERE id = $1", [row.id]);
    await audit(client, session, "staff.attendance_delete", "user", userId, {
      work_date: workDate,
      deleted: {
        status: row.status,
        note: row.note,
        clock_in_at: row.clock_in_at,
        clock_out_at: row.clock_out_at,
        source: row.source,
      },
    });
    return row;
  });
  if (!deleted) return notFound("No attendance record for that day");
  return NextResponse.json({ deleted: true, workDate });
}
