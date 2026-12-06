import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireRole, badRequest, isUuid, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { ACCOUNTING_BOOKS_ROLES } from "@/lib/finance-roles";
import {
  PERIOD_RE,
  computeBlockers,
  findClosedPeriod,
} from "@/lib/accounting";

// GET /api/accounting/periods/blockers?month=YYYY-MM&branchId=
// What stands between this month and closing it — open drawers,
// unposted sales days, unsettled rider days, unfinished stock counts.
// The close action refuses while this list is non-empty; each blocker
// message names the fix.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "accounting");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ACCOUNTING_BOOKS_ROLES, { pin: true });
  if (denied) return denied;
  const q = new URL(req.url).searchParams;
  const month = q.get("month");
  const branchId = q.get("branchId");
  if (!month || !PERIOD_RE.test(month)) return badRequest("month must be YYYY-MM");
  if (branchId !== null && !isUuid(branchId)) return badRequest("branchId is invalid");
  const data = await withTenant(session.tenantId, async (client) => {
    const closed = await findClosedPeriod(client, branchId, month);
    const blockers = closed ? [] : await computeBlockers(client, month, branchId);
    return { month, branch_id: branchId, closed: Boolean(closed), blockers };
  });
  return NextResponse.json(data);
}
