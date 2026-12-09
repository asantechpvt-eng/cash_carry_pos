import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { isUuid, notFound } from "@/lib/api";
import { isFailure } from "@/lib/accounting";
import { reverseSupplierPayment } from "@/lib/retail-accounts-store";
import { accountsGate } from "../../../gate";

// POST /api/retail/accounts/supplier-payments/[id]/reverse —
// opposite adjustment restores the payable; trail stays.
export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const gate = await accountsGate();
  if ("response" in gate) return gate.response;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Supplier payment not found");
  const result = await withTenant(gate.session.tenantId, (client) =>
    reverseSupplierPayment(client, gate.session, id),
  );
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json(result);
}
