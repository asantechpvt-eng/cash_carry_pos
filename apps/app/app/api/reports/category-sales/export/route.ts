import { withTenant } from "@asantech/db";
import { requireRole, badRequest, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { csvEscape, paisaToRupees } from "@/lib/orders-board";
import { parseReportFilters } from "@/lib/reports";
import { categorySales } from "@/lib/reports-full";

// GET /api/reports/category-sales/export — CSV of Category Sales
// (rollup figures; Deals and Uncategorized rows included so the file
// sums to the Items Sold total, like the screen).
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
    categorySales(client, parsed.filters),
  );
  const lines = ["category,parent,depth,own_qty,own_gross,qty,gross,share_percent"];
  for (const c of report.categories) {
    lines.push([
      csvEscape(c.category), csvEscape(c.parent_name ?? ""), c.depth,
      c.own_qty, paisaToRupees(c.own_gross_paisa),
      c.qty, paisaToRupees(c.gross_paisa), c.share_percent,
    ].join(","));
  }
  lines.push(["Deals", "", "", report.deals.qty, paisaToRupees(report.deals.gross_paisa), report.deals.qty, paisaToRupees(report.deals.gross_paisa), report.deals.share_percent].join(","));
  lines.push(["Uncategorized", "", "", report.uncategorized.qty, paisaToRupees(report.uncategorized.gross_paisa), report.uncategorized.qty, paisaToRupees(report.uncategorized.gross_paisa), report.uncategorized.share_percent].join(","));
  lines.push(["TOTAL", "", "", report.total_qty, paisaToRupees(report.total_gross_paisa), report.total_qty, paisaToRupees(report.total_gross_paisa), ""].join(","));
  return new Response(lines.join("\n") + "\n", {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": 'attachment; filename="category-sales.csv"',
    },
  });
}
