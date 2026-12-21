import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { resolveBoundBranch } from "@/lib/retail-report-route";
import { requireRetailModule } from "@/lib/retail-roles";
import { requireAnyPermission } from "@/lib/retail-permissions";
import { fetchCreditCustomers } from "@/lib/retail-credit-store";

// Retail credit ledger API (039, Retail POS C2). Every route is
// behind requireFeature("udhaar"), whose check runs the
// business-type gate FIRST (035): a restaurant tenant gets a 403
// here whatever its tenant_features rows say.
//
// GET /api/retail/credit — every active customer with their credit
// position: outstanding (= SUM of the signed ledger), limit, usage %,
// FIFO aging buckets and last purchase / payment dates.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "udhaar");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "credit");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner", "supervisor", "cashier", "salesman", "accountant"]);
  if (denied) return denied;
  const permDenied = await requireAnyPermission(session, ["customer_receipt", "credit_sale", "report:customer-ledgers"]);
  if (permDenied) return permDenied;

  const branch = await resolveBoundBranch(
    session, new URL(req.url).searchParams.get("branch"),
  );
  if ("denied" in branch) return branch.denied;
  const customers = await withTenant(session.tenantId, (client) =>
    fetchCreditCustomers(client, branch.branchId),
  );
  return NextResponse.json({
    customers,
    branch_filter: branch.branchId ?? "all",
    all_branches: branch.branches,
  });
}
