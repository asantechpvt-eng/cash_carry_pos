import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireRole, badRequest, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { parseReportFilters } from "@/lib/reports";
import { voidsAudit } from "@/lib/reports-full";

// GET /api/reports/voids-audit?from=&to=&branchId=&cashierId=&limit=
// Voids & Refunds Audit (Phase 8, M11): every void/refund in scope from order_voids — order, amount, reason, cashier, approver, time.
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
    voidsAudit(client, parsed.filters),
  );
  return NextResponse.json(report);
}
