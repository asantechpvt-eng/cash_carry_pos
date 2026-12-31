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
  unauthorized,
} from "@/lib/api";
import {
  ATTENDANCE_MANAGER_ROLES,
  canManageStaffMember,
} from "@/lib/staff-attendance";

// PUT /api/staff/[userId]/password — reset a staff member's login
// password (registration matrix, Oct 19 2026). The owner may reset
// anyone's; the manager (supervisor) only floor roles' (cashier /
// waiter / kitchen / rider) — never the owner's, an accountant's or
// another manager's. The password is SET ONLY: hashed with bcrypt
// into user_credentials and never returned or displayed anywhere.
// Audit: staff.password_reset. (This is the password-based
// replacement for the old PIN reset route — the PIN system was
// removed on Dec 31, 2026.)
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
  const password = typeof body?.password === "string" ? body.password : "";
  if (password.length < 4) {
    return NextResponse.json(
      { error: "Password must be at least 4 characters", code: "PASSWORD_WEAK" },
      { status: 400 },
    );
  }
  const passwordHash = await bcrypt.hash(password, 10);

  const done = await withTenant(session.tenantId, async (client) => {
    const target = await client.query<{ role_name: string | null }>(
      `SELECT r.name AS role_name FROM users u
         LEFT JOIN roles r ON r.id = u.role_id WHERE u.id = $1`,
      [userId],
    );
    if (target.rowCount === 0) return "missing" as const;
    if (!canManageStaffMember(session.role, target.rows[0].role_name)) {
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
    });
    return "ok" as const;
  });
  if (done === "missing") return NextResponse.json({ error: "Staff member not found" }, { status: 404 });
  if (done === "denied") {
    return forbidden("You cannot reset this member's password");
  }
  return NextResponse.json({ ok: true, password_set: true });
}
