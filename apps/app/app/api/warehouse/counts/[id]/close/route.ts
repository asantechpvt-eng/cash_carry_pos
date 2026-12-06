import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest, isUuid, notFound } from "@/lib/api";
import { closeStockCount } from "@/lib/inventory";
import { warehouseGate } from "@/lib/warehouse-server";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/warehouse/counts/[id]/close — close the count: every
// counted line snapshots its expected (ledger) qty, computes
// variance qty + value, and posts the variance into the ledger as
// a count_variance movement (closeStockCount — the same machinery
// the Inventory route drives). The response is the variance report.
export async function POST(_req: Request, { params }: Ctx) {
  const { session, denied } = await warehouseGate();
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid count id");
  const result = await withTenant(session.tenantId, (client) =>
    closeStockCount(client, session, id),
  );
  if (!result) return notFound("Stock count not found");
  if (result.alreadyClosed) return badRequest("This stock count is already closed");
  return NextResponse.json(result.detail);
}
