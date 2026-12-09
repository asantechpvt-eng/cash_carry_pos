import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  error,
  isUuid,
  notFound,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { parseDepartmentPatch } from "@/lib/departments";
import {
  deleteDepartment,
  updateDepartment,
} from "@/lib/retail-departments-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// /api/retail/departments/[id] — update / delete one department.
// Same gate as the list route: requireFeature("departments") runs
// the 144 business-type gate first (bakery + department_store only).
const READ_ROLES = ["owner", "supervisor", "cashier"] as const;
const WRITE_ROLES = ["owner", "supervisor"] as const;

type Ctx = { params: Promise<{ id: string }> };

// PATCH — partial update; absent fields keep their values, an
// explicit null clears code / branch / manager.
export async function PATCH(req: Request, { params }: Ctx) {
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
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid department id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseDepartmentPatch(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      updateDepartment(client, session, id, parsed),
    );
    if ("error" in outcome) {
      return outcome.missing ? notFound(outcome.error) : error(outcome.status, outcome.error);
    }
    return NextResponse.json({ department: outcome.value });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

// DELETE — refused with 409 while products still sit in the
// department (the owner reassigns them first); otherwise the
// department is deleted and its products would have fallen back
// to General via ON DELETE SET NULL.
export async function DELETE(_req: Request, { params }: Ctx) {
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
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid department id");
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      deleteDepartment(client, session, id),
    );
    if ("error" in outcome) {
      return outcome.missing ? notFound(outcome.error) : error(outcome.status, outcome.error);
    }
    return NextResponse.json({ deleted: true });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
