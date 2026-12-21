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
  sessionRole,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { canRetailActorManageMember } from "@/lib/retail-users";
import { ATTENDANCE_MANAGER_ROLES } from "@/lib/staff-attendance";
import { pgErrorResponse } from "@/lib/pg-errors";
import { demoGuard } from "@/lib/demo-guard";

// PUT /api/retail/users/[userId]/active — activate / deactivate a
// retail user (owner order, Dec 3 2026). The retail twin of
// PUT /api/staff/[userId]/active: login refuses inactive users, so
// deactivation is the off switch. The owner may (de)activate anyone
// except themself; the manager anyone except the owner account and
// themself (Dec 5, 2026). Audit: staff.deactivate / staff.activate.
export async function PUT(
  req: Request,
  { params }: { params: Promise<{ userId: string }> },
) {
  const demoBlockedRes = demoGuard();
  if (demoBlockedRes) return demoBlockedRes;
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "users");
  if (moduleDenied) return moduleDenied;
  const roleDenied = await requireRole(session, [...ATTENDANCE_MANAGER_ROLES]);
  if (roleDenied) return roleDenied;
  const permDenied = await requirePermission(session, "users_manage");
  if (permDenied) return permDenied;

  const { userId } = await params;
  if (!isUuid(userId)) return badRequest("userId is invalid");
  const body = await readJson(req);
  if (typeof body?.isActive !== "boolean") {
    return badRequest("isActive (boolean) is required");
  }
  const isActive = body.isActive;

  try {
    const done = await withTenant(session.tenantId, async (client) => {
      const target = await client.query<{ role_name: string | null; is_active: boolean }>(
        `SELECT r.name AS role_name, u.is_active FROM users u
           LEFT JOIN roles r ON r.id = u.role_id WHERE u.id = $1`,
        [userId],
      );
      if (target.rowCount === 0) return "missing" as const;
      if (
        session.userId === userId ||
        !canRetailActorManageMember(await sessionRole(session), target.rows[0].role_name)
      ) {
        return "denied" as const;
      }
      await client.query("UPDATE users SET is_active = $2 WHERE id = $1", [
        userId,
        isActive,
      ]);
      if (!isActive) {
        // Deactivate = foran logout (audit Dec 19): purana token
        // expiry tak punching na kare.
        await client.query(
          "DELETE FROM user_active_sessions WHERE user_id = $1",
          [userId],
        ).catch(() => {});
      }
      await audit(
        client,
        session,
        isActive ? "staff.activate" : "staff.deactivate",
        "users",
        userId,
        { target_role: target.rows[0].role_name, surface: "retail_users" },
      );
      return "ok" as const;
    });
    if (done === "missing") {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }
    if (done === "denied") {
      return forbidden(
        userId === session.userId
          ? "You cannot deactivate your own account"
          : "You cannot change this user's active status",
      );
    }
    return NextResponse.json({ ok: true, is_active: isActive });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
