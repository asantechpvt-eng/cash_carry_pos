import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  forbidden,
  isUuid,
  readJson,
  requireFeature,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import {
  DEMAND_MANAGER_ROLES,
  demandSectionFor,
  parseDemandLines,
  parseDemandTemplateName,
} from "@/lib/section-inventory";
import {
  createDemandTemplate,
  ensureDefaultSections,
  fetchSection,
  fetchUserAssignment,
  listDemandTemplates,
} from "@/lib/section-inventory-server";
import { pgErrorResponse } from "@/lib/pg-errors";

// Demand templates (081, gap G11) — a section's standing order,
// saved once and re-applied from the New Demand form. Scoping
// mirrors the demand book's own rule: managers (owner/supervisor)
// see and save templates for any section; a section member sees
// and saves ONLY their own section's templates (read from their
// user row, never from a parameter). A template is quantities +
// urgencies only — no cost field exists on its lines, so nothing
// here can leak money to any role. Applying a template writes no
// demand by itself: it prefills the form, and the demand is then
// created through POST /api/inventory/demands as always.

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "desi_section_inventory");
  if (featureDenied) return featureDenied;
  const sectionId = new URL(req.url).searchParams.get("sectionId");
  if (sectionId !== null && !isUuid(sectionId)) {
    return badRequest("sectionId is invalid");
  }
  const role = await sessionRole(session);
  const isManager =
    role !== null &&
    (DEMAND_MANAGER_ROLES as readonly string[]).includes(role);
  const templates = await withTenant(session.tenantId, async (client) => {
    await ensureDefaultSections(client, session.tenantId);
    if (isManager) {
      return listDemandTemplates(client, { sectionId });
    }
    const assignment = await fetchUserAssignment(client, session.userId);
    if (!assignment.section_id) return [];
    // A member naming another section in the query gets their own
    // section's templates — the parameter never widens their world.
    return listDemandTemplates(client, { sectionId: assignment.section_id });
  });
  return NextResponse.json({ templates });
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "desi_section_inventory");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const name = parseDemandTemplateName(body.name);
  if (!name) {
    return badRequest("Give the template a name (1–80 characters)");
  }
  const lines = parseDemandLines(body.lines);
  if (!lines) {
    return badRequest(
      "lines must be 1–50 items, each with an ingredientId, a quantity above 0 (max 3 decimals) and an urgency of normal, running_low or finished",
    );
  }
  const requestedSectionId =
    body.sectionId === undefined || body.sectionId === null
      ? null
      : isUuid(body.sectionId)
        ? body.sectionId
        : undefined;
  if (requestedSectionId === undefined) return badRequest("sectionId is invalid");

  const role = await sessionRole(session);
  const isManager =
    role !== null &&
    (DEMAND_MANAGER_ROLES as readonly string[]).includes(role);

  try {
    const result = await withTenant(session.tenantId, async (client) => {
      await ensureDefaultSections(client, session.tenantId);
      const assignment = await fetchUserAssignment(client, session.userId);
      const sectionId = demandSectionFor({
        isManager,
        userSectionId: assignment.section_id,
        requestedSectionId,
      });
      if (!sectionId) {
        return {
          denied: true as const,
          refusal: isManager
            ? ("manager_no_pick" as const)
            : !assignment.section_id
              ? ("no_section" as const)
              : ("not_your_section" as const),
        };
      }
      const section = await fetchSection(client, sectionId);
      if (!section || !section.is_active) return { badSection: true as const };
      const ids = lines.map((l) => l.ingredient_id);
      const found = await client.query<{ id: string }>(
        "SELECT id FROM ingredients WHERE is_active = true AND id = ANY($1::uuid[])",
        [ids],
      );
      if (found.rowCount !== new Set(ids).size) {
        return { badIngredient: true as const };
      }
      const dupe = await client.query(
        "SELECT 1 FROM demand_templates WHERE section_id = $1 AND lower(name) = lower($2)",
        [sectionId, name],
      );
      if (dupe.rowCount) return { dupeName: true as const };
      const template = await createDemandTemplate(client, session, {
        sectionId,
        name,
        lines,
      });
      return { template };
    });
    if ("denied" in result) {
      return forbidden(
        result.refusal === "not_your_section"
          ? "That is not your section — templates belong to the section you are assigned to"
          : result.refusal === "no_section"
            ? "You are not assigned to a section — ask the owner to assign you one in Staff"
            : "Pick a section for this template",
      );
    }
    if ("badSection" in result) return badRequest("That section is not active");
    if ("badIngredient" in result) {
      return badRequest("One of the items is not an active ingredient");
    }
    if ("dupeName" in result) {
      return badRequest(
        `A template named “${name}” already exists for this section — pick another name`,
      );
    }
    return NextResponse.json({ template: result.template }, { status: 201 });
  } catch (err) {
    const pg = pgErrorResponse(err);
    if (pg) return pg;
    throw err;
  }
}
