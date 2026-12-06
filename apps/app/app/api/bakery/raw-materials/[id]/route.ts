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
import { updateRawMaterial, type RawMaterialPatch } from "@/lib/bakery-store";
import { KARKHANA_READ_ROLES } from "@/lib/bakery-karkhana";
import { pgErrorResponse } from "@/lib/pg-errors";

// PATCH /api/bakery/raw-materials/[id] — edit a raw material from
// the Karkhana page (Karkhana simplify, Nov 2026):
//   { name?, baseUnit?, lowStockAlert? }
// Stock itself never changes here: quantities move only through GRN,
// production or the adjustment ledger (with a reason). The unit can
// only change while stock is 0 (the store enforces it) — stored
// quantities are in base units, so renaming the unit under existing
// stock would mislabel every batch.
async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "raw_materials");
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, [...KARKHANA_READ_ROLES]);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const patch: RawMaterialPatch = {};
  if (body.name !== undefined) {
    if (typeof body.name !== "string" || body.name.trim().length === 0) {
      return badRequest("name must be a non-empty string");
    }
    if (body.name.trim().length > 200) {
      return badRequest("name must be 200 characters or less");
    }
    patch.name = body.name.trim();
  }
  if (body.baseUnit !== undefined || body.base_unit !== undefined) {
    const unit = body.baseUnit ?? body.base_unit;
    if (typeof unit !== "string" || unit.trim().length === 0) {
      return badRequest("baseUnit must be a non-empty string");
    }
    if (unit.trim().length > 30) {
      return badRequest("baseUnit must be 30 characters or less");
    }
    patch.baseUnit = unit.trim();
  }
  if (body.lowStockAlert !== undefined || body.low_stock_alert !== undefined) {
    const v = body.lowStockAlert ?? body.low_stock_alert;
    if (v !== null && (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 100000)) {
      return badRequest("lowStockAlert must be a whole number between 0 and 100000, or null");
    }
    patch.lowStockAlert = v as number | null;
  }
  if (Object.keys(patch).length === 0) {
    return badRequest("Nothing to update — change name, unit or low-stock level");
  }
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      updateRawMaterial(client, session, id, patch),
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ material: outcome.value });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
