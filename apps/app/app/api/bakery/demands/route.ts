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
import { parseDemandBody } from "@/lib/bakery-demands";
import {
  createDemand,
  fetchDemands,
  fetchOwnDepartmentId,
} from "@/lib/bakery-demand-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// Demands (169) — pending → approved → issued, or pending →
// rejected. A karigar raises for their own department only (the
// store enforces it) and sees only their own department's demands
// (forced here, so a query param can never widen them).
const READ_ROLES = ["owner", "supervisor", "karigar"] as const;
const WRITE_ROLES = ["owner", "supervisor", "karigar"] as const;

async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "demands");
}

// GET /api/bakery/demands?departmentId=&status=&mine=1
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, [...READ_ROLES]);
  if (roleDenied) return roleDenied;
  const url = new URL(req.url);
  let departmentId = url.searchParams.get("departmentId") ?? undefined;
  const status = url.searchParams.get("status") ?? undefined;
  const mine = url.searchParams.get("mine") === "1";
  if (session.role === "karigar") {
    // A karigar sees only their own department — the query param
    // is ignored, never widened.
    const own = await withTenant(session.tenantId, (client) =>
      fetchOwnDepartmentId(client, session.tenantId, session.userId),
    );
    departmentId = own ?? undefined;
  }
  const requestedBy = mine ? session.userId : undefined;
  const demands = await withTenant(session.tenantId, (client) =>
    fetchDemands(client, session.tenantId, { departmentId, status, requestedBy }),
  );
  return NextResponse.json({ demands });
}

// POST /api/bakery/demands — raise one:
//   { departmentId, note?, lines: [{ rawMaterialProductId, qtyRequested, urgency?, unit? }] }
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, [...WRITE_ROLES]);
  if (roleDenied) return roleDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseDemandBody(body);
  if (parsed.error) return badRequest(parsed.error);
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      createDemand(client, session, parsed.demand),
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ demand: outcome.value }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
