import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest, isUuid, requireSession, unauthorized, requireRestaurantTenant } from "@/lib/api";
import { fetchBoardOrders } from "@/lib/orders-board";

// GET /api/orders/board?branchId=&tradingDay=
// The Live Orders board: today's orders (the current Karachi calendar day) with
// their kitchen state — not sent / in kitchen / ready — plus whether
// the kitchen has ACKNOWLEDGED them (Guarantee #7 made visible).
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const q = new URL(req.url).searchParams;
  const branchId = q.get("branchId");
  const tradingDay = q.get("tradingDay");
  if (branchId !== null && !isUuid(branchId)) return badRequest("branchId is invalid");
  if (tradingDay !== null && !/^\d{4}-\d{2}-\d{2}$/.test(tradingDay)) {
    return badRequest("tradingDay must be YYYY-MM-DD");
  }
  const orders = await withTenant(session.tenantId, (client) =>
    fetchBoardOrders(client, branchId, tradingDay),
  );
  return NextResponse.json({ orders });
}
