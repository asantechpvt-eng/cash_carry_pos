import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { fetchIncomeStatement } from "@/lib/retail-reports-a-suite-store";
import {
  fetchTenantName,
  parseReportRange,
  requireReportAccess,
  resolveReportBranch,
} from "@/lib/retail-report-route";
import { requirePermission } from "@/lib/retail-permissions";

// GET /api/retail/reports/income-statement?from=YYYY-MM-DD&to=YYYY-MM-DD
// — A-01 formal Shop Income Statement: gross sales, discounts,
// returns, sales tax collected, net revenue, COGS at actual batch
// cost (net of returns), gross profit, expenses by category, manual
// profits, net income. Revenue is ex-tax; returns include any
// sales-tax share on the returned lines (with GST off — the usual
// retail setting — the figure is exact).
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireReportAccess(session, "income-statement");
  if (denied) return denied;
  const branch = await resolveReportBranch(session, new URL(req.url).searchParams.get("branch"));
  if ("denied" in branch) return branch.denied;
  const profitDenied = await requirePermission(session, "profit_view");
  if (profitDenied) return profitDenied;
  const parsed = parseReportRange(new URL(req.url).searchParams);
  if ("error" in parsed) return badRequest(parsed.error);
  const report = await withTenant(session.tenantId, async (client) => ({
    business_name: await fetchTenantName(client, session.tenantId),
    ...(await fetchIncomeStatement(client, parsed.from, parsed.to, branch.branchId)),
  }));
  return NextResponse.json({ from: parsed.from, to: parsed.to, ...report });
}
