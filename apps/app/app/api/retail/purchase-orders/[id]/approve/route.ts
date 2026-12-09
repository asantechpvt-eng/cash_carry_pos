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
import { requirePermission } from "@/lib/retail-permissions";
import { approvePo } from "@/lib/retail-purchase-orders-store";
import { fetchRetailPhase1Settings } from "@/lib/retail-phase1-settings-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// POST /api/retail/purchase-orders/[id]/approve — draft -> approved
// (or straight to ordered when the tenant switched PO approval
// OFF in Stock Settings). Approving a non-draft is a 400 and
// changes nothing. Behind retail_catalog. FULL ACCESS for now
// (owner decision, Phase 1): module gate via requireRetailModule (roles OFF today = full access).
type Ctx = { params: Promise<{ id: string }> };

export async function POST(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "purchases");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "purchase");
  if (permDenied) return permDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid purchase order id");
  try {
    const outcome = await withTenant(session.tenantId, async (client) => {
      const settings = await fetchRetailPhase1Settings(client);
      return approvePo(client, session, id, settings.retail_po_approval_required);
    });
    if ("error" in outcome) {
      return outcome.missing ? notFound(outcome.error) : badRequest(outcome.error);
    }
    return NextResponse.json({ purchase_order: outcome.po });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
