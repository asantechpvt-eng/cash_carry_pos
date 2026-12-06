// Server-side rider work view (051) — assembles a rider's days for
// a month from the CANONICAL delivery math only:
//   - a settled day shows its immutable rider_settlements snapshot
//     (history — never recomputed);
//   - an unsettled day shows live computeRiderDay figures.
// Days come from the (branch, trading_day) pairs where the rider
// actually delivered. Callers own the permission gate
// (lib/rider-work.ts canViewRiderWork).
import type { PoolClient } from "pg";
import { computeRiderDay, currentTradingDay, getSettlement } from "./delivery.ts";
import { summarizeRiderDays, type RiderWorkDay } from "./rider-work.ts";

export interface RiderWorkView {
  month: string;
  today: string;
  days: RiderWorkDay[];
  summary: ReturnType<typeof summarizeRiderDays>;
  today_summary: ReturnType<typeof summarizeRiderDays>;
}

export async function getRiderWork(
  client: PoolClient,
  riderUserId: string,
  month: string,
): Promise<RiderWorkView> {
  const pairs = await client.query<{ branch_id: string; branch_name: string | null; d: string }>(
    `SELECT DISTINCT o.branch_id, b.name AS branch_name, o.trading_day::text AS d
       FROM delivery_assignments a
       JOIN orders o ON o.id = a.order_id
       LEFT JOIN branches b ON b.id = o.branch_id
      WHERE a.rider_user_id = $1 AND a.status = 'delivered'
        AND o.trading_day >= ($2 || '-01')::date
        AND o.trading_day <  (($2 || '-01')::date + interval '1 month')
      ORDER BY d DESC`,
    [riderUserId, month],
  );

  const days: RiderWorkDay[] = [];
  for (const p of pairs.rows) {
    const settlement = await getSettlement(client, p.branch_id, riderUserId, p.d);
    if (settlement) {
      days.push({
        trading_day: p.d,
        branch_name: p.branch_name,
        delivered_count: Number(settlement.delivered_count),
        cod_cash_paisa: Number(settlement.cod_cash_paisa),
        fees_earned_paisa: Number(settlement.fees_earned_paisa),
        net_payable_paisa: Number(settlement.net_payable_paisa),
        settled: true,
      });
    } else {
      const f = await computeRiderDay(client, p.branch_id, riderUserId, p.d);
      days.push({
        trading_day: p.d,
        branch_name: p.branch_name,
        delivered_count: f.delivered_count,
        cod_cash_paisa: f.cod_cash_paisa,
        fees_earned_paisa: f.fees_earned_paisa,
        net_payable_paisa: f.net_payable_paisa,
        settled: false,
      });
    }
  }

  const today = await currentTradingDay(client);
  return {
    month,
    today,
    days,
    summary: summarizeRiderDays(days),
    today_summary: summarizeRiderDays(days.filter((d) => d.trading_day === today)),
  };
}
