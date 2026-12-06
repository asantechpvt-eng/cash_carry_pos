import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  optString,
  readJson,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { DATE_RE } from "@/lib/accounting";
import { audit } from "@/lib/api";
import { fail, isFailure } from "@/lib/till";
import { notifyLeaveRequested } from "@/lib/notifications";
import { emitTenantEvent } from "@/lib/realtime";

// Self-scoped leave requests (staff pack, 031) — the leave sibling of
// the attendance clock carve-out (../attendance/clock).
//
// RBAC note: Payroll & HR is owner-only + PIN, BUT a leave REQUEST is
// deliberately whitelisted for ANY signed-in staff member, exactly
// like clock-in: the body can carry NO user id, so a token can only
// ever file a request for its own owner. The owner still approves or
// rejects every request in Payroll & HR (the owner-side POST
// /api/payroll/leaves + decide routes are untouched); approval writes
// the 'leave' attendance rows, which is what makes the attendance day
// view show "On leave" for those days. The payroll feature gate still
// applies — feature OFF means no requests, same as no clock-ins.

interface LeaveRow {
  id: string;
  from_date: string;
  to_date: string;
  reason: string | null;
  status: string;
  decided_at: string | null;
  decided_reason: string | null;
  decider_name: string | null;
  created_at: string;
}

// GET /api/payroll/leaves/mine — my own leave requests, newest first.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  // NOTE: no role gate here on purpose (see the header comment) — the
  // query is scoped to the caller's own user id, nothing else.
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const leaves = await withTenant(session.tenantId, async (client) => {
    const res = await client.query<LeaveRow>(
      `SELECT l.id, l.from_date::text AS from_date, l.to_date::text AS to_date,
              l.reason, l.status, l.decided_at, l.decided_reason, d.full_name AS decider_name,
              l.created_at
         FROM leave_requests l
         LEFT JOIN users d ON d.id = l.decided_by
        WHERE l.user_id = $1
        ORDER BY l.created_at DESC
        LIMIT 50`,
      [session.userId],
    );
    return res.rows;
  });
  return NextResponse.json({ leaves });
}

// POST /api/payroll/leaves/mine — file a leave request for MYSELF.
// Body: { fromDate, toDate, reason? }. An overlapping PENDING request
// of my own is refused loudly (409 OVERLAP_PENDING) so the owner's
// queue never fills with duplicates of the same days; overlapping an
// already-decided request is allowed (plans change; the owner
// decides again).
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const { fromDate, toDate } = body;
  if (
    typeof fromDate !== "string" || !DATE_RE.test(fromDate) ||
    typeof toDate !== "string" || !DATE_RE.test(toDate)
  ) {
    return badRequest("fromDate and toDate must be YYYY-MM-DD");
  }
  if (toDate < fromDate) return badRequest("toDate is before fromDate");
  const reason = optString(body.reason, 500);
  if (reason === undefined) return badRequest("reason is invalid");
  // Notification (leave_requested) recipients, filled inside the
  // transaction on success — the owner is the only person who can
  // decide the request, so the owner's bell hears about it at once.
  let leaveAlertUserIds: string[] = [];
  const result = await withTenant(session.tenantId, async (client) => {
    const overlap = await client.query(
      `SELECT id FROM leave_requests
        WHERE user_id = $1 AND status = 'pending'
          AND from_date <= $3::date AND to_date >= $2::date
        LIMIT 1`,
      [session.userId, fromDate, toDate],
    );
    if ((overlap.rowCount ?? 0) > 0) {
      return fail(409, {
        error: "You already have a pending leave request covering these dates",
        code: "OVERLAP_PENDING",
      });
    }
    const ins = await client.query(
      `INSERT INTO leave_requests (tenant_id, user_id, from_date, to_date, reason)
       VALUES ($1,$2,$3,$4,$5)
       RETURNING id, from_date::text AS from_date, to_date::text AS to_date,
                 reason, status, created_at`,
      [session.tenantId, session.userId, fromDate, toDate, reason],
    );
    await audit(client, session, "payroll.leave_request_self", "leave_request", ins.rows[0].id, {
      fromDate, toDate,
    });
    leaveAlertUserIds = await notifyLeaveRequested(client, session.tenantId, {
      leaveId: ins.rows[0].id,
      userId: session.userId,
      fromDate,
      toDate,
    });
    return { leave: ins.rows[0] as Record<string, unknown> };
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  if (leaveAlertUserIds.length > 0) {
    await emitTenantEvent(session.tenantId, "notification.created", {
      kind: "leave_requested",
      userIds: leaveAlertUserIds,
    });
  }
  return NextResponse.json(result, { status: 201 });
}
