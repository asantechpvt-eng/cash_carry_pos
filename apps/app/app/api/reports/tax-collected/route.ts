import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireRole, badRequest, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { parseReportFilters } from "@/lib/reports";
import { taxCollected } from "@/lib/reports-full";

// GET /api/reports/tax-collected?from=&to=&branchId=&cashierId=&limit=
// Tax Collected (Phase 8, M11): per tax rate, taxable base + tax collected from the orders' stored tax_breakdown snapshots — the FBR-relevant figure.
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
    taxCollected(client, parsed.filters),
  );
  return NextResponse.json(report);
}
