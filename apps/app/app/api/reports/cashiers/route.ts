import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireRole, badRequest, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { parseReportFilters, salesByCashier } from "@/lib/reports";

// GET /api/reports/cashiers?from=&to=&branchId=&cashierId=
// Per cashier (the user who created the orders): sessions opened,
// orders, gross, average bill, refunds of their orders.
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
    salesByCashier(client, parsed.filters),
  );
  return NextResponse.json(report);
}
