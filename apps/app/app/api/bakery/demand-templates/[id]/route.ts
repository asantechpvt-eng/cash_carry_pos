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
import { deleteDemandTemplate } from "@/lib/bakery-demand-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// One demand template (169) — delete. Owner / supervisor only.
const WRITE_ROLES = ["owner", "supervisor"] as const;

async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "demands");
}

// DELETE /api/bakery/demand-templates/[id]
export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, [...WRITE_ROLES]);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      deleteDemandTemplate(client, session, id),
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ deleted: outcome.value });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
