// Karigar performance store (166, Phase 3 People/Shop) — one SQL
// aggregation over bakery_production_orders (159), grouped by the
// person who made it (produced_by).
//
// Who appears: every karigar (role name "karigar") — even with zero
// completed orders in the period, so an idle karigar is visible —
// plus anyone else who produced an order (e.g. the owner stepping
// in). Completed counts use completed_at (the period covers when
// the work finished); in-progress counts what is open right now.
//
// The caller passes the tenant-scoped client (withTenant); RLS
// scopes every row to the tenant.

import type { PoolClient } from "pg";
import { toQty, type KarigarPerformanceRow } from "./karigar-performance.ts";

export async function fetchKarigarPerformance(
  client: PoolClient,
  from: string,
  toExclusive: string,
): Promise<KarigarPerformanceRow[]> {
  const res = await client.query(
    `SELECT u.id,
            u.full_name,
            COALESCE(SUM(CASE WHEN o.status = 'completed'
                               AND o.completed_at >= $1::date
                               AND o.completed_at < $2::date
                              THEN 1 ELSE 0 END), 0)::int AS completed_orders,
            COALESCE(SUM(CASE WHEN o.status = 'completed'
                               AND o.completed_at >= $1::date
                               AND o.completed_at < $2::date
                              THEN o.actual_yield_qty ELSE 0 END), 0) AS units_produced,
            COALESCE(SUM(CASE WHEN o.status = 'completed'
                               AND o.completed_at >= $1::date
                               AND o.completed_at < $2::date
                              THEN o.wastage_qty ELSE 0 END), 0) AS units_wasted,
            COALESCE(SUM(CASE WHEN o.status = 'in_progress' THEN 1 ELSE 0 END), 0)::int AS in_progress_orders
       FROM users u
       LEFT JOIN bakery_production_orders o ON o.produced_by = u.id
      WHERE EXISTS (SELECT 1 FROM roles r WHERE r.id = u.role_id AND r.name = 'karigar')
         OR EXISTS (SELECT 1 FROM bakery_production_orders p WHERE p.produced_by = u.id)
      GROUP BY u.id, u.full_name
      ORDER BY completed_orders DESC, units_produced DESC, u.full_name`,
    [from, toExclusive],
  );
  return res.rows.map((r) => ({
    userId: r.id as string,
    name: (r.full_name as string) ?? "",
    completedOrders: Number(r.completed_orders ?? 0),
    unitsProduced: toQty(r.units_produced),
    unitsWasted: toQty(r.units_wasted),
    inProgressOrders: Number(r.in_progress_orders ?? 0),
  }));
}
