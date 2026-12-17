import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { fetchSalesInsights } from "@/lib/retail-insights-store";
import { resolveReportBranch } from "@/lib/retail-report-route";

// GET /api/retail/reports/insights?days=7|30 — rule-based sales
// insights (Wave 2 h7): daily revenue/units trend, top 10 products
// by revenue and by units, top category, best counter. Every figure
// is a plain sum over completed retail_sales rows (lib/retail-
// insights.ts) — factual labels only. Owner/supervisor, behind
// retail_counter (035 gate first).
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "reports");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "report:sales-insights");
  if (permDenied) return permDenied;
  const branch = await resolveReportBranch(session, new URL(req.url).searchParams.get("branch"));
  if ("denied" in branch) return branch.denied;
  const raw = new URL(req.url).searchParams.get("days");
  const days = raw === null ? 30 : Number(raw);
  if (days !== 7 && days !== 30) {
    return badRequest("days must be 7 or 30");
  }
  const insights = await withTenant(session.tenantId, (client) => fetchSalesInsights(client, days, branch.branchId));
  return NextResponse.json({ insights });
}
