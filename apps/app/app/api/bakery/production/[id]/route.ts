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
import { parseProductionPatchBody } from "@/lib/bakery-production";
import { fetchProductionOrder, updateProductionOrder } from "@/lib/bakery-store";
import { pgErrorResponse } from "@/lib/pg-errors";
import { requireRetailModule } from "@/lib/retail-roles";

// Bakery production order detail (149, Phase B/D4) — same gates as
// the list route. The detail carries the snapshot lines (what the
// order must consume, whatever the recipe says now) and the
// consumption rows (what completion actually consumed).
const READ_ROLES = ["owner", "supervisor", "karigar"] as const;
const WRITE_ROLES = ["owner", "supervisor", "karigar"] as const;

async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "production");
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, [...READ_ROLES]);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  const order = await withTenant(session.tenantId, (client) =>
    fetchProductionOrder(client, id),
  );
  if (!order) return error(404, "Production order not found");
  return NextResponse.json({ order });
}

// PATCH /api/bakery/production/[id] — edit a draft/in-progress
// order from the Karkhana page (Karkhana simplify, Nov 2026):
//   { plannedQty?, recipeId?, producedBy? }
// Quantity and karigar change on draft and in-progress orders; the
// recipe changes on draft orders only; completed/cancelled orders
// never change (the store enforces all of it).
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, [...WRITE_ROLES]);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseProductionPatchBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      updateProductionOrder(client, session, id, parsed.patch),
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ order: outcome.value });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
