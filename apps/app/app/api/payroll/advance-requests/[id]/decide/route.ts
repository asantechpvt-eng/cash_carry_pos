import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  readJson,
  requireFeature,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requirePayrollRole } from "@/lib/payroll-gate";
import { fail, isFailure } from "@/lib/till";
import {
  isSelfDecision,
  validateDecisionReason,
} from "@/lib/staff-requests";

// POST /api/payroll/advance-requests/[id]/decide — { decision: "approved" | "rejected", reason? }.
// A rejection REQUIRES its reason (the requester must see why);
// an approval may carry one. Nobody decides their own request
// (403 SELF_DECIDE — an accountant asking for an advance is decided
// by the owner, and vice versa). Approving makes the request REAL
// money: the decide route inserts the matching staff_advances row
// in the SAME transaction as the status update, so the advance
// appears in the payroll advances list, in the member's My Salary
// record and in the next finalized sheet's deduction exactly like
// an owner-entered advance — and a failed insert can never leave a
// request marked approved with no money behind it. A request is
// decided at most once (409 ALREADY_DECIDED on a second decision).
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  // Role gate: the payroll roles (lib/payroll-gate) with PIN — money
  // is decided by the finance pair only. The supervisor is refused
  // here by the same gate that keeps him out of the books.
  const roleDenied = await requirePayrollRole(session);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Advance request not found");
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
      "SELECT * FROM advance_requests WHERE id = $1 FOR UPDATE",
      [id],
    );
    const request = res.rows[0];
    if (!request) return fail(404, { error: "Advance request not found" });
    if (request.status !== "pending") {
      return fail(409, {
        error: `This advance request is already ${request.status}`,
        code: "ALREADY_DECIDED",
      });
    }
    if (isSelfDecision(request.user_id, session.userId)) {
      return fail(403, {
        error: "You cannot decide your own advance request — the other finance approver decides it",
        code: "SELF_DECIDE",
      });
    }
    await client.query(
      `UPDATE advance_requests
          SET status = $2, decided_by = $3, decided_at = now(), decided_reason = $4, updated_at = now()
        WHERE id = $1`,
      [id, decision, session.userId, reason],
    );
    let advanceId: string | null = null;
    if (decision === "approved") {
      const ins = await client.query(
        `INSERT INTO staff_advances
           (tenant_id, user_id, amount_paisa, given_on, note, created_by)
         VALUES ($1, $2, $3, (now() AT TIME ZONE 'Asia/Karachi')::date, $4, $5)
         RETURNING id`,
        [
          session.tenantId,
          request.user_id,
          request.amount_paisa,
          request.reason
            ? `Advance request — ${request.reason}`
            : "Advance request (approved)",
          session.userId,
        ],
      );
      advanceId = ins.rows[0].id as string;
    }
    await audit(client, session, "payroll.advance_request_decide", "advance_request", id, {
      decision,
      amount_paisa: request.amount_paisa,
      ...(advanceId ? { advance_id: advanceId } : {}),
      ...(reason ? { reason } : {}),
    });
    const row = await client.query(
      `SELECT a.id, a.user_id, u.full_name, a.amount_paisa, a.reason,
              a.status, a.decided_by, d.full_name AS decided_by_name,
              a.decided_reason, a.decided_at, a.created_at, a.updated_at
         FROM advance_requests a JOIN users u ON u.id = a.user_id
         LEFT JOIN users d ON d.id = a.decided_by
        WHERE a.id = $1`,
      [id],
    );
    return { advanceRequest: row.rows[0], advanceId };
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json(result);
}
