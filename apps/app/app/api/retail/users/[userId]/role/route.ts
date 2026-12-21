import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  forbidden,
  isUuid,
  notFound,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import {
  isRetailMatrixRole,
  isRetailMatrixRoleAllowedForBusinessType,
  RETAIL_MATRIX_ROLE_LABELS,
} from "@/lib/retail-roles-core";
import { getTenantBusinessType } from "@/lib/features";
import { pgErrorResponse } from "@/lib/pg-errors";
import { ensureTillCounterNo } from "@/lib/retail-till-identity-store";
import { tillLabel } from "@/lib/retail-device-counter";
import { demoGuard } from "@/lib/demo-guard";

// PUT /api/retail/users/[userId]/role — change a retail user's role.
// Owner, and (Dec 5, 2026 complete-access order) the manager /
// supervisor — with the rails: a supervisor can never promote
// anyone TO owner, never change the owner account's role, and
// (like the owner) never change their OWN role (lockout
// prevention). Only retail-family roles may be assigned here. The
// change is audit-logged with from → to.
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
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const permDenied = await requirePermission(session, "users_manage");
  if (permDenied) return permDenied;

  const { userId } = await params;
  if (!isUuid(userId)) return badRequest("userId is invalid");
  if (userId === session.userId) {
    return badRequest("You cannot change your own role");
  }
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isRetailMatrixRole(body.role)) {
    return badRequest(
      `role must be one of: ${Object.values(RETAIL_MATRIX_ROLE_LABELS).join(", ")}`,
    );
  }
  const newRole = body.role;
  if ((await sessionRole(session)) === "supervisor" && newRole === "owner") {
    return forbidden("Managers cannot promote anyone to owner");
  }
  // No-bakery sweep: the karigar role exists only for a bakery
  // tenant — a direct call must not promote anyone to it for retail.
  const businessType = await withTenant(session.tenantId, (client) =>
    getTenantBusinessType(client, session.tenantId),
  );
  if (!isRetailMatrixRoleAllowedForBusinessType(newRole, businessType)) {
    return forbidden("The Karigar role is only available for bakery tenants");
  }

  try {
    const result = await withTenant(session.tenantId, async (client) => {
      const target = await client.query<{ role_name: string | null }>(
        `SELECT r.name AS role_name FROM users u
           LEFT JOIN roles r ON r.id = u.role_id
          WHERE u.id = $1`,
        [userId],
      );
      if (target.rowCount === 0) return null;
      const from = target.rows[0].role_name;
      if ((await sessionRole(session)) === "supervisor" && from === "owner") {
        return "owner-target" as const;
      }
      if (from === newRole) return { from, to: newRole, changed: false };
      const roleRes = await client.query<{ id: string }>(
        `INSERT INTO roles (tenant_id, name, permissions)
         VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id, name) DO UPDATE SET name = EXCLUDED.name
         RETURNING id`,
        [session.tenantId, newRole, newRole === "owner" ? { all: true } : {}],
      );
      await client.query(
        "UPDATE users SET role_id = $1, till_counter_no = NULL, updated_at = now() WHERE id = $2",
        [roleRes.rows[0].id, userId],
      );
      // New role, new till at once (owner Dec 18): the old seat
      // is freed and a seat in the new role's range is assigned
      // now, so Counter History never loses the card and the
      // user never punches into the old counter's hisaab.
      const tillCounterNo = await ensureTillCounterNo(
        client,
        session.tenantId,
        userId,
      );
      await audit(client, session, "staff.role_change", "user", userId, {
        from,
        to: newRole,
        till_counter_no: tillCounterNo,
        surface: "retail_users",
      });
      return { from, to: newRole, changed: true, tillCounterNo };
    });
    if (!result) return notFound("User not found");
    if (result === "owner-target") {
      return forbidden("Managers cannot change the owner account's role");
    }
    const tillCounterNo =
      "tillCounterNo" in result ? result.tillCounterNo : null;
    return NextResponse.json({
      userId,
      role: result.to,
      changed: result.changed,
      till_counter_no: tillCounterNo,
      till_label: tillCounterNo === null ? null : tillLabel(tillCounterNo),
    });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
