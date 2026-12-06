import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireRole, requireSession, unauthorized } from "@/lib/api";

// GET /api/users/staff — the tenant's active staff (id, name, role,
// staff code) for the till's per-type detail pickers: Takeaway
// "Handled by" (any staff member), Service waiter and Dine-in waiter
// (role = waiter, filtered by the caller), Delivery rider (role =
// rider, filtered by the caller). Kitchen roles are included — a
// cook can be the handler.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, ["owner", "supervisor", "cashier", "waiter"]);
  if (denied) return denied;
  const rows = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `SELECT u.id, u.full_name, r.name AS role, u.staff_code
         FROM users u
         JOIN roles r ON r.id = u.role_id
        WHERE u.is_active = true
        ORDER BY u.full_name`,
    );
    return res.rows;
  });
  return NextResponse.json({ staff: rows });
}
