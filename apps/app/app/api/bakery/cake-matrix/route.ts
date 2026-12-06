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
import { fetchCakeMatrix, fetchP1Settings } from "@/lib/bakery-p1-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// GET /api/bakery/cake-matrix — sizes + options + slots, plus the
// tenant's cake settings (pricing basis, daily limit). Gated on
// requireBakeryTenant first, then bakery_advance_orders (custom
// cakes are advance orders). Full access for now (owner decision
// Nov 10 2026) — module gate via requireRetailModule (roles OFF today = full access); roles come later, separately.
async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_advance_orders");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "advance_orders");
}

export async function GET(_req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  try {
    const data = await withTenant(session.tenantId, async (client) => {
      const matrix = await fetchCakeMatrix(client);
      const settings = await fetchP1Settings(client, session.tenantId);
      return {
        ...matrix,
        cakeMatrixEnabled: settings.bakery_cake_matrix_enabled,
        pricingBasis: settings.bakery_cake_pricing_basis,
        dailyCakeLimit: settings.bakery_daily_cake_limit,
      };
    });
    return NextResponse.json(data);
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
