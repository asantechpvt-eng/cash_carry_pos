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
import { fetchGrnReturnable } from "@/lib/retail-returns-store";

// GET /api/retail/grns/[id]/returnable (211) — what can still be
// returned from one GRN: the header + each received line with
// received / already-returned (sent) / in-draft / remaining qty.
// Owner + supervisor only — the same roles that may create a
// purchase return. Only a posted GRN has stock to return; the
// popup hides the button unless the GRN is posted, and creation
// refuses anything else.
const ROLES = ["owner", "supervisor", "cashier", "stock_keeper", "purchaser"] as const;

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "purchases");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "purchase");
  if (permDenied) return permDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid GRN id");
  const data = await withTenant(session.tenantId, (client) =>
    fetchGrnReturnable(client, id),
  );
  if (!data) return notFound("GRN not found");
  return NextResponse.json(data);
}
