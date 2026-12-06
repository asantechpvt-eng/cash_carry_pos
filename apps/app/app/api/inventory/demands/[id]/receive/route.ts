import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  error,
  forbidden,
  isUuid,
  notFound,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { DEMAND_RECEIVE_ROLES, parseReceiveQty } from "@/lib/section-inventory";
import { receiveDemand } from "@/lib/section-inventory-server";

// POST /api/inventory/demands/[id]/receive — receive an APPROVED
// demand (069). Owner/supervisor, and the PURCHASER (071): bringing
// the goods in is his job. The own-demand guard still applies to
// everyone — nobody receives a demand they raised themselves.
// Body: { lines: [{ lineId, qtyReceived,
// unitCostPaisa? | costRateMilliPaisa? }] } — lines not mentioned
// are received in full at the ingredient's stored cost. Every
// positive line writes ONE purchase movement through the existing
// path (recordManualMovement) into the demand's branch, then the
// demand closes as received. costRateMilliPaisa (Train 39) is the
// exact-precision alternative to unitCostPaisa — a cost typed as
// Rs 495/kg is 49.5 paisa/g, which no integer paisa can hold; the
// two fields are alternatives, never both on one line, and the
// original unitCostPaisa shape keeps working unchanged.
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, DEMAND_RECEIVE_ROLES);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "desi_section_inventory");
  if (featureDenied) return featureDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Demand id is invalid");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const received = new Map<
    string,
    { qty: number; unitCostPaisa: number | null; costRateMilliPaisa?: number | null }
  >();
  if (body.lines !== undefined) {
    if (!Array.isArray(body.lines) || body.lines.length > 50) {
      return badRequest("lines must be an array of at most 50 items");
    }
    for (const raw of body.lines) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        return badRequest("Each receive line must be an object");
      }
      const r = raw as Record<string, unknown>;
      if (!isUuid(r.lineId)) return badRequest("lineId is invalid");
      const qty = parseReceiveQty(r.qtyReceived);
      if (qty === null) {
        return badRequest("qtyReceived must be a quantity of 0 or more (max 3 decimals)");
      }
      let unitCostPaisa: number | null = null;
      if (r.unitCostPaisa !== undefined && r.unitCostPaisa !== null) {
        if (
          typeof r.unitCostPaisa !== "number" ||
          !Number.isInteger(r.unitCostPaisa) ||
          r.unitCostPaisa < 0
        ) {
          return badRequest("unitCostPaisa must be a non-negative integer (paisa)");
        }
        unitCostPaisa = r.unitCostPaisa;
      }
      let costRateMilliPaisa: number | null = null;
      if (r.costRateMilliPaisa !== undefined && r.costRateMilliPaisa !== null) {
        if (
          typeof r.costRateMilliPaisa !== "number" ||
          !Number.isInteger(r.costRateMilliPaisa) ||
          r.costRateMilliPaisa < 0
        ) {
          return badRequest("costRateMilliPaisa must be a non-negative integer (milli-paisa)");
        }
        if (unitCostPaisa !== null) {
          return badRequest("Send either unitCostPaisa or costRateMilliPaisa for a line, not both");
        }
        costRateMilliPaisa = r.costRateMilliPaisa;
      }
      received.set(r.lineId, { qty, unitCostPaisa, costRateMilliPaisa });
    }
  }
  const result = await withTenant(session.tenantId, (client) =>
    receiveDemand(client, session, id, received),
  );
  if (!result.ok) {
    switch (result.error) {
      case "not_found":
        return notFound("Demand not found");
      case "own_demand":
        return forbidden("You cannot receive your own demand");
      case "unknown_line":
        return badRequest("One of the lines does not belong to this demand");
      default:
        return error(409, "This demand is not approved and waiting to be received");
    }
  }
  return NextResponse.json({
    demand: result.demand,
    movements: result.movements,
    total_value_paisa: result.totalValuePaisa,
  });
}
