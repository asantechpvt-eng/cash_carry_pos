import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  notFound,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { unassemble } from "@/lib/retail-assembly-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// POST /api/retail/assembly/[id]/unassemble (Candela C3, 171) —
// reverse one completed assembly exactly: the produced batch is
// deducted and every component batch is restored to the quantity
// it had before the assembly. Refused (400) when the assembly was
// already reversed, or when part of the produced stock has been
// sold since.
const WRITE_ROLES = ["owner", "supervisor", "cashier", "stock_keeper"] as const;

type Ctx = { params: Promise<{ id: string }> };

export async function POST(_req: Request, { params }: Ctx) {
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
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid assembly id");
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      unassemble(client, session, id),
    );
    if (!outcome.ok) {
      if (outcome.status === 404) return notFound(outcome.error);
      return badRequest(outcome.error);
    }
    return NextResponse.json({ assembly: outcome.value });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
