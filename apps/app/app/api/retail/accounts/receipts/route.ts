import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest } from "@/lib/api";
import { toCsv } from "@/lib/retail-accounts";
import { fetchCustomerReceipts } from "@/lib/retail-accounts-store";
import { accountsGate } from "../gate";

// GET /api/retail/accounts/receipts — customer money received
// (khata payments), newest first. Creating a receipt goes through
// the existing credit payment route (one posting path).
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(req: Request): Promise<Response> {
  const gate = await accountsGate();
  if ("response" in gate) return gate.response;
  const q = new URL(req.url).searchParams;
  const from = q.get("from");
  const to = q.get("to");
  if (from && !DATE_RE.test(from)) return badRequest("from must be YYYY-MM-DD");
  if (to && !DATE_RE.test(to)) return badRequest("to must be YYYY-MM-DD");
  const receipts = await withTenant(gate.session.tenantId, (client) =>
    fetchCustomerReceipts(client, gate.session.tenantId, {
      from,
      to,
      search: q.get("search")?.trim() || null,
      limit: q.get("format") === "csv" ? 5000 : 200,
    }),
  );
  if (q.get("format") === "csv") {
    return new NextResponse(
      toCsv(
        ["Date", "Customer", "Phone", "Amount", "Note", "Received By", "Reversed"],
        receipts.map((r) => [
          String(r.created_at).slice(0, 10),
          r.customer_name,
          r.customer_phone ?? "",
          r.amount_paisa / 100,
          r.note ?? "",
          r.created_by_name ?? "",
          r.is_reversed ? "Yes" : "No",
        ]),
      ),
      {
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": 'attachment; filename="customer-receipts.csv"',
        },
      },
    );
  }
  return NextResponse.json({ receipts });
}
