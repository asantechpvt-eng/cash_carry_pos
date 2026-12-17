import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { fetchSupplierPayments } from "@/lib/retail-reports-c7-store";
import {
  fetchTenantName,
  parseReportRange,
  requireReportAccess,
  resolveReportBranch,
} from "@/lib/retail-report-route";

// GET /api/retail/reports/supplier-payments?from=YYYY-MM-DD&to=YYYY-MM-DD
// — A-10 Date Wise Supplier Payments: money paid to suppliers in
// the range, by day and by supplier. Purchases are deliberately NOT
// here — a received GRN is the purchase truth and lives on the
// purchases report, so this can never double-count a purchase.
// Custom Report Builder (owner Dec 7, 2026): ?supplier_id=<uuid>
// narrows to one supplier.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireReportAccess(session, "supplier-payments");
  if (denied) return denied;
  const branch = await resolveReportBranch(session, new URL(req.url).searchParams.get("branch"));
  if ("denied" in branch) return branch.denied;
  const parsed = parseReportRange(new URL(req.url).searchParams);
  if ("error" in parsed) return badRequest(parsed.error);
  const supplierId = new URL(req.url).searchParams.get("supplier_id");
  if (supplierId !== null && !isUuid(supplierId)) {
    return badRequest("supplier_id must be a valid id");
  }
  const report = await withTenant(session.tenantId, async (client) => ({
    business_name: await fetchTenantName(client, session.tenantId),
    ...(await fetchSupplierPayments(
      client,
      parsed.from,
      parsed.to,
      supplierId ?? null,
      branch.branchId,
    )),
  }));
  return NextResponse.json({ from: parsed.from, to: parsed.to, ...report });
}
