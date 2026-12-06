// Platform performance stats (owner decision, 12 Oct 2026) — the
// platform console shows every restaurant's sales and earnings in
// full. These figures are computed with the EXACT canonical
// definitions the restaurant's own Reports use: this module calls
// lib/reports.ts dailySales() / itemsSold() inside the tenant's RLS
// context (withTenant) and only aggregates the returned day rows —
// it defines no sales math of its own, so a platform figure can
// never disagree with the restaurant's own Daily Sales / Items Sold
// reports for the same period.
//
// Periods:
//   today     = the current trading day (the Karachi calendar date), the
//               dailySales default scope.
//   month     = trading days from the 1st of the current
//               Asia/Karachi calendar month through today.
//   all-time  = every trading day on record.
//   last 14   = per-trading-day net sales, oldest → newest, zero-
//               filled for days with no sales.
//   top items = last 30 trading days, itemsSold lines aggregated by
//               item name (variants roll up into their base item).

import type { PoolClient } from "pg";
import { dailySales, itemsSold, type ReportFilters } from "@/lib/reports";
import { TRADING_DAY_SQL } from "@/lib/orders-board";

export interface PeriodFigures {
  orders: number;
  gross_paisa: number;
  refunds_paisa: number;
  net_paisa: number; // gross − refunds, the dailySales definition
  avg_ticket_paisa: number; // gross / paid orders (dailyFigures rule)
}

export interface DayPoint {
  day: string; // YYYY-MM-DD (trading day)
  orders: number;
  gross_paisa: number;
  net_paisa: number;
}

export interface TopItem {
  name: string;
  qty: number;
  net_paisa: number;
}

export interface TenantStats {
  today: PeriodFigures;
  month: PeriodFigures;
  all_time: PeriodFigures;
  last_14_days: DayPoint[];
  top_items_30d: TopItem[];
  last_order_at: string | null;
  menu_items: number;
  customers: number;
}

interface Bounds {
  today: string;
  monthFrom: string;
  from14: string;
  from30: string;
}

/** All period bounds in one round-trip, computed in SQL so the
 *  Asia/Karachi calendar and the trading-day (= calendar-day)
 *  boundary are the database's own — never re-derived in JS. */
async function bounds(client: PoolClient): Promise<Bounds> {
  const res = await client.query<{
    today: string; month_from: string; from14: string; from30: string;
  }>(
    `SELECT (${TRADING_DAY_SQL})::text AS today,
            LEAST(
              date_trunc('month', (now() AT TIME ZONE 'Asia/Karachi'))::date,
              (${TRADING_DAY_SQL})
            )::text AS month_from,
            ((${TRADING_DAY_SQL}) - 13)::text AS from14,
            ((${TRADING_DAY_SQL}) - 29)::text AS from30`,
  );
  const r = res.rows[0];
  return { today: r.today, monthFrom: r.month_from, from14: r.from14, from30: r.from30 };
}

const filters = (from: string | null, to: string | null): ReportFilters => ({
  from,
  to,
  branchId: null,
  cashierId: null,
});

/** Sum dailySales day rows into one period, reapplying the canonical
 *  dailyFigures derivations (net = gross − refunds; average ticket =
 *  gross / orders) to the summed components. */
function sumDays(
  days: { totals: { orders: number; gross_paisa: number; refunds_paisa: number } }[],
): PeriodFigures {
  let orders = 0;
  let gross = 0;
  let refunds = 0;
  for (const d of days) {
    orders += d.totals.orders;
    gross += d.totals.gross_paisa;
    refunds += d.totals.refunds_paisa;
  }
  return {
    orders,
    gross_paisa: gross,
    refunds_paisa: refunds,
    net_paisa: gross - refunds,
    avg_ticket_paisa: orders > 0 ? Math.round(gross / orders) : 0,
  };
}

/** Shift a YYYY-MM-DD date by whole days (pure calendar math, UTC). */
function shiftDay(iso: string, delta: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

/** Today + this-month figures only — the Overview earnings table
 *  and platform totals. Two dailySales calls, nothing else. */
export async function tenantPeriodStats(
  client: PoolClient,
): Promise<{ today: PeriodFigures; month: PeriodFigures }> {
  const b = await bounds(client);
  const [todayRes, monthRes] = await Promise.all([
    dailySales(client, filters(null, null)),
    dailySales(client, filters(b.monthFrom, b.today)),
  ]);
  return { today: sumDays(todayRes.days), month: sumDays(monthRes.days) };
}

/** The full per-tenant Performance payload for the detail page. */
export async function tenantFullStats(client: PoolClient): Promise<TenantStats> {
  const b = await bounds(client);
  const [todayRes, monthRes, allRes, daysRes, itemsRes, misc] =
    await Promise.all([
      dailySales(client, filters(null, null)),
      dailySales(client, filters(b.monthFrom, b.today)),
      dailySales(client, filters("2000-01-01", "2999-12-31")),
      dailySales(client, filters(b.from14, b.today)),
      itemsSold(client, filters(b.from30, b.today)),
      client.query<{ last_order_at: string | Date | null; menu_items: number; customers: number }>(
        `SELECT (SELECT max(created_at) FROM orders WHERE status = 'paid') AS last_order_at,
                (SELECT count(*)::int FROM menu_items) AS menu_items,
                (SELECT count(*)::int FROM customers) AS customers`,
      ),
    ]);

  const byDay = new Map(daysRes.days.map((d) => [d.trading_day, d.totals]));
  const last14: DayPoint[] = [];
  for (let i = 13; i >= 0; i--) {
    const day = shiftDay(b.today, -i);
    const t = byDay.get(day);
    last14.push({
      day,
      orders: t?.orders ?? 0,
      gross_paisa: t?.gross_paisa ?? 0,
      net_paisa: t?.net_paisa ?? 0,
    });
  }

  // itemsSold rows are per name+variant identity; the platform top-5
  // rolls variants up into their base item name.
  const byName = new Map<string, TopItem>();
  for (const it of itemsRes.items) {
    const cur = byName.get(it.name) ?? { name: it.name, qty: 0, net_paisa: 0 };
    cur.qty += it.qty;
    cur.net_paisa += it.net_paisa;
    byName.set(it.name, cur);
  }
  const topItems = [...byName.values()]
    .sort((a, z) => z.net_paisa - a.net_paisa || z.qty - a.qty)
    .slice(0, 5);

  const m = misc.rows[0];
  return {
    today: sumDays(todayRes.days),
    month: sumDays(monthRes.days),
    all_time: sumDays(allRes.days),
    last_14_days: last14,
    top_items_30d: topItems,
    last_order_at: m?.last_order_at
      ? new Date(m.last_order_at).toISOString()
      : null,
    menu_items: m?.menu_items ?? 0,
    customers: m?.customers ?? 0,
  };
}
