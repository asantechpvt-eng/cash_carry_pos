import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest, isUuid, notFound } from "@/lib/api";
import { closeStockCount } from "@/lib/inventory";
import {
  mySectionCountGate,
  stripCountMoney,
} from "@/lib/my-section-count-server";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/inventory/my-section/counts/[id]/close — close one of
// the caller's OWN section's counts: the standard close machinery
// snapshots expected quantities, computes variance and posts the
// count_variance movements into the ledger — identical to the
// owner closing the same count from Inventory. Variance values in
// the report are stripped for roles outside the stock-value set.
export async function POST(_req: Request, { params }: Ctx) {
  const res = await mySectionCountGate();
  if (res.denied) return res.denied;
  const gate = res.gate;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid count id");
  const result = await withTenant(gate.session.tenantId, async (client) => {
    const head = await client.query(
      "SELECT section_id FROM stock_counts WHERE id = $1",
      [id],
    );
    if (!head.rows[0] || head.rows[0].section_id !== gate.sectionId) return null;
    return closeStockCount(client, gate.session, id);
  });
  if (!result) return notFound("Stock count not found");
  if (result.alreadyClosed) return badRequest("This stock count is already closed");
  return NextResponse.json(stripCountMoney(result.detail, gate.seeValues));
}
