import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  optString,
  readJson,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { requirePayrollAdminRole } from "@/lib/payroll-gate";
import { DATE_RE } from "@/lib/accounting";

const STATUSES = ["present", "absent", "leave", "half"] as const;

// GET /api/payroll/attendance?date=YYYY-MM-DD | ?month=YYYY-MM (&userId=)
// The day view (or a month grid) of attendance records.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  // Role gate (RBAC completion): Payroll & HR is owner-only and
  // needs a PIN-verified session — salaries are the most private
  // data in the system.
  const roleDenied = await requirePayrollAdminRole(session);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const q = new URL(req.url).searchParams;
  const date = q.get("date");
  const month = q.get("month");
  const userId = q.get("userId");
  if (date !== null && !DATE_RE.test(date)) return badRequest("date must be YYYY-MM-DD");
  if (month !== null && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    return badRequest("month must be YYYY-MM");
  }
  if (!date && !month) return badRequest("Give date or month");
  if (userId !== null && !isUuid(userId)) return badRequest("userId is invalid");
  const records = await withTenant(session.tenantId, async (client) => {
    const where: string[] = [];
    const values: unknown[] = [];
    if (date) { values.push(date); where.push(`a.work_date = $${values.length}::date`); }
    if (month) { values.push(month); where.push(`to_char(a.work_date, 'YYYY-MM') = $${values.length}`); }
    if (userId) { values.push(userId); where.push(`a.user_id = $${values.length}`); }
    const res = await client.query(
      `SELECT a.id, a.user_id, u.full_name, a.branch_id,
              a.work_date::text AS work_date, a.clock_in_at, a.clock_out_at,
              a.status, a.note, a.marked_by, a.created_at, a.updated_at
         FROM attendance_records a
         JOIN users u ON u.id = a.user_id
        WHERE ${where.join(" AND ")}
        ORDER BY a.work_date, u.full_name`,
      values,
    );
    return res.rows;
  });
  return NextResponse.json({ records });
}

// POST /api/payroll/attendance — a manager marks (or corrects) one
// user's day. Body: { userId, workDate, status, note? }
// Upsert on (tenant, user, work_date): the day's record is the truth,
// and the audit log keeps who set it.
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
  if (!STATUSES.includes(body.status as (typeof STATUSES)[number])) {
    return badRequest(`status must be one of: ${STATUSES.join(", ")}`);
  }
  const note = optString(body.note, 500);
  if (note === undefined) return badRequest("note is invalid");

  const record = await withTenant(session.tenantId, async (client) => {
    const user = await client.query("SELECT id FROM users WHERE id = $1", [body.userId]);
    if (user.rowCount === 0) return null;
    const res = await client.query(
      `INSERT INTO attendance_records
         (tenant_id, user_id, work_date, status, note, marked_by)
       VALUES ($1,$2,$3::date,$4,$5,$6)
       ON CONFLICT (tenant_id, user_id, work_date) DO UPDATE SET
         status = EXCLUDED.status, note = EXCLUDED.note,
         marked_by = EXCLUDED.marked_by, updated_at = now()
       RETURNING id, work_date::text AS work_date, status`,
      [session.tenantId, body.userId, body.workDate, body.status, note, session.userId],
    );
    await audit(client, session, "payroll.attendance_mark", "user", body.userId as string, {
      work_date: body.workDate, status: body.status,
    });
    return res.rows[0];
  });
  if (!record) return badRequest("User not found");
  return NextResponse.json({ record });
}
