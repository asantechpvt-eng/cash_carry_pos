import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  forbidden,
  requireFeature,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { isMonthString, summarizeAttendance } from "@/lib/staff-attendance";

// GET /api/payroll/attendance/mine?month=YYYY-MM — MY attendance.
//
// Self-scoped, VIEW-ONLY (owner order, Oct 19 2026: staff see their
// own attendance; only Owner/Manager may change any). This is the
// read sibling of the clock + leaves/mine carve-outs: the rest of the
// payroll family is owner-only + PIN (salaries), but a member's own
// days carry no salary data, so any signed-in role may read its OWN
// record. The query is bound to session.userId in SQL — there is no
// code path that returns another member's rows. An explicit foreign
// userId is refused 403 (never silently ignored, never served).
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;

  const q = new URL(req.url).searchParams;
  const askedFor = q.get("userId");
  if (askedFor !== null && askedFor !== session.userId) {
    return forbidden("You can only view your own attendance");
  }
  const monthParam = q.get("month");
  if (monthParam !== null && !isMonthString(monthParam)) {
    return NextResponse.json({ error: "month must be YYYY-MM" }, { status: 400 });
  }

  const data = await withTenant(session.tenantId, async (client) => {
    let month = monthParam;
    if (!month) {
      const now = await client.query<{ m: string }>(
        "SELECT to_char(now() AT TIME ZONE 'Asia/Karachi', 'YYYY-MM') AS m",
      );
      month = now.rows[0]!.m;
    }
    const res = await client.query(
      `SELECT a.id, a.work_date::text AS work_date, a.clock_in_at,
              a.clock_out_at, a.status, a.note, a.source, a.corrected_at,
              (SELECT count(*)::int FROM attendance_punches p
                WHERE p.user_id = a.user_id AND p.work_date = a.work_date
              ) AS punch_count
         FROM attendance_records a
        WHERE a.user_id = $1 AND to_char(a.work_date, 'YYYY-MM') = $2
        ORDER BY a.work_date`,
      [session.userId, month],
    );
    return { month, records: res.rows };
  });

  return NextResponse.json({
    month: data.month,
    records: data.records,
    summary: summarizeAttendance(data.records),
  });
}
