import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireSession,
  unauthorized,
} from "@/lib/api";
import {
  fetchInventoryWorthPage,
  type InventoryWorthSort,
} from "@/lib/retail-reports-a-suite-store";
import {
  fetchTenantName,
  requireReportAccess,
  resolveReportBranch,
} from "@/lib/retail-report-route";

const SORTS: InventoryWorthSort[] = ["cost", "retail", "margin", "qty", "name"];

// GET /api/retail/reports/inventory-worth?page=&page_size=&q=&sort=
// — A-02 Net Inventory Worth, one page at a time (owner Dec 13,
// 2026: the all-rows page scrolled forever). Totals/count cover
// the whole filtered set; the export still carries every row.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireReportAccess(session, "inventory-worth");
  if (denied) return denied;
  const branch = await resolveReportBranch(session, new URL(req.url).searchParams.get("branch"));
  if ("denied" in branch) return branch.denied;
  const params = new URL(req.url).searchParams;
  const pageRaw = params.get("page");
  const pageSizeRaw = params.get("page_size");
  const sortRaw = params.get("sort") ?? "cost";
  if (pageRaw !== null && !/^\d+$/.test(pageRaw)) {
    return badRequest("page must be a positive number");
  }
  if (pageSizeRaw !== null && !/^\d+$/.test(pageSizeRaw)) {
    return badRequest("page_size must be a positive number");
  }
  if (!SORTS.includes(sortRaw as InventoryWorthSort)) {
    return badRequest("sort must be cost, retail, margin, qty or name");
  }
  const worth = await withTenant(session.tenantId, async (client) => ({
    business_name: await fetchTenantName(client, session.tenantId),
    ...(await fetchInventoryWorthPage(client, {
      page: pageRaw === null ? 1 : Number(pageRaw),
      pageSize: pageSizeRaw === null ? 100 : Number(pageSizeRaw),
      q: params.get("q") ?? "",
      category: params.get("category") ?? "",
      sort: sortRaw as InventoryWorthSort,
      branchId: branch.branchId,
    })),
  }));
  return NextResponse.json({ ...worth });
}
