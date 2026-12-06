import { withTenant } from "@asantech/db";
import { requireRole, badRequest, isUuid, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { ACCOUNTING_BOOKS_ROLES } from "@/lib/finance-roles";
import { csvEscape, paisaToRupees } from "@/lib/orders-board";
import { DATE_RE } from "@/lib/accounting";

// GET /api/accounting/expenses/export — CSV of expenses in scope.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "accounting");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ACCOUNTING_BOOKS_ROLES, { pin: true });
  if (denied) return denied;
  const q = new URL(req.url).searchParams;
  const from = q.get("from");
  const to = q.get("to");
  const branchId = q.get("branchId");
  if (from !== null && !DATE_RE.test(from)) return badRequest("from must be YYYY-MM-DD");
  if (to !== null && !DATE_RE.test(to)) return badRequest("to must be YYYY-MM-DD");
  if (branchId !== null && !isUuid(branchId)) return badRequest("branchId is invalid");

  const rows = await withTenant(session.tenantId, async (client) => {
    const where: string[] = [];
    const values: unknown[] = [];
    if (from) { values.push(from); where.push(`e.expense_date >= $${values.length}::date`); }
    if (to) { values.push(to); where.push(`e.expense_date <= $${values.length}::date`); }
    if (branchId) { values.push(branchId); where.push(`e.branch_id = $${values.length}`); }
    const res = await client.query(
      `SELECT e.expense_date::text AS expense_date, b.name AS branch_name,
              c.name AS category_name, e.amount_paisa, e.note, e.status,
              e.paid_from, u.full_name AS created_by_name
         FROM expenses e
         JOIN branches b ON b.id = e.branch_id
         JOIN expense_categories c ON c.id = e.category_id
         JOIN users u ON u.id = e.created_by
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY e.expense_date, e.created_at`,
      values,
    );
    return res.rows;
  });
  const lines = ["date,branch,category,amount,note,status,paid_from,created_by"];
  let total = 0;
  for (const r of rows) {
    if (r.status === "active") total += r.amount_paisa as number;
    lines.push([
      r.expense_date, csvEscape(r.branch_name), csvEscape(r.category_name),
      paisaToRupees(r.amount_paisa), csvEscape(r.note ?? ""), r.status,
      r.paid_from ?? "cash",
      csvEscape(r.created_by_name),
    ].join(","));
  }
  lines.push(["TOTAL (active)", "", "", paisaToRupees(total), "", "", "", ""].join(","));
  return new Response(lines.join("\n") + "\n", {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": 'attachment; filename="expenses.csv"',
    },
  });
}
