import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  notFound,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import {
  ATTENDANCE_MANAGER_ROLES,
  isMonthString,
  summarizeAttendance,
} from "@/lib/staff-attendance";

// GET /api/staff/[userId]?month=YYYY-MM — one staff member's detail
// (owner + manager/supervisor): profile (salary-free, same rule as
// the list) + the month's attendance days, each with its raw device
// punches attached so a corrected or machine-fed day shows its
// evidence, plus the month summary payroll's counting would use.
export async function GET(
  req: Request,
  { params }: { params: Promise<{ userId: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ATTENDANCE_MANAGER_ROLES);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;

  const { userId } = await params;
  if (!isUuid(userId)) return badRequest("userId is invalid");
  const monthParam = new URL(req.url).searchParams.get("month");
  if (monthParam !== null && !isMonthString(monthParam)) {
    return badRequest("month must be YYYY-MM");
  }

  const data = await withTenant(session.tenantId, async (client) => {
    const staffRes = await client.query(
      `SELECT u.id AS user_id, u.full_name, u.email, u.phone,
              u.staff_code, u.is_active, u.branch_id,
              r.name AS role_name, b.name AS branch_name,
              u.section_id, s.name AS section_name,
              p.designation, p.join_date::text AS join_date,
              COALESCE(p.employment_status, 'active') AS employment_status,
              p.device_user_id
         FROM users u
         LEFT JOIN roles r ON r.id = u.role_id
         LEFT JOIN branches b ON b.id = u.branch_id
         LEFT JOIN inventory_sections s ON s.id = u.section_id
         LEFT JOIN employee_profiles p ON p.user_id = u.id
        WHERE u.id = $1`,
      [userId],
    );
    if (staffRes.rowCount === 0) return null;

    let month = monthParam;
    if (!month) {
      const now = await client.query<{ m: string }>(
        "SELECT to_char(now() AT TIME ZONE 'Asia/Karachi', 'YYYY-MM') AS m",
      );
      month = now.rows[0]!.m;
    }
    const attRes = await client.query(
      `SELECT a.id, a.work_date::text AS work_date, a.clock_in_at,
              a.clock_out_at, a.status, a.note, a.marked_by,
              mb.full_name AS marked_by_name,
              a.source, a.corrected_at, a.updated_at
         FROM attendance_records a
         LEFT JOIN users mb ON mb.id = a.marked_by
        WHERE a.user_id = $1 AND to_char(a.work_date, 'YYYY-MM') = $2
        ORDER BY a.work_date`,
      [userId, month],
    );
    const punchRes = await client.query(
      `SELECT p.id, p.work_date::text AS work_date, p.punch_at,
              p.punch_state, p.device_serial
         FROM attendance_punches p
        WHERE p.user_id = $1 AND to_char(p.work_date, 'YYYY-MM') = $2
        ORDER BY p.punch_at`,
      [userId, month],
    );
    return { staff: staffRes.rows[0], month, records: attRes.rows, punches: punchRes.rows };
  });
  if (!data) return notFound("Staff member not found");

  const punchesByDate = new Map<string, unknown[]>();
  for (const p of data.punches) {
    const list = punchesByDate.get(p.work_date) ?? [];
    list.push(p);
    punchesByDate.set(p.work_date, list);
  }
  const records = data.records.map((r) => ({
    ...r,
    punches: punchesByDate.get(r.work_date) ?? [],
  }));
  return NextResponse.json({
    staff: data.staff,
    month: data.month,
    records,
    summary: summarizeAttendance(data.records),
  });
}
