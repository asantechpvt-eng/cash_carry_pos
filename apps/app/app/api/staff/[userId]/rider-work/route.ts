import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { ATTENDANCE_MANAGER_ROLES } from "@/lib/staff-attendance";
import { getRiderWork } from "@/lib/rider-work-server";

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const KARACHI_MONTH = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Karachi", year: "numeric", month: "2-digit",
});

// GET /api/staff/[userId]/rider-work?month= — the rider work block
// on the owner/manager-facing staff detail: same canonical figures
// the rider sees about himself (deliveries, fees, COD, settlement
// status; settled days are immutable snapshots). Owner + manager
// only — this is operational delivery data, the dispatch desk's
// domain. 404 when the member is not a rider.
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
  const month = new URL(req.url).searchParams.get("month") ?? KARACHI_MONTH.format(new Date());
  if (!MONTH_RE.test(month)) return badRequest("month must be YYYY-MM");

  const view = await withTenant(session.tenantId, async (client) => {
    const target = await client.query<{ role_name: string | null }>(
      `SELECT r.name AS role_name FROM users u
         LEFT JOIN roles r ON r.id = u.role_id WHERE u.id = $1`,
      [userId],
    );
    if (target.rowCount === 0 || target.rows[0].role_name !== "rider") return null;
    return getRiderWork(client, userId, month);
  });
  if (!view) return NextResponse.json({ error: "Rider not found" }, { status: 404 });
  return NextResponse.json(view);
}
