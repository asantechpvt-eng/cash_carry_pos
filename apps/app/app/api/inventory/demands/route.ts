import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  forbidden,
  isUuid,
  optString,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import {
  canSeeStockValue,
  DEMAND_MANAGER_ROLES,
  DEMAND_READ_ROLES,
  DEMAND_STATUSES,
  memberDemandView,
  parseDemandLines,
  resolveDemandSection,
  type DemandStatus,
} from "@/lib/section-inventory";
import {
  createDemand,
  ensureDefaultSections,
  fetchDemand,
  fetchSection,
  fetchUserAssignment,
  listDemands,
  resolveBranchId,
} from "@/lib/section-inventory-server";
import { pgErrorResponse } from "@/lib/pg-errors";

const MANAGERS = DEMAND_MANAGER_ROLES;

// GET /api/inventory/demands?status=&sectionId= — the demand book
// (069). Owner/supervisor work it end to end; the PURCHASER (071)
// reads the same book — it is his buying queue — but the decision
// and receive routes carry their own gates, and deciding is never
// his. Section staff read their own demands through
// /api/inventory/my-section instead.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, DEMAND_READ_ROLES);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "desi_section_inventory");
  if (featureDenied) return featureDenied;
  const q = new URL(req.url).searchParams;
  const statusRaw = q.get("status");
  if (statusRaw !== null && !(DEMAND_STATUSES as readonly string[]).includes(statusRaw)) {
    return badRequest(`status must be one of: ${DEMAND_STATUSES.join(", ")}`);
  }
  const sectionId = q.get("sectionId");
  if (sectionId !== null && !isUuid(sectionId)) {
    return badRequest("sectionId is invalid");
  }
  const demands = await withTenant(session.tenantId, (client) =>
    listDemands(client, {
      status: (statusRaw as DemandStatus | null) ?? null,
      sectionId,
    }),
  );
  return NextResponse.json({ demands });
}

// POST /api/inventory/demands — raise a demand. A section user can
// only ever demand for their OWN section (the pure guard in
// lib/section-inventory decides); owner/supervisor may pick any
// section. A section_staff member's section is FORCED to his own
// (076): a payload naming another section is overridden, and the
// response carries sectionForced so the client can say so. Lines
// may name any active ingredient of the tenant — a section asks
// for what it needs; the ingredient's home-section tag drives the
// stock views and reports, not this form.
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "desi_section_inventory");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const lines = parseDemandLines(body.lines);
  if (!lines) {
    return badRequest(
      "lines must be 1–50 items, each with an ingredientId, a quantity above 0 (max 3 decimals) and an urgency of normal, running_low or finished",
    );
  }
  const note = optString(body.note, 500);
  if (note === undefined) return badRequest("note is invalid");
  // Offline queue (migration 086): a demand composed offline is
  // sent with the device-minted clientRef. A replay (response lost
  // mid-drain) answers duplicate with the original demand instead
  // of raising the demand twice.
  const clientRefRaw = body.clientRef;
  const clientRef =
    clientRefRaw === undefined || clientRefRaw === null
      ? null
      : typeof clientRefRaw === "string" && isUuid(clientRefRaw)
        ? clientRefRaw
        : undefined;
  if (clientRef === undefined) return badRequest("clientRef is invalid");
  const requestedSectionId =
    body.sectionId === undefined || body.sectionId === null
      ? null
      : isUuid(body.sectionId)
        ? body.sectionId
        : undefined;
  if (requestedSectionId === undefined) return badRequest("sectionId is invalid");

  const role = await sessionRole(session);
  const isManager = role !== null && (MANAGERS as readonly string[]).includes(role);

  try {
    const result = await withTenant(session.tenantId, async (client) => {
      await ensureDefaultSections(client, session.tenantId);
      const assignment = await fetchUserAssignment(client, session.userId);
      const resolved = resolveDemandSection({
        role,
        isManager,
        userSectionId: assignment.section_id,
        requestedSectionId,
      });
      const sectionId = resolved.sectionId;
      if (!sectionId) return { denied: true as const, refusal: resolved.refusal };
      const section = await fetchSection(client, sectionId);
      if (!section || !section.is_active) return { badSection: true as const };
      // Every line must name a real, active ingredient of this tenant.
      const ids = lines.map((l) => l.ingredient_id);
      const found = await client.query<{ id: string }>(
        "SELECT id FROM ingredients WHERE is_active = true AND id = ANY($1::uuid[])",
        [ids],
      );
      if (found.rowCount !== new Set(ids).size) {
        return { badIngredient: true as const };
      }
      const branchId = await resolveBranchId(client, assignment.branch_id);
      if (!branchId) return { noBranch: true as const };
      // Offline replay (migration 086): this exact demand was
      // already raised by this device-op — answer duplicate with
      // the original demand. The lookup runs in the same
      // transaction as the insert below, and drains are sequential
      // per device, so the check-then-insert cannot race in
      // practice.
      if (clientRef) {
        const prior = await client.query<{ id: string }>(
          `SELECT id FROM stock_demands
            WHERE tenant_id = $1 AND client_ref = $2 AND requested_by = $3
            LIMIT 1`,
          [session.tenantId, clientRef, session.userId],
        );
        if (prior.rowCount !== null && prior.rowCount > 0) {
          const existing = await fetchDemand(client, String(prior.rows[0].id));
          if (existing) {
            return { demand: existing, sectionForced: resolved.forced, duplicate: true as const };
          }
        }
      }
      const demand = await createDemand(client, session, {
        sectionId,
        branchId,
        lines,
        note: note ?? null,
        clientRef,
      });
      return { demand, sectionForced: resolved.forced };
    });
    if ("denied" in result) {
      // The refusal text must tell the TRUE story (audit fix,
      // Oct 2026): a section-assigned user who named another
      // section used to be told he had no section at all.
      return forbidden(
        result.refusal === "not_your_section"
          ? "That is not your section — you can only raise demands for the section you are assigned to"
          : result.refusal === "no_section"
            ? "You are not assigned to a section — ask the owner to assign you one in Staff"
            : "Pick a section for this demand",
      );
    }
    if ("badSection" in result) return badRequest("That section is not active");
    if ("badIngredient" in result) {
      return badRequest("One of the items is not an active ingredient");
    }
    if ("noBranch" in result) return badRequest("This restaurant has no active branch");
    // The created demand rides back in full for the stock-value
    // roles (owner decision, Oct 22, 2026 — canSeeStockValue); a
    // section member who raised it gets the same demand with the
    // line costs stripped server-side: quantities are his world,
    // money is not.
    return NextResponse.json(
      {
        demand: canSeeStockValue(role)
          ? result.demand
          : memberDemandView(result.demand),
        sectionForced: result.sectionForced,
        ...("duplicate" in result && result.duplicate ? { duplicate: true } : {}),
      },
      { status: "duplicate" in result && result.duplicate ? 200 : 201 },
    );
  } catch (err) {
    const pg = pgErrorResponse(err);
    if (pg) return pg;
    throw err;
  }
}
