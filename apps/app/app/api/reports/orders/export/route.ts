import { withTenant } from "@asantech/db";
import { requireRole, badRequest, requireSession, unauthorized, requireFeature } from "@/lib/api";
import { csvEscape, paisaToRupees } from "@/lib/orders-board";
import { orderTypeLabel } from "@/lib/order-types";
import {
  ORDERS_REPORT_EXPORT_LIMIT,
  ordersReportExportRows,
  parseOrdersReportQuery,
} from "@/lib/reports";

// GET /api/reports/orders/export?from=&to=&branchId=&cashierId=
// CSV of the per-order report — the same rows the screen lists across
// the full filtered scope (not just the visible page), capped at
// ORDERS_REPORT_EXPORT_LIMIT rows with the cap stated in the file.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "reports");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ["owner", "supervisor"], { pin: true });
  if (denied) return denied;
  const parsed = parseOrdersReportQuery(new URL(req.url).searchParams);
  if ("error" in parsed) return badRequest(parsed.error);
  const f = parsed.filters;
  const { orders, truncated } = await withTenant(session.tenantId, (client) =>
    ordersReportExportRows(client, f),
  );

  const lines = [
    [
      "order_number", "date", "time", "trading_day", "type", "table",
      "customer", "items", "total", "payment_methods", "status", "created_by",
    ].join(","),
  ];
  for (const o of orders) {
    const at = new Date(o.created_at);
    lines.push(
      [
        o.order_number,
        csvEscape(at.toLocaleDateString("en-GB")),
        csvEscape(at.toLocaleTimeString("en-GB", { hour12: false })),
        o.trading_day,
        csvEscape(orderTypeLabel(o.type)),
        csvEscape(o.table_name ?? ""),
        csvEscape(o.customer_name ?? ""),
        o.items_count,
        paisaToRupees(o.grand_total_paisa),
        csvEscape(o.payment_methods ?? ""),
        csvEscape(o.status),
        csvEscape(o.created_by_name ?? ""),
      ].join(","),
    );
  }
  if (truncated) {
    lines.push(
      csvEscape(
        `Note: export capped at ${ORDERS_REPORT_EXPORT_LIMIT} orders — narrow the date range to export the rest.`,
      ),
    );
  }
  const filename = `orders-${f.from ?? "today"}-${f.to ?? f.from ?? ""}.csv`.replace(/-+$/, "");
  return new Response(lines.join("\n") + "\n", {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${filename || "orders.csv"}"`,
    },
  });
}
