import { withTenant } from "@asantech/db";
import { requireRole, badRequest, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { csvEscape, paisaToRupees } from "@/lib/orders-board";
import { dailySales, parseReportFilters } from "@/lib/reports";

// GET /api/reports/daily-sales/export?from=&to=&branchId=&cashierId=
// CSV of the Daily Sales report — one row per day (branch rows follow
// their day when the scope spans branches). Figures are the stored
// engine figures rendered from integer paisa, identical to the screen.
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
    dailySales(client, f),
  );

  const header = [
    "trading_day", "branch", "orders", "subtotal", "discount", "service",
    "tax", "gross", "refunds", "refunds_count", "net", "avg_bill",
  ];
  const row = (
    day: string,
    branch: string,
    x: {
      orders: number; subtotal_paisa: number; discount_paisa: number;
      service_paisa: number; tax_paisa: number; gross_paisa: number;
      refunds_paisa: number; refunds_count: number; net_paisa: number;
      avg_bill_paisa: number;
    },
  ) =>
    [
      day,
      csvEscape(branch),
      x.orders,
      paisaToRupees(x.subtotal_paisa),
      paisaToRupees(x.discount_paisa),
      paisaToRupees(x.service_paisa),
      paisaToRupees(x.tax_paisa),
      paisaToRupees(x.gross_paisa),
      paisaToRupees(x.refunds_paisa),
      x.refunds_count,
      paisaToRupees(x.net_paisa),
      paisaToRupees(x.avg_bill_paisa),
    ].join(",");
  const lines = [header.join(",")];
  for (const d of report.days) {
    lines.push(row(d.trading_day, "All branches", d.totals));
    if (d.branches.length > 1) {
      for (const b of d.branches) {
        lines.push(row(d.trading_day, b.branch_name, b.figures));
      }
    }
  }
  const filename = `daily-sales-${f.from ?? "today"}-${f.to ?? f.from ?? ""}.csv`.replace(/-+$/, "");
  return new Response(lines.join("\n") + "\n", {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${filename || "daily-sales.csv"}"`,
    },
  });
}
