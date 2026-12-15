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
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import {
  canRetailActorManageMember,
  parseRetailUserUpdate,
} from "@/lib/retail-users";
import { ATTENDANCE_MANAGER_ROLES } from "@/lib/staff-attendance";
import { pgErrorResponse } from "@/lib/pg-errors";

// PATCH /api/retail/users/[userId] — edit a user's name + phone
// (owner order, Dec 3 2026). Role, PIN, password and active status
// have their own routes with their own gates. The manage matrix is
// the retail one (owner anyone; supervisor anyone except the owner
// account — Dec 5, 2026). Audit: staff.update.
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ userId: string }> },
) {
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
  const parsed = parseRetailUserUpdate(body);
  if ("error" in parsed) return badRequest(parsed.error);

  try {
    const done = await withTenant(session.tenantId, async (client) => {
      const target = await client.query<{ role_name: string | null }>(
        `SELECT r.name AS role_name FROM users u
           LEFT JOIN roles r ON r.id = u.role_id WHERE u.id = $1`,
        [userId],
      );
      if (target.rowCount === 0) return "missing" as const;
      if (!canRetailActorManageMember(session.role, target.rows[0].role_name)) {
        return "denied" as const;
      }
      if (parsed.email !== null) {
        const dupe = await client.query(
          "SELECT id FROM users WHERE id <> $2 AND email IS NOT NULL AND (lower(email) = lower($1) OR lower(split_part(email, '@', 1)) = lower(split_part($1, '@', 1))) LIMIT 1",
          [parsed.email, userId],
        );
        if (dupe.rowCount && dupe.rowCount > 0) return "conflict" as const;
      }
      await client.query(
        "UPDATE users SET full_name = $2, phone = $3, email = coalesce($4, email), updated_at = now() WHERE id = $1",
        [userId, parsed.name, parsed.phone, parsed.email],
      );
      await audit(client, session, "staff.update", "users", userId, {
        name: parsed.name,
        target_role: target.rows[0].role_name,
        surface: "retail_users",
      });
      return "ok" as const;
    });
    if (done === "missing") return notFound("User not found");
    if (done === "denied") return forbidden("You cannot edit this user");
    if (done === "conflict") return NextResponse.json({ error: "That username is already taken" }, { status: 409 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
