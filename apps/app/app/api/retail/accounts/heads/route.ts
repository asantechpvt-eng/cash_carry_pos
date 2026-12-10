import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest, readJson } from "@/lib/api";
import { isFailure } from "@/lib/accounting";
import { parseHeadBody, toCsv } from "@/lib/retail-accounts";
import {
  createAccountHead,
  fetchAccountHeads,
} from "@/lib/retail-accounts-store";
import { accountsGate, resolveAccountsBranch } from "../gate";

// GET /api/retail/accounts/heads — chart of accounts with live
// journal balances. POST — add a head (optional opening balance
// journals against Owner's Equity). ?format=csv exports.
export async function GET(req: Request): Promise<Response> {
  const gate = await accountsGate();
  if ("response" in gate) return gate.response;
  const q = new URL(req.url).searchParams;
  const branch = resolveAccountsBranch(gate.lock, q.get("branch"));
  if ("response" in branch) return branch.response;
  const heads = await withTenant(gate.session.tenantId, (client) =>
    fetchAccountHeads(client, gate.session.tenantId, branch.branchId),
  );
  if (q.get("format") === "csv") {
    return new NextResponse(
      toCsv(
        ["Code", "Account Head", "Type", "Debit", "Credit", "Balance", "Active"],
        heads.map((h) => [
          h.code,
          h.name,
          h.type,
          h.debit_paisa / 100,
          h.credit_paisa / 100,
          h.balance_paisa / 100,
          h.is_active ? "Yes" : "No",
        ]),
      ),
      {
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": 'attachment; filename="account-heads.csv"',
        },
      },
    );
  }
  return NextResponse.json({
    heads,
    // (228) Voucher modal branch selector: branches + the
    // actor's bound/default branch.
    branches: gate.lock.branches
      .filter((b) => b.is_active)
      .map((b) => ({ id: b.id, name: b.name })),
    bound_branch_id: gate.lock.boundBranchId,
    main_branch_id: gate.lock.mainBranchId,
    is_owner: gate.lock.isOwner,
  });
}

export async function POST(req: Request): Promise<Response> {
  const gate = await accountsGate();
  if ("response" in gate) return gate.response;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseHeadBody(body as Record<string, unknown>);
  if ("error" in parsed) return badRequest(parsed.error);
  const branchId = gate.lock.isOwner ? null : gate.lock.boundBranchId;
  const result = await withTenant(gate.session.tenantId, (client) =>
    createAccountHead(client, gate.session, parsed, branchId),
  );
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json({ head: result }, { status: 201 });
}
