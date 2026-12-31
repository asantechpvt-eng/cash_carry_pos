import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireRole,
  audit,
  badRequest,
  isUuid,
  readJson,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { ACCOUNTING_BOOKS_ROLES } from "@/lib/finance-roles";
import {
  PERIOD_RE,
  computeBlockers,
  findClosedPeriod,
  plReport,
} from "@/lib/accounting";
import { verifySupervisorPassword } from "@/lib/approver";
import { pgErrorResponse } from "@/lib/pg-errors";

// POST /api/accounting/periods/close — { month, branchId?, pin }
// Month close, WITH blockers: while any blocker exists the close is
// refused (409, blockers listed) — the discipline whose absence rotted
// the competitor's books. Closing needs the supervisor password, freezes
// the P&L snapshot into accounting_periods, and from then on any
// posting dated inside the month is refused PERIOD_CLOSED.
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "accounting");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ACCOUNTING_BOOKS_ROLES);
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const month = body.month;
  if (typeof month !== "string" || !PERIOD_RE.test(month)) {
    return badRequest("month must be YYYY-MM");
  }
  const branchId =
    body.branchId === undefined || body.branchId === null ? null : body.branchId;
  if (branchId !== null && !isUuid(branchId)) return badRequest("branchId is invalid");
  const password = typeof body.password === "string" ? body.password : null;
  if (!password) {
    return NextResponse.json(
      { error: "Closing a month requires the supervisor password", code: "APPROVAL_REQUIRED" },
      { status: 402 },
    );
  }

  try {
    const result = await withTenant(session.tenantId, async (client) => {
      const approver = await verifySupervisorPassword(client, password);
      if (!approver) {
        return { status: 401, payload: { error: "Incorrect supervisor password" } } as const;
      }
      const existing = await findClosedPeriod(client, branchId, month);
      if (existing && (existing.branch_id ?? null) === branchId) {
        return {
          status: 409,
          payload: { error: `Period ${month} is already closed for this scope`, code: "ALREADY_CLOSED" },
        } as const;
      }
      const blockers = await computeBlockers(client, month, branchId);
      if (blockers.length > 0) {
        return {
          status: 409,
          payload: {
            error: `${blockers.length} blocker(s) stand in the way of closing ${month} — resolve them and try again`,
            code: "CLOSE_BLOCKED",
            blockers,
          },
        } as const;
      }
      const snapshot = await plReport(client, month, branchId);
      const res = await client.query(
        `INSERT INTO accounting_periods (tenant_id, branch_id, period, snapshot, closed_by)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [session.tenantId, branchId, month, JSON.stringify(snapshot), approver.userId],
      );
      await audit(client, session, "accounting.period.close", "accounting_period", res.rows[0].id, {
        period: month,
        branch_id: branchId,
        net_profit_paisa: snapshot.net_profit_paisa,
        closed_by: approver.userId,
      });
      return { status: 201, payload: { period: res.rows[0] } } as const;
    });
    return NextResponse.json(result.payload, { status: result.status });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
