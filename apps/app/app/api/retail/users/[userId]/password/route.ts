import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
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

// PUT /api/retail/users/[userId]/password — reset a retail user's
// login password (owner order, Dec 3 2026). The password twin of
// the PIN reset: the owner may reset anyone's; the manager
// (supervisor) anyone's except the owner account's (Dec 5, 2026).
// SET ONLY: bcrypt-hashed into
// user_credentials, never returned or displayed anywhere.
// Audit: staff.password_reset.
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
  const password = typeof body?.password === "string" ? body.password : "";
  if (password.length < 4) {
    return NextResponse.json(
      { error: "Password must be at least 4 characters", code: "PASSWORD_WEAK" },
      { status: 400 },
    );
  }
  const passwordHash = await bcrypt.hash(password, 10);

  try {
    const done = await withTenant(session.tenantId, async (client) => {
      const target = await client.query<{ role_name: string | null }>(
        `SELECT r.name AS role_name FROM users u
           LEFT JOIN roles r ON r.id = u.role_id WHERE u.id = $1`,
        [userId],
      );
      if (target.rowCount === 0) return "missing" as const;
      if (!canRetailActorManageMember((await sessionRole(session)), target.rows[0].role_name)) {
        return "denied" as const;
      }
      await client.query(
        `INSERT INTO user_credentials (user_id, tenant_id, password_hash)
         VALUES ($1, $2, $3)
         ON CONFLICT (user_id) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
        [userId, session.tenantId, passwordHash],
      );
      await audit(client, session, "staff.password_reset", "users", userId, {
        target_role: target.rows[0].role_name,
        surface: "retail_users",
      });
      return "ok" as const;
    });
    if (done === "missing") {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }
    if (done === "denied") {
      return forbidden("You cannot reset this user's password");
    }
    return NextResponse.json({ ok: true, password_set: true });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
