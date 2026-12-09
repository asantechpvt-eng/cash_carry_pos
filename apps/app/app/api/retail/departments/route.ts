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
import { parseDepartmentBody } from "@/lib/departments";
import {
  createDepartment,
  fetchDepartments,
} from "@/lib/retail-departments-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// Retail departments (145, Phase B/D1) — the reporting + counter
// organisation dimension for retail, bakery and department_store
// tenants. Gated on requireFeature("departments"), whose check runs
// the business-type gate FIRST (154): a restaurant tenant gets a
// 403 here even if a tenant_features row claims the module is on.
// Retail passes the gate (Dec 7, 2026 + Dec 8, 2026 parent
// decision A: departments are a retail concept, not bakery).
// Departments are NOT separate tills — a department's sales happen
// at any counter and are reported by department (the sale-time
// snapshot lives on retail_sale_items).
const READ_ROLES = ["owner", "supervisor", "cashier"] as const;
const WRITE_ROLES = ["owner", "supervisor"] as const;

// GET /api/retail/departments — every department, chain-wide first.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "departments");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "departments");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...READ_ROLES]);
  if (denied) return denied;
  const departments = await withTenant(session.tenantId, (client) =>
    fetchDepartments(client),
  );
  return NextResponse.json({ departments });
}

// POST /api/retail/departments — create one:
//   { name, code?, branchId? (null = chain-wide), managerUserId?, isActive? }
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "departments");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "departments");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...WRITE_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "branches_manage");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseDepartmentBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      createDepartment(client, session, parsed),
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ department: outcome.value }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
