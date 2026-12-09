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
import { getPo } from "@/lib/retail-purchase-orders-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// GET /api/retail/purchase-orders/[id] — one order with its lines
// and the GRNs raised by receiving it. Behind retail_catalog.
// FULL ACCESS for now (owner decision, Phase 1): module gate via requireRetailModule (roles OFF today = full access).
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
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid purchase order id");
  try {
    const po = await withTenant(session.tenantId, (client) => getPo(client, id));
    if (!po) return notFound("Purchase order not found");
    return NextResponse.json({ purchase_order: po });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
