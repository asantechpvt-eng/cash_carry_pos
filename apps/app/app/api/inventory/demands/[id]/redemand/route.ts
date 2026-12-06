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
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import {
  canRedemandDemand,
  canSeeStockValue,
  memberDemandView,
} from "@/lib/section-inventory";
import {
  fetchDemand,
  fetchUserAssignment,
  redemandDemand,
} from "@/lib/section-inventory-server";
import { pgErrorResponse } from "@/lib/pg-errors";

// POST /api/inventory/demands/[id]/redemand — one tap on a partly
// received demand (081, gap G11): raise a fresh demand for exactly
// the quantities that never arrived. The new demand inherits the
// original's section and branch and points back at it
// (source_demand_id); the original is never modified. Who may tap
// is the pure rule (canRedemandDemand): managers and the
// purchaser for any section, a section member for their own
// section's demand only. The caller becomes the new demand's
// requester — so the own-demand rule bars them from deciding or
// receiving it, exactly like a demand they typed themselves.
// An optional { note } is appended to the demand's own note,
// which already names the original demand and its date.
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "desi_section_inventory");
  if (featureDenied) return featureDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Demand id is invalid");
  const rawBody = await readJson(req);
  const body =
    rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
      ? (rawBody as Record<string, unknown>)
      : {};
  const extraNote = optString(body.note, 300);
  if (extraNote === undefined) return badRequest("note is invalid");

  const role = await sessionRole(session);
  try {
    const result = await withTenant(session.tenantId, async (client) => {
      const original = await fetchDemand(client, id);
      if (!original) return { missing: true as const };
      const assignment = await fetchUserAssignment(client, session.userId);
      const allowed = canRedemandDemand({
        role,
        userSectionId: assignment.section_id,
        demandSectionId: original.section_id,
      });
      if (!allowed) return { denied: true as const };
      return redemandDemand(client, session, id, extraNote ?? null);
    });
    if ("missing" in result) return notFound("Demand not found");
    if ("denied" in result) {
      return forbidden(
        "You cannot re-demand this shortfall — it belongs to another section, or your role does not raise demands",
      );
    }
    if (!result.ok) {
      switch (result.error) {
        case "not_found":
          return notFound("Demand not found");
        case "not_received":
          return error(
            409,
            "Only a received demand can have a shortfall — this one has not been received yet",
          );
        case "no_shortfall":
          return badRequest(
            "Everything on this demand arrived — there is no shortfall to re-demand",
          );
        case "already_redemanded":
          return error(
            409,
            "This shortfall was already re-demanded — look for the newer demand from this section",
          );
      }
    }
    // Same money rule as the demand-create response: the new
    // demand rides back in full for the stock-value roles, with
    // line costs stripped server-side for everyone else.
    return NextResponse.json(
      {
        demand: canSeeStockValue(role)
          ? result.demand
          : memberDemandView(result.demand),
      },
      { status: 201 },
    );
  } catch (err) {
    const pg = pgErrorResponse(err);
    if (pg) return pg;
    throw err;
  }
}
