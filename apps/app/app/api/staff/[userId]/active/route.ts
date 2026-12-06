import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  forbidden,
  isUuid,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import {
  ATTENDANCE_MANAGER_ROLES,
  canSetStaffActive,
} from "@/lib/staff-attendance";

// PUT /api/staff/[userId]/active — activate / deactivate a staff
// account (registration matrix, Oct 19 2026). Login refuses
// inactive users (auth_lookup only returns active rows), so
// deactivation is the off switch. The owner may (de)activate
// anyone except themself; the manager only floor roles — never the
// owner. Audit: staff.deactivate / staff.activate.
export async function PUT(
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
  const body = await readJson(req);
  if (typeof body?.isActive !== "boolean") {
    return badRequest("isActive (boolean) is required");
  }
  const isActive = body.isActive;

  const done = await withTenant(session.tenantId, async (client) => {
    const target = await client.query<{ role_name: string | null; is_active: boolean }>(
      `SELECT r.name AS role_name, u.is_active FROM users u
         LEFT JOIN roles r ON r.id = u.role_id WHERE u.id = $1`,
      [userId],
    );
    if (target.rowCount === 0) return "missing" as const;
    if (!canSetStaffActive(session.role, session.userId, userId, target.rows[0].role_name)) {
      return "denied" as const;
    }
    await client.query("UPDATE users SET is_active = $2 WHERE id = $1", [userId, isActive]);
    await audit(
      client, session,
      isActive ? "staff.activate" : "staff.deactivate",
      "users", userId,
      { target_role: target.rows[0].role_name },
    );
    return "ok" as const;
  });
  if (done === "missing") return NextResponse.json({ error: "Staff member not found" }, { status: 404 });
  if (done === "denied") {
    return forbidden(
      userId === session.userId
        ? "You cannot deactivate your own account"
        : "You cannot change this member's active status",
    );
  }
  return NextResponse.json({ ok: true, is_active: isActive });
}
