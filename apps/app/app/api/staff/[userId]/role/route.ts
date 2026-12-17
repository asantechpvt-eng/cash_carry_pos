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
import {
  STAFF_ROLES,
  isStaffRole,
  staffRolesForBusinessType,
} from "@/lib/staff-roles";
import { tenantBusinessType } from "@/lib/features";

// PUT /api/staff/[userId]/role — change a staff member's role.
// OWNER ONLY. Tenant-side role assignment did not exist before this
// route (staff were provisioned from the platform side); nothing in
// the existing RBAC grants role edits to the supervisor/manager, so
// this follows the conservative pattern and does not widen it. The
// role row is the tenant's own (find-or-create, exactly like the
// platform staff API does), never a shared/global row.
// Guards: you cannot change your OWN role (lockout prevention), the
// role must be one of the known staff roles, and the change is
// audit-logged with from → to.
export async function PUT(
  req: Request,
  { params }: { params: Promise<{ userId: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ["owner"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;

  const { userId } = await params;
  if (!isUuid(userId)) return badRequest("userId is invalid");
  if (userId === session.userId) {
    return badRequest("You cannot change your own role");
  }
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isStaffRole(body.role)) {
    return badRequest(`role must be one of: ${STAFF_ROLES.join(", ")}`);
  }
  const newRole = body.role;
  // Business-type dimension (owner Dec 5, 2026): the restaurant-
  // floor roles (kitchen / waiter) cannot be assigned in a retail-
  // family tenant — same rule as staff creation.
  const businessType = await tenantBusinessType(session.tenantId);
  if (!staffRolesForBusinessType(businessType).includes(newRole)) {
    return badRequest("That role is not available in this shop");
  }

  const result = await withTenant(session.tenantId, async (client) => {
    const target = await client.query<{ role_name: string | null; section_id: string | null }>(
      `SELECT r.name AS role_name, u.section_id FROM users u
         LEFT JOIN roles r ON r.id = u.role_id
        WHERE u.id = $1`,
      [userId],
    );
    if (target.rowCount === 0) return null;
    const from = target.rows[0].role_name;
    if (from === newRole) return { from, to: newRole, changed: false };
    // Section Staff is bound to its section (076): the role may
    // only be given to a member who already belongs to a section —
    // assign the section first (PUT /api/staff/[id]/section).
    if (newRole === "section_staff" && !target.rows[0].section_id) {
      return { sectionRequired: true as const };
    }

    const roleRes = await client.query<{ id: string }>(
      `INSERT INTO roles (tenant_id, name, permissions)
       VALUES ($1, $2, $3)
       ON CONFLICT (tenant_id, name) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [session.tenantId, newRole, newRole === "owner" ? { all: true } : {}],
    );
    await client.query("UPDATE users SET role_id = $1, till_counter_no = NULL, updated_at = now() WHERE id = $2", [
      roleRes.rows[0].id,
      userId,
    ]);
    await audit(client, session, "staff.role_change", "user", userId, { from, to: newRole });
    return { from, to: newRole, changed: true };
  });
  if (!result) return notFound("Staff member not found");
  if ("sectionRequired" in result) {
    return badRequest(
      "Section Staff must belong to a section — assign the member to a section first",
    );
  }
  return NextResponse.json({ userId, role: result.to, changed: result.changed });
}
