import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireSession, unauthorized, requireRestaurantTenant } from "@/lib/api";

// GET /api/till/offline-flags — the owner's window into offline sales
// that need a second look: prices moved while the till was offline
// (price_variance_paisa != 0), or an approval discount whose PIN did
// not verify at sync time (order.sync audit row with
// approval_failed = true). The sales themselves always stand — this
// list is visibility, not a block list.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const flags = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `SELECT o.id, o.order_number, o.branch_id, b.name AS branch_name,
              o.trading_day, o.status, o.grand_total_paisa,
              o.price_variance_paisa, o.discount_name, o.created_at,
              EXISTS (
                SELECT 1 FROM audit_log a
                 WHERE a.tenant_id = o.tenant_id
                   AND a.action = 'order.sync'
                   AND a.entity_type = 'order'
                   AND a.entity_id = o.id::text
                   AND (a.details ->> 'approval_failed')::boolean IS TRUE
              ) AS approval_failed,
              EXISTS (
                SELECT 1 FROM audit_log a
                 WHERE a.tenant_id = o.tenant_id
                   AND a.action = 'order.sync'
                   AND a.entity_type = 'order'
                   AND a.entity_id = o.id::text
                   AND (a.details ->> 'variance_skipped')::boolean IS TRUE
              ) AS variance_skipped
         FROM orders o
         LEFT JOIN branches b ON b.id = o.branch_id
        WHERE o.synced_from_offline = true
          AND (
            o.price_variance_paisa <> 0
            OR EXISTS (
              SELECT 1 FROM audit_log a
               WHERE a.tenant_id = o.tenant_id
                 AND a.action = 'order.sync'
                 AND a.entity_type = 'order'
                 AND a.entity_id = o.id::text
                 AND (
                   (a.details ->> 'approval_failed')::boolean IS TRUE
                   OR (a.details ->> 'variance_skipped')::boolean IS TRUE
                 )
            )
          )
        ORDER BY o.created_at DESC
        LIMIT 200`,
    );
    return res.rows;
  });
  return NextResponse.json({ flags });
}
