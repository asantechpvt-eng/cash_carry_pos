import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest, requireRole, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { stockInOutReport, type PeriodFilters } from "@/lib/inventory";
import { parseReportFilters } from "@/lib/reports";

// GET /api/inventory/in-out?from=&to=&branchId= — the owner's stock
// in & out summary for a period: every stock_movements row folded
// per ingredient into In / Out / Net with a kind breakdown, over
// the same trading-day period semantics as the COGS report. Its
// own route (rather than a field on /cogs) because it reads ALL
// movement kinds, not the deduction/reversal subset COGS is about,
// and the Inventory page loads the two independently.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  // Same gates as /api/inventory/cogs: inventory reporting is
  // owner/supervisor only.
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "inventory");
  if (featureDenied) return featureDenied;
  const parsed = parseReportFilters(new URL(req.url).searchParams);
  if ("error" in parsed) return badRequest(parsed.error);
  const f: PeriodFilters = {
    from: parsed.filters.from,
    to: parsed.filters.to,
    branchId: parsed.filters.branchId,
  };
  const report = await withTenant(session.tenantId, (client) =>
    stockInOutReport(client, f),
  );
  return NextResponse.json({ inOut: report });
}
