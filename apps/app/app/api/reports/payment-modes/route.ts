import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireRole, badRequest, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { parseReportFilters, paymentModes } from "@/lib/reports";

// GET /api/reports/payment-modes?from=&to=&branchId=&cashierId=
// Applied amounts per payment method (method names are the snapshots
// the till stored — the tenant's configured names), each method's
// share, and refunds handed back per method.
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
    paymentModes(client, parsed.filters),
  );
  return NextResponse.json(report);
}
