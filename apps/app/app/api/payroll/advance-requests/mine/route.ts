import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  optInt,
  optString,
  readJson,
  requireFeature,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { fail, isFailure } from "@/lib/till";
import { notifyAdvanceRequested } from "@/lib/notifications";
import { emitTenantEvent } from "@/lib/realtime";
import { validateAdvanceAmount } from "@/lib/staff-requests";

// Self-scoped advance requests (My Requests, 085) — the advance
// sibling of the leave carve-out (../leaves/mine).
//
// RBAC note: payroll money is owner + accountant ONLY, BUT an
// advance REQUEST is deliberately whitelisted for ANY signed-in
// staff member, exactly like a leave request: the body carries NO
// user id, so a token can only ever file a request for its own
// owner. The request is NOT money yet — it becomes a real advance
// only when the owner or the accountant approves it (the decide
// route inserts the staff_advances row in the same transaction);
// until then it is a row in advance_requests and nothing else.
// The payroll feature gate still applies — feature OFF means no
// requests, same as no clock-ins.

interface AdvanceRequestRow {
  id: string;
  amount_paisa: number;
  reason: string | null;
  status: string;
  decided_at: string | null;
  decided_reason: string | null;
  decider_name: string | null;
  created_at: string;
}

// GET /api/payroll/advance-requests/mine — my own advance requests, newest first.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  // NOTE: no role gate here on purpose (see the header comment) — the
  // query is scoped to the caller's own user id, nothing else.
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const requests = await withTenant(session.tenantId, async (client) => {
    const res = await client.query<AdvanceRequestRow>(
      `SELECT a.id, a.amount_paisa, a.reason, a.status, a.decided_at,
              a.decided_reason, d.full_name AS decider_name, a.created_at
         FROM advance_requests a
         LEFT JOIN users d ON d.id = a.decided_by
        WHERE a.user_id = $1
        ORDER BY a.created_at DESC
        LIMIT 50`,
      [session.userId],
    );
    return res.rows;
  });
  return NextResponse.json({ advanceRequests: requests });
}

// POST /api/payroll/advance-requests/mine — file an advance request
// for MYSELF. Body: { amountPaisa, reason? }. Multiple pending
// requests are allowed (a second need is a second request — the
// decider sees them all); the decider, never the requester,
// turns one into money.
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const amount = optInt(body.amountPaisa, -1, 1, 1_000_000_000);
  const amountError = validateAdvanceAmount(amount === -1 ? null : amount);
  if (amountError) return badRequest(amountError);
  const reason = optString(body.reason, 500);
  if (reason === undefined) return badRequest("reason is invalid");
  // Notification (advance_requested) recipients, filled inside the
  // transaction on success — the owner + accountant decide money,
  // so both hear about it at once.
  let advanceAlertUserIds: string[] = [];
  const result = await withTenant(session.tenantId, async (client) => {
    const user = await client.query(
      "SELECT id, is_active FROM users WHERE id = $1",
      [session.userId],
    );
    if (!user.rows[0]) return fail(404, { error: "Staff member not found" });
    if (!user.rows[0].is_active) {
      return fail(400, {
        error: "That staff account is deactivated — reactivate it before requesting an advance",
        code: "USER_INACTIVE",
      });
    }
    const ins = await client.query(
      `INSERT INTO advance_requests (tenant_id, user_id, amount_paisa, reason)
       VALUES ($1,$2,$3,$4)
       RETURNING id, amount_paisa, reason, status, created_at`,
      [session.tenantId, session.userId, amount, reason],
    );
    await audit(client, session, "payroll.advance_request_self", "advance_request", ins.rows[0].id, {
      amount_paisa: amount,
    });
    advanceAlertUserIds = await notifyAdvanceRequested(client, session.tenantId, {
      requestId: ins.rows[0].id,
      userId: session.userId,
      amountPaisa: amount as number,
    });
    return { advanceRequest: ins.rows[0] as Record<string, unknown> };
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  if (advanceAlertUserIds.length > 0) {
    await emitTenantEvent(session.tenantId, "notification.created", {
      kind: "advance_requested",
      userIds: advanceAlertUserIds,
    });
  }
  return NextResponse.json(result, { status: 201 });
}
