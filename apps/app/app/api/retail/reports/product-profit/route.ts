import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { fetchProductProfit } from "@/lib/retail-reports-c7-store";
import {
  fetchTenantName,
  parseReportRange,
  requireReportAccess,
  resolveReportBranch,
} from "@/lib/retail-report-route";
import { requirePermission } from "@/lib/retail-permissions";

// GET /api/retail/reports/product-profit?from=YYYY-MM-DD&to=YYYY-MM-DD
// — G Product profit / margin: per product, revenue net of the bill
// discount allocated to it and of returns, COGS at actual batch
// cost net of returned batches, gross profit and margin %. The
// totals tie to the income statement (A-01) when sales tax and
// receipt adjustments are 0 — both are bill-level, never
// product-level.
// Premium filters (owner Dec 7, 2026): ?product_id=<uuid> narrows
// to one product, ?department=<uuid>|general narrows to one
// department — screen, totals and export all follow the same filter.
// Nimbus filters (owner Dec 7, 2026): ?supplier_id=<uuid> narrows
// to products from one supplier.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireReportAccess(session, "product-profit");
  if (denied) return denied;
  const branch = await resolveReportBranch(session, new URL(req.url).searchParams.get("branch"));
  if ("denied" in branch) return branch.denied;
  const profitDenied = await requirePermission(session, "profit_view");
  if (profitDenied) return profitDenied;
  const params = new URL(req.url).searchParams;
  const parsed = parseReportRange(params);
  if ("error" in parsed) return badRequest(parsed.error);
  const productId = params.get("product_id");
  if (productId !== null && !isUuid(productId)) {
    return badRequest("product_id must be a valid id");
  }
  const department = params.get("department");
  if (department !== null && department !== "general" && !isUuid(department)) {
    return badRequest("department must be a valid id or 'general'");
  }
  // Custom Report Builder "Item sales" (owner Dec 7, 2026, Nimbus
  // C-01 Items): one customer and/or one supplier.
  const customerId = params.get("customer_id");
  if (customerId !== null && !isUuid(customerId)) {
    return badRequest("customer_id must be a valid id");
  }
  const supplierId = params.get("supplier_id");
  if (supplierId !== null && !isUuid(supplierId)) {
    return badRequest("supplier_id must be a valid id");
  }
  const report = await withTenant(session.tenantId, async (client) => ({
    business_name: await fetchTenantName(client, session.tenantId),
    ...(await fetchProductProfit(client, parsed.from, parsed.to, {
      productId: productId ?? null,
      departmentId: department ?? null,
      customerId: customerId ?? null,
      supplierId: supplierId ?? null,
      branchId: branch.branchId,
    })),
  }));
  return NextResponse.json({ from: parsed.from, to: parsed.to, ...report });
}
