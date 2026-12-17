import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  notFound,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { fetchReportScopeMeta } from "@/lib/retail-counter-session";
import {
  fetchTransferDetail,
  transferTouchesBranch,
} from "@/lib/retail-transfer-store";
import { isBranchScopedBusinessType } from "@/lib/branch-stock";

// GET /api/retail/transfers/[id] — one transfer with its items and,
// once dispatched, the batch allocations recorded at dispatch.
// (Phase B/D3) A branch-bound reader sees only transfers touching
// their branch — anything else is a 404, so the transfer's
// existence does not leak across branches. Only the owner sees all.
const READ_ROLES = ["owner", "supervisor", "cashier", "salesman", "stock_keeper", "accountant", "purchaser", "karigar"] as const;

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "transfers");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...READ_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "stock_view");
  if (permDenied) return permDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid transfer id");
  const transfer = await withTenant(session.tenantId, (client) =>
    fetchTransferDetail(client, id),
  );
  if (!transfer) return notFound("Transfer not found");
  const meta = await withTenant(session.tenantId, (client) =>
    fetchReportScopeMeta(client, session.tenantId, session.userId),
  );
  const actorRole = await sessionRole(session);
  if (
    actorRole !== "owner" &&
    isBranchScopedBusinessType(meta.businessType) &&
    meta.userBranchId !== null
  ) {
    const touches = await withTenant(session.tenantId, (client) =>
      transferTouchesBranch(
        client,
        session.tenantId,
        id,
        meta.userBranchId as string,
      ),
    );
    if (!touches) return notFound("Transfer not found");
  }
  return NextResponse.json({ transfer });
}
