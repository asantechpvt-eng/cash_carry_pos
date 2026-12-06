import { withTenant } from "@asantech/db";
import { requireRole, badRequest, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { csvEscape, paisaToRupees } from "@/lib/orders-board";
import { parseReportFilters } from "@/lib/reports";
import { kitchenPerformance } from "@/lib/reports-full";

// GET /api/reports/kitchen-performance/export — CSV of Kitchen
// Performance per station (averages in seconds, one decimal).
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
    kitchenPerformance(client, parsed.filters),
  );
  const lines = ["station,branch,tickets,acknowledged,ready,cancelled,avg_ack_seconds,avg_ready_seconds,stale"];
  for (const s of report.stations) {
    lines.push([
      csvEscape(s.station_name), csvEscape(s.branch_name ?? ""), s.tickets,
      s.acknowledged, s.ready, s.cancelled,
      s.avg_ack_seconds ?? "", s.avg_ready_seconds ?? "", s.stale,
    ].join(","));
  }
  return new Response(lines.join("\n") + "\n", {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": 'attachment; filename="kitchen-performance.csv"',
    },
  });
}
