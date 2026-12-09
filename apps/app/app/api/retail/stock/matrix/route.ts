import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireFeature,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { fetchStockMatrix } from "@/lib/retail-stock-truth-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// GET /api/retail/stock/matrix — stock per product per location in
// one view: Main Store + every active location (Karkhana, branches,
// godowns), with a total per product and the nearest expiry.
// Products with no batches anywhere do not appear — the matrix is
// a stock map, not a catalog. Behind retail_catalog. FULL ACCESS
// for now (owner decision, Phase 1): module gate via requireRetailModule (roles OFF today = full access).
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "stock");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "stock_view");
  if (permDenied) return permDenied;
  try {
    const matrix = await withTenant(session.tenantId, (client) =>
      fetchStockMatrix(client),
    );
    return NextResponse.json(matrix);
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
