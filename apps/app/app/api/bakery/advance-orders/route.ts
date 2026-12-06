import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  error,
  readJson,
  requireBakeryTenant,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
  type SessionClaims,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { parseAdvanceOrderBody } from "@/lib/bakery-advance-orders";
import {
  createAdvanceOrder,
  fetchAdvanceOrders,
} from "@/lib/bakery-advance-store";
import { priceCakeFromMatrix } from "@/lib/bakery-p1-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// Bakery advance / cake orders (150, Phase B/D5) — same gates as
// the karkhana routes: requireBakeryTenant first, then
// bakery_advance_orders. Owner/supervisor/cashier read and write
// (the cashier takes the order and collects the advance at the
// counter); cancel stays owner/supervisor (the cancel route).
const READ_ROLES = ["owner", "supervisor", "cashier"] as const;
const WRITE_ROLES = ["owner", "supervisor", "cashier"] as const;

async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_advance_orders");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "advance_orders");
}

// GET /api/bakery/advance-orders?status=open|partial|delivered|cancelled
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, [...READ_ROLES]);
  if (roleDenied) return roleDenied;
  const status = new URL(req.url).searchParams.get("status") ?? undefined;
  const orders = await withTenant(session.tenantId, (client) =>
    fetchAdvanceOrders(client, status ? { status } : undefined),
  );
  return NextResponse.json({ orders });
}

// POST /api/bakery/advance-orders — create an order:
//   { customerId, deliveryDate, items: [{ productId, qty }],
//     notes?, cakeSize?, cakeFlavour?, messageOnCake?,
//     deliveryMode?: pickup|delivery, deliveryAddress?,
//     customCake?: { productId, sizeId, tierOptionIds?,
//     fillingOptionIds?, decorationOptionIds?, pickupSlotId?,
//     deliveryMode?, deliveryAddress? } }
// Prices are snapshotted from the catalog server-side; a custom
// cake is priced from the cake matrix server-side here (the store
// re-checks the daily limit + slot capacity under the tenant lock
// before writing). The order reserves NO stock (the delivery-day
// FEFO check is the guard).
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, [...WRITE_ROLES]);
  if (roleDenied) return roleDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseAdvanceOrderBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const outcome = await withTenant(session.tenantId, async (client) => {
      // Custom cake: price it from the matrix FIRST, in the same
      // transaction as the create, so the snapshot on the order is
      // exactly the price the customer was quoted. The line unit
      // price is the WHOLE-cake price (breakdown.totalPaisa); the
      // per-kg / per-serving figure is the quote shown beside it.
      if (parsed.customCake) {
        const priced = await priceCakeFromMatrix(client, session.tenantId, {
          sizeId: parsed.customCake.sizeId,
          tierOptionIds: parsed.customCake.tierOptionIds,
          fillingOptionIds: parsed.customCake.fillingOptionIds,
          decorationOptionIds: parsed.customCake.decorationOptionIds,
        });
        if ("error" in priced) return priced;
        parsed.customCake.unitPricePaisa = priced.breakdown.totalPaisa;
        parsed.customCake.cakeConfig = {
          size: {
            id: priced.size.id,
            name: priced.size.name,
            weightKg: priced.size.weightKg,
            servings: priced.size.servings,
          },
          tiers: priced.tiers.map((o) => ({
            id: o.id,
            name: o.name,
            pricePaisa: o.pricePaisa,
            priceMode: o.priceMode,
          })),
          fillings: priced.fillings.map((o) => ({
            id: o.id,
            name: o.name,
            pricePaisa: o.pricePaisa,
            priceMode: o.priceMode,
          })),
          decorations: priced.decorations.map((o) => ({
            id: o.id,
            name: o.name,
            pricePaisa: o.pricePaisa,
            priceMode: o.priceMode,
          })),
          breakdown: priced.breakdown,
        };
      }
      return createAdvanceOrder(client, session, parsed);
    });
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ order: outcome.value }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
