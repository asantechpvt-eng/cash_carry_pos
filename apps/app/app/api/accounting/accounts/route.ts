import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireRole, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { ACCOUNTING_BOOKS_ROLES } from "@/lib/finance-roles";
import { ensureChartOfAccounts } from "@/lib/accounting";

// GET /api/accounting/accounts — the chart of accounts. The system
// chart is seeded on first use (idempotent), so a tenant that has
// never opened Accounting still gets the full default chart here.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "accounting");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ACCOUNTING_BOOKS_ROLES, { pin: true });
  if (denied) return denied;
  const rows = await withTenant(session.tenantId, async (client) => {
    await ensureChartOfAccounts(client, session.tenantId);
    const res = await client.query(
      `SELECT id, code, name, type, is_system, is_contra, is_active,
              created_at, updated_at
         FROM accounts ORDER BY code`,
    );
    return res.rows;
  });
  return NextResponse.json({ accounts: rows });
}
