import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireBakeryTenant,
  requireFeature,
  requireSession,
  unauthorized,
  type SessionClaims,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { fetchDeliverySheet, fetchP1Settings } from "@/lib/bakery-p1-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// GET /api/bakery/deliveries?date=YYYY-MM-DD — the delivery sheet:
// delivery-mode advance orders due today or earlier that still
// need a rider, are out, or were delivered today. Missing delivery
// rows are created lazily here (cash to collect = balance due).
// When delivery is switched off in settings the sheet is empty,
// with deliveryEnabled false so the page can say so plainly.
async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_advance_orders");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "advance_orders");
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const params = new URL(req.url).searchParams;
  const raw = params.get("date");
  const date =
    raw !== null && DATE_RE.test(raw)
      ? raw
      : new Date().toISOString().slice(0, 10);
  try {
    const data = await withTenant(session.tenantId, async (client) => {
      const settings = await fetchP1Settings(client, session.tenantId);
      const deliveries = settings.bakery_delivery_enabled
        ? await fetchDeliverySheet(client, session.tenantId, { date })
        : [];
      return {
        date,
        deliveryEnabled: settings.bakery_delivery_enabled,
        deliveries,
      };
    });
    return NextResponse.json(data);
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
