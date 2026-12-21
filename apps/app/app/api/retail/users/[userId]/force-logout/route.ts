import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  forbidden,
  isUuid,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { pgErrorResponse } from "@/lib/pg-errors";
import { demoGuard } from "@/lib/demo-guard";

// POST /api/retail/users/[userId]/force-logout — owner only.
// One account, one active login (owner Dec 15, 2026): when a user's
// device is stuck (closed without logout, lost phone), the owner
// releases the account here so the user can log in again. Deleting
// the registry row kills the old token on its next API check.
// Cashier/supervisor get 403 — this is the owner's switch only.
export async function POST(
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
  const roleDenied = await requireRole(session, ["owner"]);
  if (roleDenied) return roleDenied;

  const { userId } = await params;
  if (!isUuid(userId)) return badRequest("userId is invalid");
  if (userId === session.userId) {
    return forbidden("Use Log out to sign out your own account");
  }

  try {
    const done = await withTenant(session.tenantId, async (client) => {
      const target = await client.query<{ full_name: string }>(
        "SELECT full_name FROM users WHERE id = $1",
        [userId],
      );
      if (target.rowCount === 0) return "missing" as const;
      const released = await client.query(
        "DELETE FROM user_active_sessions WHERE user_id = $1",
        [userId],
      );
      await audit(client, session, "staff.force_logout", "users", userId, {
        surface: "retail_users",
        was_logged_in: (released.rowCount ?? 0) > 0,
      });
      return (released.rowCount ?? 0) > 0 ? ("released" as const) : ("idle" as const);
    });
    if (done === "missing") {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true, wasLoggedIn: done === "released" });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
