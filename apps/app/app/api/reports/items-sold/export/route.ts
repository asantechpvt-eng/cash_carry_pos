import { withTenant } from "@asantech/db";
import { requireRole, badRequest, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { csvEscape, paisaToRupees } from "@/lib/orders-board";
import { itemsSold, parseReportFilters } from "@/lib/reports";

// GET /api/reports/items-sold/export?from=&to=&branchId=&cashierId=
// CSV of the Items Sold report — identical figures to the screen.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "reports");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ["owner", "supervisor"], { pin: true });
  if (denied) return denied;
  const parsed = parseReportFilters(new URL(req.url).searchParams);
  if ("error" in parsed) return badRequest(parsed.error);
  const f = parsed.filters;
  const report = await withTenant(session.tenantId, (client) =>
    itemsSold(client, f),
  );

  const lines = [["item", "variant", "category", "qty", "gross", "line_discount", "net", "share_percent"].join(",")];
  for (const i of report.items) {
    lines.push(
      [
        csvEscape(i.name),
        csvEscape(i.variant_name ?? ""),
        csvEscape(i.category),
        i.qty,
        paisaToRupees(i.gross_paisa),
        paisaToRupees(i.line_discount_paisa),
        paisaToRupees(i.net_paisa),
        i.share_percent.toFixed(2),
      ].join(","),
    );
  }
  lines.push(
    ["TOTAL", "", "", report.total_qty, paisaToRupees(report.total_gross_paisa), "", "", ""].join(","),
  );
  const filename = `items-sold-${f.from ?? "today"}-${f.to ?? f.from ?? ""}.csv`.replace(/-+$/, "");
  return new Response(lines.join("\n") + "\n", {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${filename || "items-sold.csv"}"`,
    },
  });
}
