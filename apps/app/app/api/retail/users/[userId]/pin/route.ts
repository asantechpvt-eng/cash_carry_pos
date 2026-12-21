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
import { isValidPinFormat } from "@/lib/pin";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { canRetailActorManageMember } from "@/lib/retail-users";
import { ATTENDANCE_MANAGER_ROLES } from "@/lib/staff-attendance";
import { pgErrorResponse } from "@/lib/pg-errors";
import { demoGuard } from "@/lib/demo-guard";

// PUT /api/retail/users/[userId]/pin — reset a retail user's till
// PIN (owner order, Dec 3 2026). The retail twin of
// PUT /api/staff/[userId]/pin: the owner may reset anyone's; the
// manager (supervisor) anyone's except the owner account's
// (Dec 5, 2026). The PIN is SET ONLY:
// bcrypt-hashed into user_credentials, never returned or displayed
// anywhere. Audit: staff.pin_reset.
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
  const pin = typeof body?.pin === "string" ? body.pin : "";
  if (!isValidPinFormat(pin)) {
    return NextResponse.json(
      { error: "PIN must be 4–6 digits", code: "PIN_INVALID" },
      { status: 400 },
    );
  }
  const pinHash = await bcrypt.hash(pin, 10);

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
        `INSERT INTO user_credentials (user_id, tenant_id, pin_hash)
         VALUES ($1, $2, $3)
         ON CONFLICT (user_id) DO UPDATE SET pin_hash = EXCLUDED.pin_hash`,
        [userId, session.tenantId, pinHash],
      );
      await audit(client, session, "staff.pin_reset", "users", userId, {
        target_role: target.rows[0].role_name,
        surface: "retail_users",
      });
      return "ok" as const;
    });
    if (done === "missing") {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }
    if (done === "denied") {
      return forbidden("You cannot reset this user's PIN");
    }
    return NextResponse.json({ ok: true, pin_set: true });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
