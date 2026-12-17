import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireSession, unauthorized } from "@/lib/api";
import { fetchSupplierLedger } from "@/lib/retail-supplier-ledger-store";
import {
  fetchTenantName,
  requireReportAccess,
  resolveReportBranch,
} from "@/lib/retail-report-route";

// GET /api/retail/reports/suppliers — Custom Report Builder
// "Suppliers" (owner Dec 7, 2026): every supplier with all-time
// purchases, payments and what is still owed. The ledger summary
// with no range bounds is all-time (inRangeBounds returns true for
// null bounds); remainingBalancePaisa reconciles exactly with the
// payable rule (opening + adjustments + purchases − payments −
// sent returns). Owner/supervisor only.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireReportAccess(session, "supplier-ledgers");
  if (denied) return denied;
  const branch = await resolveReportBranch(session, new URL(req.url).searchParams.get("branch"));
  if ("denied" in branch) return branch.denied;
  const report = await withTenant(session.tenantId, async (client) => ({
    business_name: await fetchTenantName(client, session.tenantId),
    suppliers: (await fetchSupplierLedger(client, null, { branchId: branch.branchId })).map((s) => ({
      id: s.id,
      name: s.name,
      phone: s.phone,
      contact_name: s.contact_name,
      is_linked: s.is_linked,
      purchased_paisa: s.summary.totalPaisa,
      paid_paisa: s.summary.manualPaidPaisa,
      payable_paisa: s.summary.remainingBalancePaisa,
    })),
  }));
  return NextResponse.json(report);
}
