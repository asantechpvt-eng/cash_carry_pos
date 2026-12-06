import { withTenant } from "@asantech/db";
import { requireRole, badRequest, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { csvEscape, paisaToRupees } from "@/lib/orders-board";
import { parseReportFilters } from "@/lib/reports";
import { taxCollected } from "@/lib/reports-full";

// GET /api/reports/tax-collected/export — CSV of Tax Collected per
// rate (the FBR figure), with the total row.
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
    taxCollected(client, parsed.filters),
  );
  const lines = ["rate_percent,label,taxable_base,tax_collected"];
  for (const g of report.groups) {
    lines.push([g.rate_percent, csvEscape(g.label), paisaToRupees(g.taxable_paisa), paisaToRupees(g.tax_paisa)].join(","));
  }
  lines.push(["TOTAL", "", paisaToRupees(report.total_taxable_paisa), paisaToRupees(report.total_tax_paisa)].join(","));
  return new Response(lines.join("\n") + "\n", {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": 'attachment; filename="tax-collected.csv"',
    },
  });
}
