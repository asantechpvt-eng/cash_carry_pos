import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireRole, badRequest, requireSession, unauthorized, requireFeature } from "@/lib/api";
import { ordersReport, parseOrdersReportQuery } from "@/lib/reports";

// GET /api/reports/orders?from=&to=&branchId=&cashierId=&page=&pageSize=
// Per-order report: one row per order in scope (every status, newest
// first, paginated), with scope totals that reconcile with Daily
// Sales and Payment Modes by construction — same stored figures,
// same filter scope, same definitions (see lib/reports.ts).
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "reports");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ["owner", "supervisor"], { pin: true });
  if (denied) return denied;
  const parsed = parseOrdersReportQuery(new URL(req.url).searchParams);
  if ("error" in parsed) return badRequest(parsed.error);
  const report = await withTenant(session.tenantId, (client) =>
    ordersReport(client, parsed.filters, parsed.page),
  );
  return NextResponse.json(report);
}
