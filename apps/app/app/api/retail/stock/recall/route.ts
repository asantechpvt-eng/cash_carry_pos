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
import { fetchLotRecall } from "@/lib/retail-stock-truth-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// GET /api/retail/stock/recall?batch_id=<uuid> — lot recall: one
// batch and every sale / usage of it (sales, karkhana use,
// transfers out, purchase returns, adjustments), with the total
// used. A voided sale's stock came back, so its quantity is listed
// but NOT counted in the total. Behind retail_catalog. FULL ACCESS
// for now (owner decision, Phase 1): module gate via requireRetailModule (roles OFF today = full access).
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "stock");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "stock_view");
  if (permDenied) return permDenied;
  const url = new URL(req.url);
  const batchId = url.searchParams.get("batch_id");
  if (!batchId || !isUuid(batchId)) {
    return badRequest("batch_id is required");
  }
  try {
    const recall = await withTenant(session.tenantId, (client) =>
      fetchLotRecall(client, batchId),
    );
    if (!recall.batch) return notFound("Batch not found");
    return NextResponse.json(recall);
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
