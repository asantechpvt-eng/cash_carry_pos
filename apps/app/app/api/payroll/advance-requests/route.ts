import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  requireFeature,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requirePayrollRole } from "@/lib/payroll-gate";

const COLS = `a.id, a.user_id, u.full_name, u.staff_code,
  a.amount_paisa, a.reason, a.status, a.decided_by,
  d.full_name AS decided_by_name, a.decided_reason, a.decided_at, a.created_at, a.updated_at`;

// GET /api/payroll/advance-requests?status=&userId= — the approval
// queue for the payroll roles (owner + accountant; at retail-family
// shops also the manager/supervisor — Dec 5, 2026), newest first.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requirePayrollRole(session);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const q = new URL(req.url).searchParams;
  const status = q.get("status");
  const userId = q.get("userId");
  if (status !== null && !["pending", "approved", "rejected"].includes(status)) {
    return badRequest("status must be pending, approved or rejected");
  }
  if (userId !== null && !isUuid(userId)) return badRequest("userId is invalid");
  const requests = await withTenant(session.tenantId, async (client) => {
    const where: string[] = [];
    const values: unknown[] = [];
    if (status) { values.push(status); where.push(`a.status = $${values.length}`); }
    if (userId) { values.push(userId); where.push(`a.user_id = $${values.length}`); }
    const res = await client.query(
      `SELECT ${COLS}
         FROM advance_requests a
         JOIN users u ON u.id = a.user_id
         LEFT JOIN users d ON d.id = a.decided_by
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY a.created_at DESC LIMIT 200`,
      values,
    );
    return res.rows;
  });
  return NextResponse.json({ advanceRequests: requests });
}
