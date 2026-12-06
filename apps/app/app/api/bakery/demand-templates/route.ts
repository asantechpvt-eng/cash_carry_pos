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
import { parseDemandTemplateBody } from "@/lib/bakery-demands";
import {
  createDemandTemplate,
  fetchDemandTemplates,
  fetchOwnDepartmentId,
} from "@/lib/bakery-demand-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// Demand templates (169) — a department's standing order, raised
// in one tap. A karigar sees only their own department's templates.
const READ_ROLES = ["owner", "supervisor", "karigar"] as const;
const WRITE_ROLES = ["owner", "supervisor"] as const;

async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "demands");
}

// GET /api/bakery/demand-templates?departmentId=
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, [...READ_ROLES]);
  if (roleDenied) return roleDenied;
  let departmentId = new URL(req.url).searchParams.get("departmentId") ?? undefined;
  if (session.role === "karigar") {
    const own = await withTenant(session.tenantId, (client) =>
      fetchOwnDepartmentId(client, session.tenantId, session.userId),
    );
    departmentId = own ?? undefined;
  }
  const templates = await withTenant(session.tenantId, (client) =>
    fetchDemandTemplates(client, session.tenantId, departmentId),
  );
  return NextResponse.json({ templates });
}

// POST /api/bakery/demand-templates
//   { departmentId, name, lines: [{ rawMaterialProductId, qty, urgency? }] }
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, [...WRITE_ROLES]);
  if (roleDenied) return roleDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseDemandTemplateBody(body);
  if (parsed.error) return badRequest(parsed.error);
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      createDemandTemplate(client, session, parsed.template),
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ template: outcome.value }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
