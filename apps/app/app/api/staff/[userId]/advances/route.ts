import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { getAdvancesView } from "@/lib/payroll";

// GET /api/staff/[userId]/advances — a member's advances for the
// owner-facing staff detail. Advances are MONEY: this keeps the
// exact payroll posture — OWNER ONLY **and** a PIN-verified session
// (requireRole { pin: true }, the same gate /api/payroll/advances
// uses). The manager (supervisor) does NOT get advances here or
// anywhere in the Staff section: attendance is the manager's domain,
// pay privacy is untouched (lib/staff-attendance.ts canViewAdvances
// pins the same matrix in tests).
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ userId: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ["owner"], { pin: true });
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;

  const { userId } = await params;
  if (!isUuid(userId)) return badRequest("userId is invalid");

  const view = await withTenant(session.tenantId, async (client) => {
    const user = await client.query("SELECT id FROM users WHERE id = $1", [userId]);
    if (user.rowCount === 0) return null;
    return getAdvancesView(client, userId);
  });
  if (!view) return NextResponse.json({ error: "Staff member not found" }, { status: 404 });
  return NextResponse.json(view);
}
