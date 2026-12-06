import { withTenant } from "@asantech/db";
import { requireRole, badRequest, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { csvEscape, paisaToRupees } from "@/lib/orders-board";
import { parseReportFilters } from "@/lib/reports";
import { customerReport } from "@/lib/reports-full";

// GET /api/reports/customers/export — CSV of the Customer Report's top
// list (respects ?limit= like the API, default 20).
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "reports");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ["owner", "supervisor"], { pin: true });
  if (denied) return denied;
  const params = new URL(req.url).searchParams;
  const parsed = parseReportFilters(params);
  if ("error" in parsed) return badRequest(parsed.error);
  const limitRaw = Number(params.get("limit") ?? 20);
  const limit = Number.isInteger(limitRaw) ? Math.min(Math.max(limitRaw, 1), 100) : 20;
  const report = await withTenant(session.tenantId, (client) =>
    customerReport(client, parsed.filters, limit),
  );
  const lines = ["customer,phone,orders,total_spent,first_order,last_order"];
  for (const c of report.top) {
    lines.push([
      csvEscape(c.name), csvEscape(c.phone), c.orders,
      paisaToRupees(c.total_spent_paisa),
      csvEscape(String(c.first_order_at)), csvEscape(String(c.last_order_at)),
    ].join(","));
  }
  return new Response(lines.join("\n") + "\n", {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": 'attachment; filename="customers.csv"',
    },
  });
}
