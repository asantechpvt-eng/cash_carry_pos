import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest, isUuid, readJson } from "@/lib/api";
import { isFailure, todayPkt } from "@/lib/accounting";
import { entryDisplay, parseVoucherBody, toCsv } from "@/lib/retail-accounts";
import {
  fetchAccountTransactions,
  postManualVoucher,
} from "@/lib/retail-accounts-store";
import { accountsGate, resolveAccountsBranch } from "../gate";

// GET /api/retail/accounts/transactions — journal register (owner
// Dec 9, 2026 Accounts menu). Filters: from/to/branch/head/source/
// search, paged. ?format=csv exports the same filtered set.
// POST — manual journal voucher (balanced Dr=Cr enforced).
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(req: Request): Promise<Response> {
  const gate = await accountsGate();
  if ("response" in gate) return gate.response;
  const q = new URL(req.url).searchParams;
  const from = q.get("from");
  const to = q.get("to");
  if (from && !DATE_RE.test(from)) return badRequest("from must be YYYY-MM-DD");
  if (to && !DATE_RE.test(to)) return badRequest("to must be YYYY-MM-DD");
  const head = q.get("head");
  if (head && !isUuid(head)) return badRequest("head is invalid");
  const branch = resolveAccountsBranch(gate.lock, q.get("branch"));
  if ("response" in branch) return branch.response;
  const format = q.get("format");
  const pageRaw = Number(q.get("page") ?? 1);
  const page = Number.isInteger(pageRaw) && pageRaw > 0 ? pageRaw : 1;
  const data = await withTenant(gate.session.tenantId, (client) =>
    fetchAccountTransactions(client, gate.session.tenantId, {
      from,
      to,
      branchId: branch.branchId,
      accountId: head,
      source: q.get("source"),
      search: q.get("search")?.trim() || null,
      page: format === "csv" ? 1 : page,
      pageSize: format === "csv" ? 5000 : 50,
    }),
  );
  if (format === "csv") {
    const rows: (string | number)[][] = [];
    for (const e of data.entries) {
      for (const l of e.lines) {
        rows.push([
          e.entry_date,
          entryDisplay(e.source, e.memo, e.lines).sourceLabel +
            (entryDisplay(e.source, e.memo, e.lines).methodLabel
              ? ` (${entryDisplay(e.source, e.memo, e.lines).methodLabel})`
              : ""),
          e.memo ?? "",
          e.branch_name ?? "",
          l.account_code,
          l.account_name,
          l.debit_paisa / 100,
          l.credit_paisa / 100,
          e.posted_by_name ?? "",
        ]);
      }
    }
    return new NextResponse(
      toCsv(
        ["Date", "Source", "Narration", "Branch", "Code", "Account Head", "Debit", "Credit", "Posted By"],
        rows,
      ),
      {
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": 'attachment; filename="account-transactions.csv"',
        },
      },
    );
  }
  return NextResponse.json(data);
}

export async function POST(req: Request): Promise<Response> {
  const gate = await accountsGate();
  if ("response" in gate) return gate.response;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const result = await withTenant(gate.session.tenantId, async (client) => {
    const today = await todayPkt(client);
    const parsed = parseVoucherBody(body as Record<string, unknown>, today);
    if ("error" in parsed) return { error: parsed.error };
    const branch = resolveAccountsBranch(
      gate.lock,
      parsed.branchId ?? undefined,
    );
    if ("response" in branch) return { response: branch.response };
    // Staff voucher always lands in their own branch. (228)
    // Owner voucher with no branch named lands in the Main
    // Branch — never NULL, warna dono branch registers mein
    // double-count hota tha.
    const voucherBranchId = gate.lock.isOwner
      ? (parsed.branchId ?? gate.lock.mainBranchId)
      : gate.lock.boundBranchId;
    if (
      voucherBranchId !== null &&
      !gate.lock.branches.some((b) => b.id === voucherBranchId && b.is_active)
    ) {
      return { error: "Unknown branch" };
    }
    const voucher = { ...parsed, branchId: voucherBranchId };
    return postManualVoucher(client, gate.session, voucher);
  });
  if ("response" in result) return result.response as Response;
  if ("error" in result) return badRequest(result.error as string);
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json({ entry: result }, { status: 201 });
}
