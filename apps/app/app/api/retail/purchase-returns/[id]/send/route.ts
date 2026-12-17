import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  error,
  isUuid,
  notFound,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { sendPurchaseReturn } from "@/lib/retail-returns-store";
import { MoneyJournalError } from "@/lib/retail-money-movement-store";

// POST /api/retail/purchase-returns/[id]/send (059, Wave 1 d3) —
// deducts the returned stock and marks the return sent; the total
// claim then stands as the supplier claim. Owner + supervisor only.
// (Phase B/D3) Body may carry { branchId }: for branch-scoped
// tenants, the branch the return is sent from — required when no
// line names a batch and the sender is head-office staff (no
// branch on their user row). The store resolves the branch
// (named batches → their branch, else the requested branch, else
// the sender's branch) and deducts only from that branch's stock.
const ROLES = ["owner", "supervisor", "purchaser", "stock_keeper", "cashier"] as const;

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "purchases");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "purchase");
  if (permDenied) return permDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid purchase return id");
  const body = await readJson(req).catch(() => null);
  const rawBranch = body?.branchId ?? body?.branch_id;
  const branchId =
    typeof rawBranch === "string" && rawBranch.trim() !== ""
      ? rawBranch.trim()
      : null;
  if (branchId && !isUuid(branchId)) return badRequest("branchId must be a valid id");
  let outcome;
  try {
    outcome = await withTenant(session.tenantId, (client) =>
      sendPurchaseReturn(client, session, id, { branchId }),
    );
  } catch (err) {
    if (err instanceof MoneyJournalError) return error(err.status, err.message);
    throw err;
  }
  if ("error" in outcome) {
    return outcome.missing ? notFound(outcome.error) : error(400, outcome.error);
  }
  return NextResponse.json({ purchaseReturn: outcome.purchaseReturn });
}
