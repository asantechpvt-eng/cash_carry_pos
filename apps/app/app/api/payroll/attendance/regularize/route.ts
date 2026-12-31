import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  optTimestamp,
  readJson,
  reqString,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { requirePayrollAdminRole } from "@/lib/payroll-gate";
import { DATE_RE } from "@/lib/accounting";
import { isFailure } from "@/lib/till";
import { regularizeAttendance } from "@/lib/payroll";

const STATUSES = ["present", "absent", "leave", "half"] as const;

// POST /api/payroll/attendance/regularize — fix one staff-day with a
// reason + supervisor password (191, research M12). Owner-only + PIN
// session (the attendance-admin gate) AND the supervisor password in the
// body names the approver. Only the provided fields change; the row
// is stamped source='correction' so the device feed never overwrites
// it, and the audit log keeps before/after + reason.
// Body: { userId, workDate, status?, clockInAt?, clockOutAt?, reason, pin }
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requirePayrollAdminRole(session);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isUuid(body.userId)) return badRequest("userId is required");
  if (typeof body.workDate !== "string" || !DATE_RE.test(body.workDate)) {
    return badRequest("workDate must be YYYY-MM-DD");
  }
  const statusProvided = body.status !== undefined && body.status !== null;
  if (statusProvided && !STATUSES.includes(body.status as (typeof STATUSES)[number])) {
    return badRequest(`status must be one of: ${STATUSES.join(", ")}`);
  }
  const clockInAt = body.clockInAt === undefined ? undefined : optTimestamp(body.clockInAt);
  if (clockInAt === undefined && body.clockInAt !== undefined) {
    return badRequest("clockInAt must be an ISO timestamp or null");
  }
  const clockOutAt = body.clockOutAt === undefined ? undefined : optTimestamp(body.clockOutAt);
  if (clockOutAt === undefined && body.clockOutAt !== undefined) {
    return badRequest("clockOutAt must be an ISO timestamp or null");
  }
  if (clockInAt && clockOutAt && new Date(clockOutAt) <= new Date(clockInAt)) {
    return badRequest("clockOutAt must be after clockInAt");
  }
  const reason = reqString(body.reason, 500);
  if (!reason) return badRequest("A reason is required for an attendance correction");
  const password = typeof body.password === "string" ? body.password : null;

  const result = await withTenant(session.tenantId, (client) =>
    regularizeAttendance(client, session, {
      userId: body.userId as string,
      workDate: body.workDate as string,
      status: statusProvided ? (body.status as string) : null,
      clockInAt: body.clockInAt === undefined ? undefined : clockInAt,
      clockOutAt: body.clockOutAt === undefined ? undefined : clockOutAt,
      reason,
      password,
    }),
  );
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json({ record: result });
}
