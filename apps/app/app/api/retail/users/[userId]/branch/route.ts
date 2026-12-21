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
import { pgErrorResponse } from "@/lib/pg-errors";
import { demoGuard } from "@/lib/demo-guard";

// PUT /api/retail/users/[userId]/branch — assign/change a staff
// member's branch. OWNER ONLY (owner order Dec 8, 2026 ~14:46:
// branch switching is the owner's right only — staff are bound to
// their branch and cannot change it, not even a supervisor, and
// never their own). Audit-logged with from -> to.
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
  const roleDenied = await requireRole(session, ["owner"]);
  if (roleDenied) return roleDenied;

  const { userId } = await params;
  if (!isUuid(userId)) return badRequest("userId is invalid");
  if (userId === session.userId) {
    return forbidden("Only the owner can switch branches — your own branch cannot be changed here");
  }
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const branchId = body.branchId ?? body.branch_id;
  if (!isUuid(branchId)) return badRequest("branchId must be a valid id");

  try {
    const result = await withTenant(session.tenantId, async (client) => {
      const target = await client.query<{ branch_id: string | null; role_name: string | null }>(
        `SELECT u.branch_id, r.name AS role_name FROM users u
           LEFT JOIN roles r ON r.id = u.role_id WHERE u.id = $1`,
        [userId],
      );
      if (target.rowCount === 0) return null;
      if (target.rows[0].role_name === "owner") return "owner-target" as const;
      const branch = await client.query(
        "SELECT id, name FROM branches WHERE id = $1 AND is_active = true",
        [branchId],
      );
      if (branch.rowCount === 0) return "bad-branch" as const;
      const from = target.rows[0].branch_id;
      if (from === branchId) return { from, to: branchId, changed: false };
      await client.query(
        "UPDATE users SET branch_id = $1, updated_at = now() WHERE id = $2",
        [branchId, userId],
      );
      await audit(client, session, "staff.branch_change", "user", userId, {
        from,
        to: branchId,
        surface: "retail_users",
      });
      return { from, to: branchId, changed: true };
    });
    if (!result) return notFound("User not found");
    if (result === "owner-target") return forbidden("The owner account is not bound to a branch");
    if (result === "bad-branch") return badRequest("Branch not found");
    return NextResponse.json({ userId, branchId: result.to, changed: result.changed });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
