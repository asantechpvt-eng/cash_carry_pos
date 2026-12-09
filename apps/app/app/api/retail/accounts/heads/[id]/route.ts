import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest, isUuid, notFound, readJson } from "@/lib/api";
import { isFailure } from "@/lib/accounting";
import { updateAccountHead } from "@/lib/retail-accounts-store";
import { accountsGate } from "../../gate";

// PATCH /api/retail/accounts/heads/[id] — rename / activate /
// deactivate a head. System heads cannot be deactivated (postings
// use them); codes and types never change.
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const gate = await accountsGate();
  if ("response" in gate) return gate.response;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Account head not found");
  const body = (await readJson(req)) as Record<string, unknown> | null;
  if (!body) return badRequest("Invalid JSON body");
  const name =
    typeof body.name === "string" ? body.name.trim().slice(0, 120) : undefined;
  if (name !== undefined && !name) return badRequest("Name cannot be empty");
  const isActive =
    typeof body.isActive === "boolean"
      ? body.isActive
      : typeof body.is_active === "boolean"
        ? body.is_active
        : undefined;
  if (name === undefined && isActive === undefined) {
    return badRequest("Nothing to update");
  }
  const result = await withTenant(gate.session.tenantId, (client) =>
    updateAccountHead(client, gate.session, id, { name, isActive }),
  );
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json({ head: result });
}
