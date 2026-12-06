import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  error,
  requireBakeryTenant,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
  type SessionClaims,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { fetchDemand, fetchOwnDepartmentId } from "@/lib/bakery-demand-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// One demand (169) — read. A karigar reads only their own
// department's demands.
const READ_ROLES = ["owner", "supervisor", "karigar"] as const;

async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "demands");
}

// GET /api/bakery/demands/[id]
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, [...READ_ROLES]);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  try {
    const demand = await withTenant(session.tenantId, (client) =>
      fetchDemand(client, session.tenantId, id),
    );
    if (!demand) return error(404, "Demand not found");
    if (session.role === "karigar") {
      const own = await withTenant(session.tenantId, (client) =>
        fetchOwnDepartmentId(client, session.tenantId, session.userId),
      );
      if (own !== demand.departmentId)
        return error(403, "You can only see your own department's demands");
    }
    return NextResponse.json({ demand });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
