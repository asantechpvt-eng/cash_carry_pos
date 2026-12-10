import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { isUuid, notFound } from "@/lib/api";
import { isFailure } from "@/lib/accounting";
import { reverseAccountTransaction } from "@/lib/retail-accounts-store";
import { accountsGate } from "../../../gate";

// POST /api/retail/accounts/transactions/[id]/reverse — mirror
// entry; the original is never edited or deleted. (228) Branch
// lock: non-owner reverses own-branch entries only (403 else).
export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const gate = await accountsGate();
  if ("response" in gate) return gate.response;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Transaction not found");
  const result = await withTenant(gate.session.tenantId, (client) =>
    reverseAccountTransaction(client, gate.session, id, gate.lock),
  );
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json({ reversal: result });
}
