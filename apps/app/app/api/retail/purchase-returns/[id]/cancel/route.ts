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
import { requireAnyPermission } from "@/lib/retail-permissions";
import { cancelPurchaseReturn } from "@/lib/retail-returns-store";
import { MoneyJournalError } from "@/lib/retail-money-movement-store";

// POST /api/retail/purchase-returns/[id]/cancel (228, owner
// Dec 10 full-sweep) — owner/supervisor audit reversal: a draft
// is marked cancelled; a sent return brings stock + supplier
// payable back and reverses its journal. Body may carry
// { reason }. Branch-bound staff only their own branch (store).
const ROLES = ["owner", "supervisor", "cashier", "stock_keeper", "purchaser", "salesman", "accountant", "karigar"] as const;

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
  const permDenied = await requireAnyPermission(session, ["purchase", "stock_view"]);
  if (permDenied) return permDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid purchase return id");
  const body = await readJson(req).catch(() => null);
  const reason =
    typeof body?.reason === "string" && body.reason.trim() !== ""
      ? body.reason.trim()
      : null;
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      cancelPurchaseReturn(client, session, id, { reason }),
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
