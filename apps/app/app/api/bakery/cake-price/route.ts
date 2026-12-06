import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  error,
  readJson,
  requireBakeryTenant,
  requireFeature,
  requireSession,
  unauthorized,
  type SessionClaims,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import {
  dailyCakeLimitRefusal,
  isDailyCakeLimitReached,
  parseCakeConfig,
  pickupSlotFullRefusal,
} from "@/lib/bakery-cake-matrix";
import {
  countCustomCakesOn,
  countSlotBookingsOn,
  fetchP1Settings,
  priceCakeFromMatrix,
} from "@/lib/bakery-p1-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// POST /api/bakery/cake-price — price one custom cake from the
// matrix, server-side: { sizeId, tierOptionIds?, fillingOptionIds?,
// decorationOptionIds?, deliveryDate?, pickupSlotId? }.
// The response carries the price breakdown AND the day/slot
// availability, so the order screen can show the price and refuse
// a full day or a full slot before the order is even started.
// No price is ever accepted from the client.
async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_advance_orders");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "advance_orders");
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseCakeConfig(body);
  if ("error" in parsed) return badRequest(parsed.error);
  const deliveryDate =
    typeof body.deliveryDate === "string" && DATE_RE.test(body.deliveryDate)
      ? body.deliveryDate
      : null;
  const pickupSlotId =
    typeof body.pickupSlotId === "string" ? body.pickupSlotId : null;
  try {
    const data = await withTenant(
      session.tenantId,
      async (
        client,
      ): Promise<{ error: string; status: number } | Record<string, unknown>> => {
      const settings = await fetchP1Settings(client, session.tenantId);
      if (!settings.bakery_cake_matrix_enabled) {
        return {
          error:
            "Custom cakes are switched off in Bakery Settings — switch the cake matrix on first",
          status: 400,
        };
      }
      const priced = await priceCakeFromMatrix(
        client,
        session.tenantId,
        parsed.config,
      );
      if ("error" in priced) return priced;
      const out: Record<string, unknown> = {
        breakdown: priced.breakdown,
        size: priced.size,
        tiers: priced.tiers,
        fillings: priced.fillings,
        decorations: priced.decorations,
        pricingBasis: settings.bakery_cake_pricing_basis,
        dailyCakeLimit: settings.bakery_daily_cake_limit,
      };
      if (deliveryDate) {
        const booked = await countCustomCakesOn(client, deliveryDate);
        out.deliveryDate = deliveryDate;
        out.customCakesBooked = booked;
        out.dailyLimitReached = isDailyCakeLimitReached(
          booked,
          settings.bakery_daily_cake_limit,
        );
        if (out.dailyLimitReached === true) {
          return {
            error: dailyCakeLimitRefusal(
              deliveryDate,
              settings.bakery_daily_cake_limit,
            ),
            status: 409,
          };
        }
      }
      if (deliveryDate && pickupSlotId) {
        const slotRes = await client.query(
          "SELECT id, label, max_orders, is_active FROM bakery_pickup_slots WHERE id = $1",
          [pickupSlotId],
        );
        if (slotRes.rowCount === 0 || slotRes.rows[0].is_active !== true) {
          return {
            error: "The picked pickup slot is no longer available — pick another slot",
            status: 400,
          };
        }
        const slotBooked = await countSlotBookingsOn(
          client,
          pickupSlotId,
          deliveryDate,
        );
        const maxOrders = Number(slotRes.rows[0].max_orders);
        out.pickupSlot = {
          id: pickupSlotId,
          label: slotRes.rows[0].label as string,
          booked: slotBooked,
          maxOrders,
          full: slotBooked >= maxOrders,
        };
        if (slotBooked >= maxOrders) {
          return {
            error: pickupSlotFullRefusal(
              slotRes.rows[0].label as string,
              deliveryDate,
            ),
            status: 409,
          };
        }
      }
      return out;
    });
    if ("error" in data)
      return error(data.status as number, data.error as string);
    return NextResponse.json(data);
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
