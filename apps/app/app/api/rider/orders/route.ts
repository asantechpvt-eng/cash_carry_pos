import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireSession, unauthorized, requireFeature, requireRestaurantTenant } from "@/lib/api";
import { currentTradingDay } from "@/lib/delivery";

// GET /api/rider/orders — the signed-in rider's own work: active
// assignments (assigned / picked up) plus today's delivered ones.
// Voided / cancelled orders never appear here (audit fix, Oct 2026
// — Full Audit v2 HIGH-3: a voided order used to sit on the board
// with its full COD still due, because voiding left the assignment
// row `assigned` and the query filtered on assignment status only).
// Scoping is the enforcement: rows are filtered by
// rider_user_id = the session user, so a rider can never see another
// rider's orders through this endpoint (RLS already confines the tenant).
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const featureDenied = await requireFeature(session, "rider");
  if (featureDenied) return featureDenied;

  const data = await withTenant(session.tenantId, async (client) => {
    const today = await currentTradingDay(client);
    const res = await client.query(
      `SELECT a.id AS assignment_id, a.status AS assignment_status,
              a.assigned_at, a.picked_up_at, a.delivered_at,
              o.id AS order_id, o.order_number, o.branch_id,
              o.status AS order_status, o.grand_total_paisa,
              o.delivery_address, o.delivery_fee_paisa,
              o.delivery_lat, o.delivery_lng, o.trading_day,
              o.created_at,
              c.name AS customer_name, c.phone AS customer_phone,
              (SELECT count(*)::int FROM order_items oi
                WHERE oi.order_id = o.id AND oi.is_voided = false) AS line_count
         FROM delivery_assignments a
         JOIN orders o ON o.id = a.order_id
         LEFT JOIN customers c ON c.id = o.customer_id
        WHERE a.rider_user_id = $1
          AND o.status NOT IN ('voided', 'cancelled')
          AND (a.status IN ('assigned', 'picked_up')
               OR (a.status = 'delivered' AND o.trading_day = $2::date))
        ORDER BY CASE a.status WHEN 'picked_up' THEN 0 WHEN 'assigned' THEN 1 ELSE 2 END,
                 a.assigned_at`,
      [session.userId, today],
    );
    return res.rows.map((r) => ({
      ...r,
      // What the rider must collect at the door: the full bill while the
      // order is unpaid; 0 once the till has it (prepaid). Voided /
      // cancelled orders are filtered out of the rows above, so their
      // COD can never reach the board's totals — but the mapper zeroes
      // them too, so a future query change cannot resurrect a dead
      // order's COD (audit fix, Oct 2026 — Full Audit v2 HIGH-3).
      cod_due_paisa:
        r.order_status === "paid" ||
        r.order_status === "voided" ||
        r.order_status === "cancelled"
          ? 0
          : r.grand_total_paisa,
    }));
  });
  return NextResponse.json({ orders: data });
}
