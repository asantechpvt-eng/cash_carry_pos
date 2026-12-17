import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { fetchRateCompare } from "@/lib/retail-rate-compare";

// GET /api/retail/rate-compare?product_id=<uuid> — one item's
// purchase rates from every supplier it was bought from, cheapest
// first. Costs are owner/supervisor-only (the same gate as the
// Product List Cost column): a cashier never sees purchase rates.
const READ_ROLES = ["owner", "supervisor", "cashier", "stock_keeper", "purchaser"] as const;

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "stock");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...READ_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "purchase");
  if (permDenied) return permDenied;
  const productId = new URL(req.url).searchParams.get("product_id");
  if (!productId || !isUuid(productId)) {
    return badRequest("product_id must be a valid id");
  }
  const result = await withTenant(session.tenantId, (client) =>
    fetchRateCompare(client, productId),
  );
  if (!result) {
    return NextResponse.json({ error: "Product not found" }, { status: 404 });
  }
  return NextResponse.json(result);
}
