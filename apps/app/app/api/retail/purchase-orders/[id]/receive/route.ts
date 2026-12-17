import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  notFound,
  readJson,
  requireFeature,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { PoReceiveError, receivePo } from "@/lib/retail-purchase-orders-store";
import { pgErrorResponse } from "@/lib/pg-errors";
import { MoneyJournalError } from "@/lib/retail-money-movement-store";

// POST /api/retail/purchase-orders/[id]/receive — receive (part of)
// an ordered PO:
//   { lines: [{ lineId, qtyReceived }], locationId? }
// In ONE transaction (withTenant): every line is checked against
// what is still outstanding, a GRN is raised for the received
// quantities and received through the existing GRN machinery (the
// ONLY stock path), the GRN is linked to the PO, qty_received
// advances, and the PO flips to partly received / received. Any
// failure rolls the whole receive back — stock and PO can never
// disagree. (157) locationId is REQUIRED for bakery /
// department_store tenants (the GRN receive enforces it); retail
// ignores it. Behind retail_catalog. FULL ACCESS for now (owner
// decision, Phase 1): module gate via requireRetailModule (roles OFF today = full access).
type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "purchases");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "purchase");
  if (permDenied) return permDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid purchase order id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!Array.isArray(body.lines) || body.lines.length === 0) {
    return badRequest("Choose what arrived before receiving");
  }
  const lines: { lineId: string; qtyReceived: number }[] = [];
  for (const raw of body.lines as unknown[]) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return badRequest("Each received line needs a line id and a quantity");
    }
    const r = raw as Record<string, unknown>;
    const lineId = r.lineId ?? r.line_id;
    if (typeof lineId !== "string" || !isUuid(lineId)) {
      return badRequest("Each received line needs a valid line id");
    }
    const qtyReceived = Number(r.qtyReceived ?? r.qty_received ?? r.qty);
    if (!Number.isFinite(qtyReceived) || qtyReceived <= 0) {
      return badRequest("Each received line needs a quantity greater than 0");
    }
    lines.push({ lineId, qtyReceived });
  }
  const rawLocation = body.locationId ?? body.location_id;
  const locationId =
    typeof rawLocation === "string" && rawLocation.trim() !== ""
      ? rawLocation.trim()
      : null;
  if (locationId && !isUuid(locationId)) {
    return badRequest("locationId must be a valid id");
  }
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      receivePo(client, session, id, { lines, locationId }),
    );
    if ("error" in outcome) {
      return outcome.missing ? notFound(outcome.error) : badRequest(outcome.error);
    }
    return NextResponse.json({
      purchase_order: outcome.po,
      grn_no: outcome.grnNo,
    });
  } catch (err) {
    if (err instanceof PoReceiveError) return badRequest(err.message);
    if (err instanceof MoneyJournalError) return badRequest(err.message);
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
