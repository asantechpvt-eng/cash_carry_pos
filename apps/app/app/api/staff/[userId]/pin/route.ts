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
import { isValidPinFormat } from "@/lib/pin";
import {
  ATTENDANCE_MANAGER_ROLES,
  canManageStaffMember,
} from "@/lib/staff-attendance";

// PUT /api/staff/[userId]/pin — reset a staff member's PIN
// (registration matrix, Oct 19 2026). The owner may reset anyone's;
// the manager (supervisor) only floor roles' (cashier / waiter /
// kitchen / rider) — never the owner's, an accountant's or another
// manager's. The PIN is SET ONLY: hashed with bcrypt into
// user_credentials and never returned or displayed anywhere.
// Audit: staff.pin_reset.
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
  const pin = typeof body?.pin === "string" ? body.pin : "";
  if (!isValidPinFormat(pin)) {
    return NextResponse.json(
      { error: "PIN must be 4–6 digits", code: "PIN_INVALID" },
      { status: 400 },
    );
  }
  const pinHash = await bcrypt.hash(pin, 10);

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
      `INSERT INTO user_credentials (user_id, tenant_id, pin_hash)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id) DO UPDATE SET pin_hash = EXCLUDED.pin_hash`,
      [userId, session.tenantId, pinHash],
    );
    await audit(client, session, "staff.pin_reset", "users", userId, {
      target_role: target.rows[0].role_name,
    });
    return "ok" as const;
  });
  if (done === "missing") return NextResponse.json({ error: "Staff member not found" }, { status: 404 });
  if (done === "denied") {
    return forbidden("You cannot reset this member's PIN");
  }
  return NextResponse.json({ ok: true, pin_set: true });
}
