import { withTenant } from "@asantech/db";
import { requireRole, badRequest, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { csvEscape, paisaToRupees } from "@/lib/orders-board";
import { parseReportFilters, paymentModes } from "@/lib/reports";

// GET /api/reports/payment-modes/export?from=&to=&branchId=&cashierId=
// CSV of the Payment Modes report — identical figures to the screen.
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
    paymentModes(client, f),
  );

  const lines = [["method", "type", "payments", "amount", "share_percent", "refunds"].join(",")];
  for (const m of report.modes) {
    lines.push(
      [
        csvEscape(m.name),
        csvEscape(m.type),
        m.payments,
        paisaToRupees(m.amount_paisa),
        m.share_percent.toFixed(2),
        paisaToRupees(m.refunds_paisa),
      ].join(","),
    );
  }
  lines.push(
    ["TOTAL", "", "", paisaToRupees(report.total_paisa), "", paisaToRupees(report.refunds_total_paisa)].join(","),
  );
  const filename = `payment-modes-${f.from ?? "today"}-${f.to ?? f.from ?? ""}.csv`.replace(/-+$/, "");
  return new Response(lines.join("\n") + "\n", {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${filename || "payment-modes.csv"}"`,
    },
  });
}
