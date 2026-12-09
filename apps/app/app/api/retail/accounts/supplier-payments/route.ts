import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest } from "@/lib/api";
import { toCsv } from "@/lib/retail-accounts";
import { fetchSupplierPayments } from "@/lib/retail-accounts-store";
import { accountsGate, resolveAccountsBranch } from "../gate";

// GET /api/retail/accounts/supplier-payments — money paid to
// suppliers, newest first. Creating a payment goes through the
// existing supplier payment route (one posting path, bank
// deduction included).
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(req: Request): Promise<Response> {
  const gate = await accountsGate();
  if ("response" in gate) return gate.response;
  const q = new URL(req.url).searchParams;
  const from = q.get("from");
  const to = q.get("to");
  if (from && !DATE_RE.test(from)) return badRequest("from must be YYYY-MM-DD");
  if (to && !DATE_RE.test(to)) return badRequest("to must be YYYY-MM-DD");
  const branch = resolveAccountsBranch(gate.lock, q.get("branch"));
  if ("response" in branch) return branch.response;
  const payments = await withTenant(gate.session.tenantId, (client) =>
    fetchSupplierPayments(client, gate.session.tenantId, {
      from,
      to,
      search: q.get("search")?.trim() || null,
      branchId: branch.branchId,
      limit: q.get("format") === "csv" ? 5000 : 200,
    }),
  );
  if (q.get("format") === "csv") {
    return new NextResponse(
      toCsv(
        ["Date", "Supplier", "Phone", "Branch", "Amount", "Note", "Paid By", "Reversed"],
        payments.map((r) => [
          String(r.created_at).slice(0, 10),
          r.supplier_name,
          r.supplier_phone ?? "",
          r.branch_name ?? "",
          r.amount_paisa / 100,
          r.note ?? "",
          r.created_by_name ?? "",
          r.is_reversed ? "Yes" : "No",
        ]),
      ),
      {
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": 'attachment; filename="supplier-payments.csv"',
        },
      },
    );
  }
  return NextResponse.json({ payments });
}
