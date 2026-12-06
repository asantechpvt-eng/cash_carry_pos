import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  readJson,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { fail, isFailure } from "@/lib/till";

// POST /api/payroll/attendance/clock — self-service clock in/out.
// DELIBERATE WHITELIST (RBAC completion): the rest of the payroll
// family is owner-only + PIN, but this endpoint stays open to every
// signed-in user — it is self-scoped by construction (it only ever
// reads/writes the CALLER's own attendance row; the body carries no
// user id and no salary data is exposed), the same operational
// carve-out the till's loyalty-settings read uses. Gating it would
// kill staff clock-in, the one payroll flow staff perform themselves.
// Body: { action: "in" | "out" }. The day is TODAY in Asia/Karachi
// (the business timezone everywhere in this system). Clocking in
// creates the day's record as 'present' (a manager-marked absent/leave
// day is never silently overwritten); clocking out stamps the open
// record. Every refusal is loud: already clocked in, not clocked in,
// day already closed.
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const action = body.action;
  if (action !== "in" && action !== "out") {
    return badRequest("action must be \"in\" or \"out\"");
  }

  const result = await withTenant(session.tenantId, async (client) => {
    const today = await client.query<{ d: string }>(
      "SELECT (now() AT TIME ZONE 'Asia/Karachi')::date::text AS d",
    );
    const workDate = today.rows[0].d;
    const existing = await client.query(
      `SELECT id, status, clock_in_at, clock_out_at
         FROM attendance_records
        WHERE user_id = $1 AND work_date = $2::date`,
      [session.userId, workDate],
    );
    const row = existing.rows[0];
    if (action === "in") {
      if (row?.clock_in_at) {
        return fail(400, {
          error: "You are already clocked in for today",
          code: "ALREADY_CLOCKED_IN",
        });
      }
      if (row && (row.status === "absent" || row.status === "leave")) {
        return fail(400, {
          error: `Today is marked ${row.status} — a manager must correct the day before you can clock in`,
          code: "DAY_MARKED",
        });
      }
      const me = await client.query<{ branch_id: string | null }>(
        "SELECT branch_id FROM users WHERE id = $1",
        [session.userId],
      );
      const res = await client.query(
        `INSERT INTO attendance_records
           (tenant_id, user_id, branch_id, work_date, clock_in_at, status, marked_by)
         VALUES ($1,$2,$3,$4::date, now(), 'present', $2)
         ON CONFLICT (tenant_id, user_id, work_date) DO UPDATE SET
           clock_in_at = now(), status = 'present', updated_at = now()
         RETURNING id, work_date::text AS work_date, clock_in_at, clock_out_at, status`,
        [session.tenantId, session.userId, me.rows[0]?.branch_id ?? null, workDate],
      );
      await audit(client, session, "payroll.clock_in", "user", session.userId, {
        work_date: workDate,
      });
      return res.rows[0];
    }
    // action === "out"
    if (!row?.clock_in_at) {
      return fail(400, {
        error: "You are not clocked in today",
        code: "NOT_CLOCKED_IN",
      });
    }
    if (row.clock_out_at) {
      return fail(400, {
        error: "You have already clocked out for today",
        code: "ALREADY_CLOCKED_OUT",
      });
    }
    const res = await client.query(
      `UPDATE attendance_records
          SET clock_out_at = now(), updated_at = now()
        WHERE id = $1
        RETURNING id, work_date::text AS work_date, clock_in_at, clock_out_at, status`,
      [row.id],
    );
    await audit(client, session, "payroll.clock_out", "user", session.userId, {
      work_date: workDate,
    });
    return res.rows[0];
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json({ record: result });
}
