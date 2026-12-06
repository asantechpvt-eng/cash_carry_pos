import { withTenant } from "@asantech/db";
import { requireRole, badRequest, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { csvEscape, paisaToRupees } from "@/lib/orders-board";
import { parseReportFilters } from "@/lib/reports";
import { discountReport } from "@/lib/reports-full";

// GET /api/reports/discounts/export — CSV of the Discount Report,
// approvers named inline; the TOTAL row equals the scope's stored
// discount sum, like the screen.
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
    discountReport(client, parsed.filters),
  );
  const lines = ["kind,name,orders,subtotal,discount,percent_of_subtotal,approved_orders,approvers"];
  for (const r of report.rows) {
    lines.push([
      r.kind, csvEscape(r.name), r.orders,
      paisaToRupees(r.subtotal_paisa), paisaToRupees(r.discount_paisa),
      r.percent_of_subtotal, r.approved_orders,
      csvEscape(r.approvers.map((a) => a.name ?? a.user_id).join("; ")),
    ].join(","));
  }
  lines.push(["TOTAL", "", report.totals.orders, paisaToRupees(report.totals.subtotal_paisa), paisaToRupees(report.totals.discount_paisa), report.totals.percent_of_subtotal, "", ""].join(","));
  return new Response(lines.join("\n") + "\n", {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": 'attachment; filename="discounts.csv"',
    },
  });
}
