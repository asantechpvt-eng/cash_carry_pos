import { withTenant } from "@asantech/db";
import { requireRole, badRequest, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { csvEscape, paisaToRupees } from "@/lib/orders-board";
import { parseReportFilters } from "@/lib/reports";
import { voidsAudit } from "@/lib/reports-full";

// GET /api/reports/voids-audit/export — CSV of the Voids & Refunds
// Audit (same 500-row cap as the screen; totals are in the API).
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
    voidsAudit(client, parsed.filters),
  );
  const lines = ["time,kind,order_number,branch,amount,reason,reason_text,cashier,approver,order_status"];
  for (const r of report.rows) {
    lines.push([
      csvEscape(r.created_at), r.kind, r.order_number, csvEscape(r.branch_name ?? ""),
      paisaToRupees(r.amount_paisa), csvEscape(r.reason_name ?? ""), csvEscape(r.reason_text ?? ""),
      csvEscape(r.cashier_name ?? ""), csvEscape(r.approver_name ?? ""), r.order_status,
    ].join(","));
  }
  return new Response(lines.join("\n") + "\n", {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": 'attachment; filename="voids-audit.csv"',
    },
  });
}
