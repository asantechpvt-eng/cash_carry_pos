import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  error,
  forbidden,
  isUuid,
  notFound,
  optString,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import {
  DEMAND_ADJUST_ROLES,
  DEMAND_DECIDE_ROLES,
  parseAdjustmentLines,
} from "@/lib/section-inventory";
import {
  adjustAndApproveDemand,
  decideDemand,
} from "@/lib/section-inventory-server";

// POST /api/inventory/demands/[id]/decision — decide a PENDING
// demand (069; Adjust & Approve added 078):
//   { action: "approve" }                       — plain approval;
//   { action: "reject", reason }                — reason required;
//   { action: "adjust", lines, note? }          — owner/accountant
//     only (DEMAND_ADJUST_ROLES): `lines` are the KEPT lines with
//     their final quantities (base units); a line left out is
//     removed. Approving with no change lands as a plain approval
//     with no adjustment record.
// Approve/reject gate on DEMAND_DECIDE_ROLES (owner + supervisor +
// accountant — the purchaser never decides, 071); adjust
// additionally gates on DEMAND_ADJUST_ROLES, so a supervisor's
// adjust payload is refused 403. Nobody decides their OWN demand,
// any action (enforced in the server lib).
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, DEMAND_DECIDE_ROLES);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "desi_section_inventory");
  if (featureDenied) return featureDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Demand id is invalid");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (
    body.action !== "approve" &&
    body.action !== "reject" &&
    body.action !== "adjust"
  ) {
    return badRequest("action must be approve, reject or adjust");
  }

  if (body.action === "adjust") {
    const adjustDenied = await requireRole(session, DEMAND_ADJUST_ROLES);
    if (adjustDenied) return adjustDenied;
    const lines = parseAdjustmentLines(body.lines);
    if (!lines) {
      return badRequest(
        "lines must list the kept items, each with a quantity above zero",
      );
    }
    const note = optString(body.note, 500);
    if (note === undefined) return badRequest("note is invalid");
    const result = await withTenant(session.tenantId, (client) =>
      adjustAndApproveDemand(client, session, id, lines, note ?? null),
    );
    if (!result.ok) {
      switch (result.error) {
        case "not_found":
          return notFound("Demand not found");
        case "own_demand":
          return forbidden("You cannot decide your own demand");
        case "unknown_line":
          return badRequest("One of the items is not part of this demand");
        case "all_lines_removed":
          return badRequest(
            "Every item was removed — reject the demand with a reason instead",
          );
        default:
          return error(
            409,
            "Only a pending demand can be adjusted — this one has already been decided",
          );
      }
    }
    return NextResponse.json({ demand: result.demand });
  }

  const reason = optString(body.reason, 500);
  if (reason === undefined) return badRequest("reason is invalid");
  const result = await withTenant(session.tenantId, (client) =>
    decideDemand(client, session, id, body.action as "approve" | "reject", reason ?? null),
  );
  if (!result.ok) {
    switch (result.error) {
      case "not_found":
        return notFound("Demand not found");
      case "own_demand":
        return forbidden("You cannot decide your own demand");
      case "reason_required":
        return badRequest("A reason is required to reject a demand");
      default:
        return error(409, "This demand is no longer pending");
    }
  }
  return NextResponse.json({ demand: result.demand });
}
