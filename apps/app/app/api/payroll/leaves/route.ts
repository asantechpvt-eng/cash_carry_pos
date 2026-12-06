import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  optString,
  readJson,
  requireRole,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { requirePayrollAdminRole } from "@/lib/payroll-gate";
import { LEAVE_DECIDE_ROLES } from "@/lib/finance-roles";
import { DATE_RE } from "@/lib/accounting";

const COLS = `l.id, l.user_id, u.full_name, u.staff_code, l.from_date::text AS from_date,
  l.to_date::text AS to_date, l.reason, l.status, l.decided_by,
  d.full_name AS decided_by_name, l.decided_reason, l.decided_at, l.created_at, l.updated_at`;

// GET /api/payroll/leaves?status=&userId= — leave requests, newest first.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  // Role gate: owner + supervisor (LEAVE_DECIDE_ROLES, Oct 25 2026) —
  // deciding a leave is HR, not money, and these rows carry no salary
  // figure at all. PIN-verified, as before.
  const roleDenied = await requireRole(session, LEAVE_DECIDE_ROLES, { pin: true });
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
  const leaves = await withTenant(session.tenantId, async (client) => {
    const where: string[] = [];
    const values: unknown[] = [];
    if (status) { values.push(status); where.push(`l.status = $${values.length}`); }
    if (userId) { values.push(userId); where.push(`l.user_id = $${values.length}`); }
    const res = await client.query(
      `SELECT ${COLS}
         FROM leave_requests l
         JOIN users u ON u.id = l.user_id
         LEFT JOIN users d ON d.id = l.decided_by
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY l.created_at DESC LIMIT 200`,
      values,
    );
    return res.rows;
  });
  return NextResponse.json({ leaves });
}

// POST /api/payroll/leaves — request leave. Body: { userId?, fromDate,
// toDate, reason? }. userId defaults to the caller (a manager may file
// for somebody else).
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requirePayrollAdminRole(session);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const userId = body.userId ?? session.userId;
  if (!isUuid(userId)) return badRequest("userId is invalid");
  if (typeof body.fromDate !== "string" || !DATE_RE.test(body.fromDate)) {
    return badRequest("fromDate must be YYYY-MM-DD");
  }
  if (typeof body.toDate !== "string" || !DATE_RE.test(body.toDate)) {
    return badRequest("toDate must be YYYY-MM-DD");
  }
  if (body.toDate < body.fromDate) {
    return badRequest("toDate must be on or after fromDate");
  }
  const reason = optString(body.reason, 500);
  if (reason === undefined) return badRequest("reason is invalid");

  const leave = await withTenant(session.tenantId, async (client) => {
    const user = await client.query("SELECT id FROM users WHERE id = $1", [userId]);
    if (user.rowCount === 0) return null;
    const res = await client.query(
      `INSERT INTO leave_requests (tenant_id, user_id, from_date, to_date, reason)
       VALUES ($1,$2,$3::date,$4::date,$5)
       RETURNING id`,
      [session.tenantId, userId, body.fromDate, body.toDate, reason],
    );
    const id = res.rows[0].id as string;
    await audit(client, session, "payroll.leave_request", "leave_request", id, {
      user_id: userId, from: body.fromDate, to: body.toDate,
    });
    const row = await client.query(
      `SELECT ${COLS} FROM leave_requests l
         JOIN users u ON u.id = l.user_id
         LEFT JOIN users d ON d.id = l.decided_by
        WHERE l.id = $1`,
      [id],
    );
    return row.rows[0];
  });
  if (!leave) return badRequest("User not found");
  return NextResponse.json({ leave }, { status: 201 });
}
