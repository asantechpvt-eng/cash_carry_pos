import { withTenant } from "@asantech/db";
import { requireRole, badRequest, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { csvEscape, paisaToRupees } from "@/lib/orders-board";
import { parseReportFilters } from "@/lib/reports";
import { fbrSalesReport } from "@/lib/fbr";

// GET /api/reports/fbr-sales/export — CSV of the FBR register.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "reports");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ["owner", "supervisor"], { pin: true });
  if (denied) return denied;
  const parsed = parseReportFilters(new URL(req.url).searchParams);
  if ("error" in parsed) return badRequest(parsed.error);
  const report = await withTenant(session.tenantId, (client) =>
    fbrSalesReport(client, parsed.filters),
  );
  const lines = ["invoice_no,order_number,trading_day,status,total,tax"];
  for (const i of report.invoices) {
    lines.push([
      csvEscape(i.invoice_no), i.order_number, i.trading_day, i.status,
      paisaToRupees(i.total_paisa), paisaToRupees(i.tax_paisa),
    ].join(","));
  }
  lines.push([
    "TOTAL", "", "", "",
    paisaToRupees(report.totals.total_paisa),
    paisaToRupees(report.totals.tax_paisa),
  ].join(","));
  return new Response(lines.join("\n") + "\n", {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": 'attachment; filename="fbr-sales.csv"',
    },
  });
}
