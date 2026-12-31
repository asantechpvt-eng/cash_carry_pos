import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  readJson,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { fail, isFailure } from "@/lib/till";
import { punchAttendance } from "@/lib/payroll";

// POST /api/payroll/attendance/punch — punch ONE staff member in/out
// for today from the till (191, owner default: "at the till by
// cashier/manager (with PIN)"). Like the self clock route this is a
// deliberate whitelist: any signed-in session may call, but the
// supervisor password in the body is the gate and the approver is named
// in the audit log. Body: { userId | staffCode, action?: "in"|"out",
// pin }. staffCode is the barcode-card path: scanning the employee's
// printed card sends its staff code and toggles (first scan IN,
// second OUT). The day rules mirror the self clock route exactly.
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const hasUser = body.userId !== undefined && body.userId !== null;
  const hasCode = body.staffCode !== undefined && body.staffCode !== null;
  if (hasUser === hasCode) {
    return badRequest("Give exactly one of userId or staffCode");
  }
  if (hasUser && !isUuid(body.userId)) return badRequest("userId is invalid");
  if (hasCode && (typeof body.staffCode !== "string" || body.staffCode.trim() === "")) {
    return badRequest("staffCode is invalid");
  }
  const action = body.action ?? null;
  if (action !== null && action !== "in" && action !== "out") {
    return badRequest("action must be \"in\" or \"out\"");
  }
  const password = typeof body.password === "string" ? body.password : null;

  const result = await withTenant(session.tenantId, async (client) => {
    let userId = body.userId as string;
    if (hasCode) {
      const found = await client.query<{ id: string }>(
        `SELECT u.id FROM users u LEFT JOIN employee_profiles p ON p.user_id = u.id
          WHERE upper(u.staff_code) = upper($1)
            AND (u.is_active OR (u.email IS NULL AND u.role_id IS NULL))
            AND COALESCE(p.employment_status, 'active') = 'active'`,
        [(body.staffCode as string).trim()],
      );
      if (!found.rows[0]) {
        return fail(404, { error: "No staff member with that card code", code: "CARD_NOT_FOUND" });
      }
      userId = found.rows[0].id;
    }
    return punchAttendance(client, session, {
      userId,
      action: action as "in" | "out" | null,
      password,
    });
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json(result);
}
