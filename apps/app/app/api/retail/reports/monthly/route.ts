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
import { fetchMyPermissions, requirePermission } from "@/lib/retail-permissions";
import { fetchMonthlySalesProfit } from "@/lib/retail-monthly-store";
import { resolveReportBranch } from "@/lib/retail-report-route";

// GET /api/retail/reports/monthly?year=YYYY — the monthly
// sales/profit chart data (Phase 5, Xona parity). Owner/supervisor
// only, gated on retail_counter (035 business-type gate first).
//
// One row per calendar month (Jan–Dec) of the year: revenue, cost
// and profit from the year's COMPLETED sales. Profit is the gross
// profit ESTIMATE (revenue − lines at current product cost, the
// lib/retail-dashboard.ts convention — no sale-time cost snapshot
// is stored) and is named "profit (est.)" on screen and in exports.
const ROLES = ["owner", "supervisor"] as const;
const YEAR_RE = /^\d{4}$/;

function yearInTenantTz(): number {
  return Number(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Karachi",
      year: "numeric",
    }).format(new Date()),
  );
}

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "reports");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "report:sales-by-day");
  if (permDenied) return permDenied;
  const branch = await resolveReportBranch(session, new URL(req.url).searchParams.get("branch"));
  if ("denied" in branch) return branch.denied;

  const raw = new URL(req.url).searchParams.get("year");
  const year = raw === null ? yearInTenantTz() : Number(raw);
  if (raw !== null && (!YEAR_RE.test(raw) || year < 2000 || year > 2100)) {
    return badRequest("year must be a four-digit year between 2000 and 2100");
  }

  const months = await withTenant(session.tenantId, (client) =>
    fetchMonthlySalesProfit(client, year, branch.branchId),
  );

  const canSeeProfit = (await fetchMyPermissions(session)).includes("profit_view");
  return NextResponse.json({
    year,
    months: canSeeProfit
      ? months
      : months.map((m) => ({ ...m, cost_paisa: null, profit_paisa: null })),
  });
}
