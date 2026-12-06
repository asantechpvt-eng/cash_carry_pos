import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireRole, badRequest, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { itemsSold, parseReportFilters } from "@/lib/reports";

// GET /api/reports/items-sold?from=&to=&branchId=&cashierId=
// Per sold line (snapshot identity: item/variant, or the deal's name for
// deal lines): qty, gross, line discount, net, share — plus the
// per-category rollup.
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
    itemsSold(client, parsed.filters),
  );
  return NextResponse.json(report);
}
