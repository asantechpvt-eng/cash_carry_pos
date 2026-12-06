import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  error,
  isUuid,
  notFound,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { ATTENDANCE_MANAGER_ROLES } from "@/lib/staff-attendance";
import { backfillUnmatchedPunches } from "@/lib/attendance-device-server";

// PUT /api/staff/[userId]/device — set (or clear) the staff member's
// fingerprint enrolment id (employee_profiles.device_user_id).
// Owner + manager: enrolment mapping is attendance management, not
// pay data. The id is unique per tenant (DB partial unique index) —
// a clash is a loud 409, never a silent steal. Setting an id also
// ADOPTS that id's previously-unmatched punches: they attach to this
// member and their days are built from the machine feed.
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
  if (!body) return badRequest("Invalid JSON body");
  let deviceUserId: string | null = null;
  if (body.deviceUserId !== undefined && body.deviceUserId !== null && body.deviceUserId !== "") {
    if (typeof body.deviceUserId !== "string" || body.deviceUserId.trim().length > 64) {
      return badRequest("deviceUserId must be a short string or empty to clear");
    }
    deviceUserId = body.deviceUserId.trim();
  }

  const result = await withTenant(session.tenantId, async (client) => {
    const user = await client.query("SELECT id FROM users WHERE id = $1", [userId]);
    if (user.rowCount === 0) return { kind: "missing" as const };
    if (deviceUserId) {
      const clash = await client.query(
        "SELECT user_id FROM employee_profiles WHERE device_user_id = $1 AND user_id <> $2",
        [deviceUserId, userId],
      );
      if (clash.rowCount && clash.rowCount > 0) return { kind: "clash" as const };
    }
    // The profile row is the HR record; a member without one yet gets
    // a bare row carrying just the enrolment id (salary stays 0 /
    // untouched — pay fields are Payroll & HR's owner-only domain).
    await client.query(
      `INSERT INTO employee_profiles (tenant_id, user_id, device_user_id)
       VALUES ($1, $2, $3)
       ON CONFLICT (tenant_id, user_id) DO UPDATE SET
         device_user_id = EXCLUDED.device_user_id, updated_at = now()`,
      [session.tenantId, userId, deviceUserId],
    );
    await audit(client, session, "staff.device_id_set", "user", userId, {
      device_user_id: deviceUserId,
    });
    let adopted = 0;
    if (deviceUserId) {
      adopted = await backfillUnmatchedPunches(client, session.tenantId, deviceUserId, userId);
    }
    return { kind: "ok" as const, adopted };
  });
  if (result.kind === "missing") return notFound("Staff member not found");
  if (result.kind === "clash") {
    return error(409, "That device user ID is already assigned to another staff member");
  }
  return NextResponse.json({ userId, deviceUserId, adoptedPunches: result.adopted });
}
