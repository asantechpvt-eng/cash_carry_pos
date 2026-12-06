import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  readJson,
  requireRole,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { LEAVE_DECIDE_ROLES } from "@/lib/finance-roles";
import { fail, isFailure } from "@/lib/till";
import {
  isSelfDecision,
  validateDecisionReason,
} from "@/lib/staff-requests";

// POST /api/payroll/leaves/[id]/decide — { decision: "approved" | "rejected", reason? }.
// A rejection REQUIRES its reason (the requester must see why);
// an approval may carry one. Nobody decides their own request
// (403 SELF_DECIDE — the owner asking for leave is decided by the
// supervisor, and vice versa). Approving writes 'leave' attendance
// rows for every covered date — EXCEPT dates that already carry a
// present/half record (somebody who actually worked is never
// rewritten into leave) and dates already marked leave. The response
// names the days written and skipped, so the outcome is fully
// visible, never a partial silent success.
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  // Role gate: owner + supervisor (LEAVE_DECIDE_ROLES, Oct 25 2026)
  // with PIN — deciding a leave is HR, not money; these rows carry
  // no salary figure. The /payroll page itself stays owner +
  // accountant, so the supervisor decides from Staff instead.
  const roleDenied = await requireRole(session, LEAVE_DECIDE_ROLES, { pin: true });
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Leave request not found");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const decision = body.decision;
  const reasonError = validateDecisionReason(decision, body.reason);
  if (reasonError) return badRequest(reasonError);
  const reason =
    typeof body.reason === "string" && body.reason.trim() !== ""
      ? body.reason.trim()
      : null;

  const result = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      "SELECT * FROM leave_requests WHERE id = $1 FOR UPDATE",
      [id],
    );
    const leave = res.rows[0];
    if (!leave) return fail(404, { error: "Leave request not found" });
    if (leave.status !== "pending") {
      return fail(409, {
        error: `This leave request is already ${leave.status}`,
        code: "ALREADY_DECIDED",
      });
    }
    if (isSelfDecision(leave.user_id, session.userId)) {
      return fail(403, {
        error: "You cannot decide your own leave request — another manager decides it",
        code: "SELF_DECIDE",
      });
    }
    await client.query(
      `UPDATE leave_requests
          SET status = $2, decided_by = $3, decided_at = now(), decided_reason = $4, updated_at = now()
        WHERE id = $1`,
      [id, decision, session.userId, reason],
    );
    let daysWritten = 0;
    let daysSkipped = 0;
    if (decision === "approved") {
      const days = await client.query<{ d: string }>(
        `SELECT generate_series($1::date, $2::date, interval '1 day')::date::text AS d`,
        [leave.from_date, leave.to_date],
      );
      for (const { d } of days.rows) {
        const existing = await client.query<{ status: string }>(
          `SELECT status FROM attendance_records
            WHERE user_id = $1 AND work_date = $2::date`,
          [leave.user_id, d],
        );
        const cur = existing.rows[0]?.status;
        if (cur === "present" || cur === "half" || cur === "leave") {
          daysSkipped++;
          continue;
        }
        await client.query(
          `INSERT INTO attendance_records
             (tenant_id, user_id, work_date, status, note, marked_by)
           VALUES ($1,$2,$3::date,'leave',$4,$5)
           ON CONFLICT (tenant_id, user_id, work_date) DO UPDATE SET
             status = 'leave', note = EXCLUDED.note,
             marked_by = EXCLUDED.marked_by, updated_at = now()`,
          [
            session.tenantId,
            leave.user_id,
            d,
            `Approved leave (request ${id})`,
            session.userId,
          ],
        );
        daysWritten++;
      }
    }
    await audit(client, session, "payroll.leave_decide", "leave_request", id, {
      decision, days_written: daysWritten, days_skipped: daysSkipped,
      ...(reason ? { reason } : {}),
    });
    const row = await client.query(
      `SELECT l.id, l.user_id, u.full_name, l.from_date::text AS from_date,
              l.to_date::text AS to_date, l.reason, l.status, l.decided_by,
              d.full_name AS decided_by_name, l.decided_reason,
              l.decided_at, l.created_at, l.updated_at
         FROM leave_requests l JOIN users u ON u.id = l.user_id
         LEFT JOIN users d ON d.id = l.decided_by
        WHERE l.id = $1`,
      [id],
    );
    return { leave: row.rows[0], daysWritten, daysSkipped };
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json(result);
}
