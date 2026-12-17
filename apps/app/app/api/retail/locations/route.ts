import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  error,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { parseLocationBody } from "@/lib/retail-transfer";
import { createLocation, fetchLocations } from "@/lib/retail-transfer-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// Retail stock locations (041, Retail POS C3). Every route is behind
// requireFeature("retail_catalog") — the business-type gate (035)
// runs first, so a restaurant tenant always gets 403 here.
// GET also returns the main-store pool summary (batches whose
// location_id IS NULL) alongside the named locations.
const READ_ROLES = ["owner", "supervisor", "cashier", "salesman", "stock_keeper", "accountant", "purchaser", "karigar"] as const;
const WRITE_ROLES = ["owner", "supervisor", "cashier", "stock_keeper"] as const;

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "stock");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...READ_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "stock_view");
  if (permDenied) return permDenied;
  const data = await withTenant(session.tenantId, (client) =>
    fetchLocations(client),
  );
  return NextResponse.json(data);
}

// POST /api/retail/locations — { name, kind: "store"|"godown", branchId? }
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "stock");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...WRITE_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "stock_adjust");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseLocationBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      createLocation(client, session, parsed),
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ location: outcome.value }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
