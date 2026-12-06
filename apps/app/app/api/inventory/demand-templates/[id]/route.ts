import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  forbidden,
  isUuid,
  notFound,
  requireFeature,
  requireSession,
  sessionRole,
  unauthorized,
  type SessionClaims,
} from "@/lib/api";
import { DEMAND_MANAGER_ROLES } from "@/lib/section-inventory";
import {
  deleteDemandTemplate,
  fetchDemandTemplate,
  fetchUserAssignment,
  type DemandTemplateView,
} from "@/lib/section-inventory-server";
import { pgErrorResponse } from "@/lib/pg-errors";

// One demand template (081). Read/delete follow the list's
// scoping: managers reach any section's templates; a member
// reaches only their own section's — another section's template
// answers 404, exactly as if it did not exist, so its name and
// lines never leak across sections. Delete is a manager's, or
// the template creator's (for their own section's template):
// removing a standing order is housekeeping for the section
// that owns it, and demands already raised from it are never
// touched.

type Scoped =
  | { state: "ok"; template: DemandTemplateView; isManager: boolean }
  | { state: "missing" }
  | { state: "not_yours"; template: DemandTemplateView };

async function loadScoped(
  session: SessionClaims,
  id: string,
  forDelete: boolean,
): Promise<Scoped> {
  return withTenant(session.tenantId, async (client) => {
    const role = await sessionRole(session);
    const isManager =
      role !== null &&
      (DEMAND_MANAGER_ROLES as readonly string[]).includes(role);
    const template = await fetchDemandTemplate(client, id);
    if (!template) return { state: "missing" as const };
    const assignment = await fetchUserAssignment(client, session.userId);
    const ownSection =
      assignment.section_id !== null &&
      assignment.section_id === template.section_id;
    if (!isManager && !ownSection) return { state: "missing" as const };
    if (
      forDelete &&
      !isManager &&
      template.created_by !== session.userId
    ) {
      return { state: "not_yours" as const, template };
    }
    return { state: "ok" as const, template, isManager };
  });
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "desi_section_inventory");
  if (featureDenied) return featureDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Template id is invalid");
  const scoped = await loadScoped(session, id, false);
  if (scoped.state !== "ok") return notFound("Template not found");
  return NextResponse.json({ template: scoped.template });
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "desi_section_inventory");
  if (featureDenied) return featureDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Template id is invalid");
  const scoped = await loadScoped(session, id, true);
  if (scoped.state === "missing") return notFound("Template not found");
  if (scoped.state === "not_yours") {
    return forbidden(
      "This template was saved by someone else in your section — the owner or its creator can remove it",
    );
  }
  try {
    const deleted = await withTenant(session.tenantId, (client) =>
      deleteDemandTemplate(client, session, id),
    );
    if (!deleted) return notFound("Template not found");
    return NextResponse.json({ ok: true });
  } catch (err) {
    const pg = pgErrorResponse(err);
    if (pg) return pg;
    throw err;
  }
}
