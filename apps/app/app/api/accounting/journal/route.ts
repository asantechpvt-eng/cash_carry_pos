import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireRole, badRequest, isUuid, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { ACCOUNTING_BOOKS_ROLES } from "@/lib/finance-roles";
import { DATE_RE } from "@/lib/accounting";

// GET /api/accounting/journal?from=&to=&branchId=&source=&limit=
// The journal register: every entry with its lines, newest first.
// Entries are immutable here — corrections happen by reversal only.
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
  const source = q.get("source");
  if (from !== null && !DATE_RE.test(from)) return badRequest("from must be YYYY-MM-DD");
  if (to !== null && !DATE_RE.test(to)) return badRequest("to must be YYYY-MM-DD");
  if (branchId !== null && !isUuid(branchId)) return badRequest("branchId is invalid");
  const limitRaw = Number(q.get("limit") ?? 100);
  const limit = Number.isInteger(limitRaw) ? Math.min(Math.max(limitRaw, 1), 500) : 100;

  const data = await withTenant(session.tenantId, async (client) => {
    const where: string[] = [];
    const values: unknown[] = [];
    if (from) { values.push(from); where.push(`e.entry_date >= $${values.length}::date`); }
    if (to) { values.push(to); where.push(`e.entry_date <= $${values.length}::date`); }
    if (branchId) { values.push(branchId); where.push(`e.branch_id = $${values.length}`); }
    if (source) { values.push(source); where.push(`e.source = $${values.length}`); }
    values.push(limit);
    const res = await client.query(
      `SELECT e.id, e.branch_id, b.name AS branch_name,
              e.entry_date::text AS entry_date, e.trading_day::text AS trading_day,
              e.source, e.source_ref, e.memo, e.reverses_entry_id,
              u.full_name AS posted_by_name, e.created_at,
              EXISTS (SELECT 1 FROM journal_entries r
                       WHERE r.reverses_entry_id = e.id) AS is_reversed,
              (SELECT COALESCE(sum(l.debit_paisa), 0)::int FROM journal_lines l
                WHERE l.entry_id = e.id) AS total_paisa
         FROM journal_entries e
         LEFT JOIN branches b ON b.id = e.branch_id
         LEFT JOIN users u ON u.id = e.posted_by
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY e.created_at DESC, e.id
        LIMIT $${values.length}`,
      values,
    );
    const entries = [];
    for (const e of res.rows) {
      const lines = await client.query(
        `SELECT l.id, l.account_id, a.code AS account_code,
                a.name AS account_name, a.type AS account_type,
                l.debit_paisa, l.credit_paisa
           FROM journal_lines l JOIN accounts a ON a.id = l.account_id
          WHERE l.entry_id = $1 ORDER BY l.debit_paisa DESC, a.code`,
        [e.id],
      );
      entries.push({ ...e, lines: lines.rows });
    }
    return entries;
  });
  return NextResponse.json({ entries: data });
}
