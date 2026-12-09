import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  notFound,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
  type SessionClaims,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { deleteHeldReceipt } from "@/lib/retail-held-receipts";
import { pgErrorResponse } from "@/lib/pg-errors";

// DELETE /api/retail/counter/holds/[id] (Candela final, 179) —
// discard a shared hold (after a resume, or thrown away). The
// delete is tenant-scoped: another tenant's id deletes nothing and
// answers 404, so the caller learns nothing about it. Same counter
// gating as the holds collection route.
const HOLD_ROLES = ["owner", "supervisor", "cashier"] as const;

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "counter");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "hold_bills");
  if (permDenied) return permDenied;
  const { id } = await params;
  try {
    const deleted = await withTenant(session.tenantId, (client) =>
      deleteHeldReceipt(client, session.tenantId, id),
    );
    if (!deleted) return notFound("Held bill not found");
    return NextResponse.json({ deleted: true });
  } catch (err) {
    // Map-or-rethrow (see the holds collection route): returning
    // pgErrorResponse directly would widen this handler's return
    // type to include null, which Next 16's route validator rejects.
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
