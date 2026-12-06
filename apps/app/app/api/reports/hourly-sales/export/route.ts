import { withTenant } from "@asantech/db";
import { requireRole, badRequest, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { csvEscape, paisaToRupees } from "@/lib/orders-board";
import { parseReportFilters } from "@/lib/reports";
import { hourlySales } from "@/lib/reports-full";

// GET /api/reports/hourly-sales/export — CSV of Hourly Sales: one row
// per (trading day, hour), peak flagged; figures identical to the API.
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
    hourlySales(client, parsed.filters),
  );
  const lines = ["trading_day,hour,orders,gross,is_peak"];
  for (const d of report.days) {
    for (const h of d.hours) {
      lines.push([d.trading_day, h.hour, h.orders, paisaToRupees(h.gross_paisa), h.is_peak ? "peak" : ""].join(","));
    }
  }
  return new Response(lines.join("\n") + "\n", {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": 'attachment; filename="hourly-sales.csv"',
    },
  });
}
