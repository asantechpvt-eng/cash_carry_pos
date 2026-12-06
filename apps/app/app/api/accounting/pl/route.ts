import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireRole, badRequest, isUuid, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { ACCOUNTING_BOOKS_ROLES } from "@/lib/finance-roles";
import { PERIOD_RE, plReport } from "@/lib/accounting";

// GET /api/accounting/pl?month=YYYY-MM&branchId=
// Profit & Loss for one month, read from the journal (reversed and
// reversing entries net out on their own). gross_sales_paisa is the
// reconciling figure: net sales + tax collected must equal the Daily
// Sales gross for the same scope — tax is carried through the P&L as
// a memorandum line precisely so that identity is visible.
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
  const report = await withTenant(session.tenantId, (client) =>
    plReport(client, month, branchId),
  );
  return NextResponse.json({ pl: report });
}
