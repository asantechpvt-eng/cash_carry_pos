import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { fetchDeliveryBoard } from "@/lib/delivery-board";

// GET /api/delivery/board?branchId= — the Delivery Board's data: the
// current trading day's delivery orders (map pins from the stored
// storefront coordinates + the full list, including till orders that
// carry no pin) and the tenant's branches for the filter / map centre.
// Back-office view: owner / supervisor / cashier, behind the same
// `rider` feature switch as the rest of the delivery surface.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const roleDenied = await requireRole(session, ["owner", "supervisor", "cashier"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "rider");
  if (featureDenied) return featureDenied;
  const branchId = new URL(req.url).searchParams.get("branchId");
  if (branchId !== null && !isUuid(branchId)) {
    return badRequest("branchId is invalid");
  }
  const data = await withTenant(session.tenantId, (client) =>
    fetchDeliveryBoard(client, branchId),
  );
  return NextResponse.json(data);
}
