import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireRole, requireSession, unauthorized, requireFeature, requireRestaurantTenant } from "@/lib/api";

// GET /api/users/riders — the tenant's active users whose role is
// "rider", for the Live Orders board's assignment picker. (The full
// delivery module — settlements, rider app — is Phase 6.)
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const featureDenied = await requireFeature(session, "rider");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ["owner", "supervisor", "cashier"]);
  if (denied) return denied;
  const rows = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `SELECT u.id, u.full_name, u.phone, u.branch_id
         FROM users u
         JOIN roles r ON r.id = u.role_id
        WHERE r.name = 'rider' AND u.is_active = true
        ORDER BY u.full_name`,
    );
    return res.rows;
  });
  return NextResponse.json({ riders: rows });
}
