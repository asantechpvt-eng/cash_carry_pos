import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { fetchAllItemsReport } from "@/lib/retail-reports-custom";
import {
  fetchTenantName,
  requireReportAccess,
  resolveReportBranch,
} from "@/lib/retail-report-route";

// GET /api/retail/reports/all-items?item_id=&supplier_id=&department=&status=
// — Custom Report Builder "All items" (owner Dec 7, 2026): every
// product in the catalog with price, cost, supplier and stock on
// hand. No date range: this is the catalog as it is now. The same
// fetcher feeds the export, so screen and file always agree.
// Owner/supervisor only (the rows carry cost prices).
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireReportAccess(session, "inventory-snapshot");
  if (denied) return denied;
  const branch = await resolveReportBranch(session, new URL(req.url).searchParams.get("branch"));
  if ("denied" in branch) return branch.denied;
  const params = new URL(req.url).searchParams;
  const itemId = params.get("item_id");
  if (itemId !== null && !isUuid(itemId)) {
    return badRequest("item_id must be a valid id");
  }
  const supplierId = params.get("supplier_id");
  if (supplierId !== null && !isUuid(supplierId)) {
    return badRequest("supplier_id must be a valid id");
  }
  const department = params.get("department");
  if (
    department !== null &&
    department !== "general" &&
    !isUuid(department)
  ) {
    return badRequest("department must be a valid id or 'general'");
  }
  const status = params.get("status");
  if (
    status !== null &&
    status !== "all" &&
    status !== "in" &&
    status !== "low" &&
    status !== "out"
  ) {
    return badRequest("status must be all, in, low or out");
  }
  const report = await withTenant(session.tenantId, async (client) => ({
    business_name: await fetchTenantName(client, session.tenantId),
    items: await fetchAllItemsReport(client, session.tenantId, {
      itemId: itemId ?? null,
      supplierId: supplierId ?? null,
      departmentId: department ?? null,
      status: (status as "all" | "in" | "low" | "out" | null) ?? null,
      branchId: branch.branchId,
    }),
  }));
  return NextResponse.json(report);
}
