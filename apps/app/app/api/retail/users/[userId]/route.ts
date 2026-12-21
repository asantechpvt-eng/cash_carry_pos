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
  canRetailActorManageMember,
  parseRetailUserUpdate,
  retailUserNameTakenError,
} from "@/lib/retail-users";
import { retailUserNameTaken } from "@/lib/retail-user-name-store";
import { ATTENDANCE_MANAGER_ROLES } from "@/lib/staff-attendance";
import { pgErrorResponse } from "@/lib/pg-errors";
import { demoGuard } from "@/lib/demo-guard";

// PATCH /api/retail/users/[userId] — edit a user's name + phone
// (owner order, Dec 3 2026). Role, PIN, password and active status
// have their own routes with their own gates. The manage matrix is
// the retail one (owner anyone; supervisor anyone except the owner
// account — Dec 5, 2026). Audit: staff.update.
export async function PATCH(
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
      if (!canRetailActorManageMember((await sessionRole(session)), target.rows[0].role_name)) {
        return "denied" as const;
      }
      // Rename se bhi same-name duplicate nahi banega (owner Dec 19).
      if (await retailUserNameTaken(client, session.tenantId, parsed.name, userId)) {
        return "name-conflict" as const;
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
    if (done === "name-conflict") return NextResponse.json({ error: retailUserNameTakenError(parsed.name), code: "NAME_TAKEN" }, { status: 409 });
    if (done === "conflict") return NextResponse.json({ error: "That username is already taken" }, { status: 409 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

// DELETE /api/retail/users/[userId] — delete a user (owner
// Dec 16: "Main server user delete option, owner safe confirm,
// history preserve, cannot delete self/last owner"). Soft delete:
// login band (is_active false + credentials + active session
// gone), username free, lekin sales/ledger/history rows aur naam
// bilkul preserve — history kabhi nahi udti. Sirf owner delete
// kar sakta hai; khud ko aur akhri owner ko kabhi nahi.
export async function DELETE(
  _req: Request,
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
  if ((await sessionRole(session)) !== "owner") {
    return forbidden("Only the owner can delete a user");
  }
  const permDenied = await requirePermission(session, "users_manage");
  if (permDenied) return permDenied;
  const { userId } = await params;
  if (!isUuid(userId)) return badRequest("userId is invalid");
  if (userId === session.userId) {
    return forbidden("You cannot delete your own account");
  }
  try {
    const done = await withTenant(session.tenantId, async (client) => {
      const target = await client.query<{ role_name: string | null; full_name: string; email: string | null; is_active: boolean }>(
        `SELECT r.name AS role_name, u.full_name, u.email, u.is_active FROM users u
           LEFT JOIN roles r ON r.id = u.role_id WHERE u.id = $1`,
        [userId],
      );
      if (target.rowCount === 0) return "missing" as const;
      // Pehle se deleted hai to dobara delete bhi OK — list se
      // gayab hi rahega, error nahi (owner Dec 19).
      if (target.rows[0].email?.startsWith("deleted-")) return "ok" as const;
      // Last-owner block sirf ACTIVE owner par: inactive Owner
      // delete ho sakta hai, woh akhri active owner nahi hai.
      if (target.rows[0].role_name === "owner" && target.rows[0].is_active) {
        const owners = await client.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM users u
             JOIN roles r ON r.id = u.role_id
            WHERE r.name = 'owner' AND u.is_active = true`,
        );
        if ((owners.rows[0]?.n ?? 0) <= 1) return "last-owner" as const;
      }
      const stamp = Date.now();
      await client.query(
        `UPDATE users
            SET is_active = false,
                till_counter_no = NULL,
                email = CASE WHEN email IS NULL THEN NULL
                             ELSE 'deleted-' || $2 || '-' || email END,
                updated_at = now()
          WHERE id = $1`,
        [userId, String(stamp)],
      );
      await client.query("DELETE FROM user_credentials WHERE user_id = $1", [userId]).catch(() => {});
      await client.query("DELETE FROM user_active_sessions WHERE user_id = $1", [userId]).catch(() => {});
      await audit(client, session, "staff.delete", "users", userId, {
        name: target.rows[0].full_name,
        target_role: target.rows[0].role_name,
        history_preserved: true,
        surface: "retail_users",
      });
      return "ok" as const;
    });
    if (done === "missing") return notFound("User not found");
    if (done === "last-owner") return forbidden("You cannot delete the last owner account");
    return NextResponse.json({ ok: true, deleted: true, history_preserved: true });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
