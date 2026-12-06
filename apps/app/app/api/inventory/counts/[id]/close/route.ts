import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  notFound,
  requireRole,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { closeStockCount } from "@/lib/inventory";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/inventory/counts/[id]/close — close the count: every counted
// line snapshots its expected (ledger) qty, computes variance qty +
// value, and posts the variance back into the ledger as a
// count_variance movement. The response is the variance report.
export async function POST(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  // Role gate (RBAC completion): inventory is owner/supervisor
  // only. Stock deduction itself happens server-side at payment
  // time, so no operational screen needs these endpoints.
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "inventory");
  if (featureDenied) return featureDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid count id");
  const result = await withTenant(session.tenantId, (client) =>
    closeStockCount(client, session, id),
  );
  if (!result) return notFound("Stock count not found");
  if (result.alreadyClosed) return badRequest("This stock count is already closed");
  return NextResponse.json(result.detail);
}
