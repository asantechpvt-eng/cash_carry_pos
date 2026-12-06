import { withTenant } from "@asantech/db";
import { requireRole, badRequest, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { csvEscape, paisaToRupees } from "@/lib/orders-board";
import { parseReportFilters, salesByCashier } from "@/lib/reports";

// GET /api/reports/cashiers/export?from=&to=&branchId=&cashierId=
// CSV of the Sales by Cashier report — identical figures to the screen.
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
    salesByCashier(client, f),
  );

  const lines = [["cashier", "sessions", "orders", "gross", "avg_bill", "refunds_count"].join(",")];
  for (const c of report.cashiers) {
    lines.push(
      [
        csvEscape(c.name),
        c.sessions,
        c.orders,
        paisaToRupees(c.gross_paisa),
        paisaToRupees(c.avg_bill_paisa),
        c.refunds_count,
      ].join(","),
    );
  }
  const filename = `cashiers-${f.from ?? "today"}-${f.to ?? f.from ?? ""}.csv`.replace(/-+$/, "");
  return new Response(lines.join("\n") + "\n", {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${filename || "cashiers.csv"}"`,
    },
  });
}
