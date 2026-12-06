import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireRole, badRequest, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { parseReportFilters } from "@/lib/reports";
import { discountReport } from "@/lib/reports-full";

// GET /api/reports/discounts?from=&to=&branchId=&cashierId=&limit=
// Discount Report (Phase 8, M11): discount given per rule / manual / line, with approvers named for approval-gated discounts. Rows sum to the orders' stored discount total over the same scope.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "reports");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ["owner", "supervisor"], { pin: true });
  if (denied) return denied;
  const parsed = parseReportFilters(new URL(req.url).searchParams);
  if ("error" in parsed) return badRequest(parsed.error);
  const report = await withTenant(session.tenantId, (client) =>
    discountReport(client, parsed.filters),
  );
  return NextResponse.json(report);
}
