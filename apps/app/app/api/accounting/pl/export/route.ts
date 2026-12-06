import { withTenant } from "@asantech/db";
import { requireRole, badRequest, isUuid, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { ACCOUNTING_BOOKS_ROLES } from "@/lib/finance-roles";
import { csvEscape, paisaToRupees } from "@/lib/orders-board";
import { PERIOD_RE, plReport } from "@/lib/accounting";

// GET /api/accounting/pl/export?month=YYYY-MM&branchId= — P&L as CSV.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "accounting");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ACCOUNTING_BOOKS_ROLES, { pin: true });
  if (denied) return denied;
  const q = new URL(req.url).searchParams;
  const month = q.get("month");
  const branchId = q.get("branchId");
  if (!month || !PERIOD_RE.test(month)) return badRequest("month must be YYYY-MM");
  if (branchId !== null && !isUuid(branchId)) return badRequest("branchId is invalid");
  const pl = await withTenant(session.tenantId, (client) =>
    plReport(client, month, branchId),
  );
  const lines = ["line,amount"];
  const row = (label: string, paisa: number) =>
    lines.push([csvEscape(label), paisaToRupees(paisa)].join(","));
  row("Sales revenue", pl.sales_revenue_paisa);
  row("Service charge income", pl.service_income_paisa);
  row("Delivery income", pl.delivery_income_paisa);
  row("Discounts given", -pl.discounts_paisa);
  row("Net sales", pl.net_sales_paisa);
  row("Tax collected (memorandum)", pl.tax_collected_paisa);
  row("Gross sales (Daily Sales identity)", pl.gross_sales_paisa);
  row("COGS", -pl.cogs_paisa);
  row("Gross profit", pl.gross_profit_paisa);
  for (const e of pl.expenses) row(`Expense — ${e.name}`, -e.amount_paisa);
  row("Rider fees", -pl.rider_fees_paisa);
  row("Other income", pl.other_income_paisa);
  row("Net profit", pl.net_profit_paisa);
  return new Response(lines.join("\n") + "\n", {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="pl-${month}.csv"`,
    },
  });
}
