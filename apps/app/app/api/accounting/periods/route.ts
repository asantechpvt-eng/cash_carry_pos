import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireRole, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { ACCOUNTING_BOOKS_ROLES } from "@/lib/finance-roles";

// GET /api/accounting/periods — the closed months (tenant-wide and
// per-branch), with their frozen P&L snapshots.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "accounting");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ACCOUNTING_BOOKS_ROLES, { pin: true });
  if (denied) return denied;
  const rows = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `SELECT p.id, p.branch_id, b.name AS branch_name, p.period,
              p.snapshot, p.closed_at, u.full_name AS closed_by_name
         FROM accounting_periods p
         LEFT JOIN branches b ON b.id = p.branch_id
         LEFT JOIN users u ON u.id = p.closed_by
        ORDER BY p.period DESC, p.branch_id NULLS FIRST`,
    );
    return res.rows;
  });
  return NextResponse.json({ periods: rows });
}
