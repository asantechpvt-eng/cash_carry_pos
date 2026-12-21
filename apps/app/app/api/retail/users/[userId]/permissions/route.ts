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
import {
  fetchMyPermissions,
  fetchUserPermissionRows,
  requirePermission,
  storeUserPermissions,
} from "@/lib/retail-permissions";
import {
  effectivePermissions,
  parsePermissionTicks,
  validatePermissionGrant,
} from "@/lib/retail-permissions-core";
import { pgErrorResponse } from "@/lib/pg-errors";
import { demoGuard } from "@/lib/demo-guard";

// PUT /api/retail/users/[userId]/permissions — save a user's
// permission ticks (owner Dec 9, 2026, Nimbus copy 3/5). Body:
// { permissions: ["sell", "discount", ...] } — the ticked set.
// Rails: owner/supervisor with the users_manage tick; the owner
// account can never be restricted; nobody edits their own ticks
// (lockout prevention); a supervisor can never grant a tick he
// does not himself have and only the owner can grant Settings
// (lib/retail-permissions-core validatePermissionGrant). The
// change is audit-logged with before → after tick sets.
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
    return badRequest("You cannot change your own permissions");
  }
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parsePermissionTicks(body.permissions);
  if ("error" in parsed) return badRequest(parsed.error);

  const actorEffective = await fetchMyPermissions(session);
  try {
    const result = await withTenant(session.tenantId, async (client) => {
      const target = await client.query<{
        full_name: string;
        role_name: string | null;
      }>(
        `SELECT u.full_name, r.name AS role_name
           FROM users u LEFT JOIN roles r ON r.id = u.role_id
          WHERE u.id = $1`,
        [userId],
      );
      if (target.rowCount === 0) return { notFound: true as const };
      const targetRole = target.rows[0].role_name;
      if (!targetRole) {
        return {
          error:
            "This is a record-only staff member with no login — permissions do not apply",
        };
      }
      if ((await sessionRole(session)) === "supervisor" && targetRole === "owner") {
        return { forbidden: true as const };
      }
      const grantError = validatePermissionGrant({
        actorRole: (await sessionRole(session)),
        actorEffective,
        targetRole,
        ticks: parsed.ticks,
      });
      if (grantError) return { error: grantError.error };
      const beforeRows = await fetchUserPermissionRows(client, userId);
      const before = effectivePermissions(targetRole, beforeRows);
      await storeUserPermissions(
        client,
        session.tenantId,
        userId,
        parsed.ticks,
      );
      // Stored rows cover every permission, so the ticked set is
      // exactly the effective set (grant validation already
      // refused ceiling-locked ticks).
      const after = [...parsed.ticks];
      await audit(
        client,
        session,
        "staff.permissions.update",
        "users",
        userId,
        {
          name: target.rows[0].full_name,
          role: targetRole,
          before,
          after,
          surface: "retail_users",
        },
      );
      return { permissions: after };
    });
    if ("notFound" in result && result.notFound) {
      return notFound("User not found");
    }
    if ("forbidden" in result && result.forbidden) {
      return forbidden("Managers cannot change the owner account");
    }
    if ("error" in result && result.error) {
      return badRequest(result.error);
    }
    return NextResponse.json({ permissions: result.permissions });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
