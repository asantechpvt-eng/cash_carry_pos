import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireRole, badRequest, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { parseReportFilters } from "@/lib/reports";
import { customerReport } from "@/lib/reports-full";

// GET /api/reports/customers?from=&to=&branchId=&cashierId=&limit=
// Customer Report (Phase 8, M11): top customers by spend/orders plus
// the period's new vs returning vs repeat split, from the ONE customer
// database (orders.customer_id).
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "reports");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ["owner", "supervisor"], { pin: true });
  if (denied) return denied;
  const params = new URL(req.url).searchParams;
  const parsed = parseReportFilters(params);
  if ("error" in parsed) return badRequest(parsed.error);
  const limitRaw = Number(params.get("limit") ?? 20);
  const limit = Number.isInteger(limitRaw) ? Math.min(Math.max(limitRaw, 1), 100) : 20;
  const report = await withTenant(session.tenantId, (client) =>
    customerReport(client, parsed.filters, limit),
  );
  return NextResponse.json(report);
}
