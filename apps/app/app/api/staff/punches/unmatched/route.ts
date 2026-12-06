import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { ATTENDANCE_MANAGER_ROLES } from "@/lib/staff-attendance";

// GET /api/staff/punches/unmatched — the unmatched bucket: punches
// whose device user id is not mapped to any staff member yet. They
// are NEVER silently dropped — owner/manager see them grouped by
// device user id (with day counts and the most recent punch) and fix
// the mapping from a member's detail (PUT /api/staff/[userId]/device),
// which adopts the whole backlog for that id.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ATTENDANCE_MANAGER_ROLES);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;

  const groups = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `SELECT device_user_id,
              count(*)::int AS punch_count,
              count(DISTINCT work_date)::int AS day_count,
              min(punch_at) AS first_punch_at,
              max(punch_at) AS last_punch_at,
              array_agg(DISTINCT device_serial) AS serials
         FROM attendance_punches
        WHERE user_id IS NULL
        GROUP BY device_user_id
        ORDER BY max(punch_at) DESC`,
    );
    return res.rows;
  });
  return NextResponse.json({ unmatched: groups });
}
