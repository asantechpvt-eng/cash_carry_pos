import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  notFound,
  requireFeature,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requireAnyPermission } from "@/lib/retail-permissions";
import {
  fetchSupplierDetail,
} from "@/lib/retail-supplier-ledger-store";
import {
  ageSupplierPayable,
  summarizeSupplierLedger,
} from "@/lib/retail-ledgers";
import { pgErrorResponse } from "@/lib/pg-errors";
import { resolveBoundBranch } from "@/lib/retail-report-route";

// GET /api/retail/ledgers/suppliers/[supplierId]/ageing — one supplier's
// payable aged by period: payments pay off the OLDEST debt first
// (FIFO), so a payment made today never hides a 90-day-old bill.
// The buckets always sum to exactly the ledger's all-time
// remaining balance — a bucket total that disagreed with the
// ledger would be a lie about what is owed. Behind
// retail_catalog. FULL ACCESS for now (owner decision, Phase 1):
// module gate via requireRetailModule (roles OFF today = full access).
type Ctx = { params: Promise<{ supplierId: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "ledgers");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requireAnyPermission(session, ["supplier_payment", "purchase", "reports_view"]);
  if (permDenied) return permDenied;
  const { supplierId } = await params;
  if (!isUuid(supplierId)) return badRequest("Invalid supplier id");
  // (Mix4 B) Branch scope like the supplier ledger itself:
  // ageing was consolidated for everyone, so a branch counter
  // saw every branch's payable age.
  const branch = await resolveBoundBranch(
    session, new URL(req.url).searchParams.get("branch"),
  );
  if ("denied" in branch) return branch.denied;
  try {
    const data = await withTenant(session.tenantId, async (client) => {
      const detail = await fetchSupplierDetail(client, supplierId, null, { branchId: branch.branchId });
      if (!detail) return null;
      // Detail entries carry the SIGNED amount (purchases positive,
      // payments/returns negative, openings/adjustments signed).
      // ageSupplierPayable takes the activity shape
      // summarizeSupplierLedger expects: positive magnitude for
      // purchase/payment/return, signed for opening/adjustment.
      const activity = detail.entries.map((e) => ({
        kind: e.kind,
        amount_paisa:
          e.kind === "purchase" || e.kind === "payment" || e.kind === "return"
            ? Math.abs(e.amount_paisa)
            : e.amount_paisa,
        created_at: e.created_at,
      }));
      const aged = ageSupplierPayable(activity);
      const ledger = summarizeSupplierLedger(activity, null);
      return {
        supplier: {
          id: detail.id,
          name: detail.name,
          phone: detail.phone,
        },
        buckets: aged.buckets,
        total_paisa: aged.totalPaisa,
        remaining_balance_paisa: ledger.remainingBalancePaisa,
        // The tie, in the response itself: buckets == ledger.
        buckets_tie_to_ledger: aged.totalPaisa === ledger.remainingBalancePaisa,
      };
    });
    if (!data) return notFound("Supplier not found");
    return NextResponse.json(data);
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
