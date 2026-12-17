import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  error,
  isUuid,
  notFound,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requireAnyPermission } from "@/lib/retail-permissions";
import { fetchReportScopeMeta } from "@/lib/retail-counter-session";
import {
  cancelPurchaseReturn,
  fetchReturnDetail,
} from "@/lib/retail-returns-store";
import { MoneyJournalError } from "@/lib/retail-money-movement-store";
import { isBranchScopedBusinessType } from "@/lib/branch-stock";

// GET /api/retail/purchase-returns/[id] — one RTV with its lines
// (059, Wave 1 d3). Owner + supervisor only.
// (Phase B/D3) A branch-bound reader sees only returns derived to
// their branch (fetchReturnDetail.branch_id); anything else —
// another branch, or a mixed / unattributed return — is a 404.
// Only the owner sees all.
const ROLES = ["owner", "supervisor", "cashier", "stock_keeper", "purchaser", "salesman", "accountant", "karigar"] as const;

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "purchases");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requireAnyPermission(session, ["purchase", "stock_view"]);
  if (permDenied) return permDenied;
  const denied = await requireRole(session, [...ROLES]);
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid purchase return id");
  const purchaseReturn = await withTenant(session.tenantId, (client) => fetchReturnDetail(client, id));
  if (!purchaseReturn) return notFound("Purchase return not found");
  const meta = await withTenant(session.tenantId, (client) =>
    fetchReportScopeMeta(client, session.tenantId, session.userId),
  );
  const actorRole = await sessionRole(session);
  if (
    actorRole !== "owner" &&
    isBranchScopedBusinessType(meta.businessType) &&
    meta.userBranchId !== null &&
    (purchaseReturn.branch_id as string | null) !== meta.userBranchId
  ) {
    return notFound("Purchase return not found");
  }
  return NextResponse.json({ purchaseReturn });
}

// DELETE /api/retail/purchase-returns/[id] (228) — same audit
// reversal as POST .../cancel: draft marked cancelled, sent
// brings stock + payable back. Owner + supervisor only.
export async function DELETE(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "purchases");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requireAnyPermission(session, ["purchase", "stock_view"]);
  if (permDenied) return permDenied;
  const denied = await requireRole(session, [...ROLES]);
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid purchase return id");
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      cancelPurchaseReturn(client, session, id, {}),
    );
    if ("error" in outcome) {
      return outcome.missing ? notFound(outcome.error) : error(400, outcome.error);
    }
    return NextResponse.json({ purchaseReturn: outcome.purchaseReturn });
  } catch (err) {
    if (err instanceof MoneyJournalError) return error(err.status, err.message);
    throw err;
  }
}
