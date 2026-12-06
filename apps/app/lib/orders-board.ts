// Shared queries for the Live Orders board + Order History (M6).
// Totals ALWAYS come from the orders table — i.e. from the billing
// engine's stored snapshots — never recomputed here (Guarantee #2).
import type { PoolClient } from "pg";
import { rollupKitchenState } from "@/lib/kot";
import {
  composeLineName,
  formatItemsSummary,
  HISTORY_ITEMS_PREVIEW,
  type HistoryLinePreview,
} from "@/lib/order-history";

export const TRADING_DAY_SQL =
  "(now() AT TIME ZONE 'Asia/Karachi')::date";

export interface BoardOrder {
  [key: string]: unknown;
  kitchen: { state: string; acknowledged: boolean; tickets: unknown[] };
  delivery: {
    assignment_id: string;
    rider_user_id: string;
    status: string;
    assigned_at: string;
    picked_up_at: string | null;
    delivered_at: string | null;
  } | null;
}

/** Orders of one trading day with customer, rider, table and the
 *  kitchen rollup (state + acknowledgement) the board renders. */
export async function fetchBoardOrders(
  client: PoolClient,
  branchId: string | null,
  tradingDay: string | null,
): Promise<BoardOrder[]> {
  const day = tradingDay
    ? await client.query<{ d: string }>("SELECT $1::date::text AS d", [tradingDay]).then((r) => r.rows[0].d)
    : (await client.query<{ d: string }>(`SELECT (${TRADING_DAY_SQL})::text AS d`)).rows[0].d;

  const orders = await client.query(
    `SELECT o.id, o.branch_id, o.order_number, o.token_no, o.trading_day, o.type,
            o.status, o.source, o.online_status, o.online_reject_reason,
            o.online_note,
            o.staff_self_by, o.staff_self_name, o.self_status,
            o.subtotal_paisa, o.discount_total_paisa,
            o.service_total_paisa, o.tax_total_paisa, o.grand_total_paisa,
            o.discount_name, o.table_id, dt.name AS table_name,
            o.customer_id, c.name AS customer_name, c.phone AS customer_phone,
            o.rider_user_id, u.full_name AS rider_name,
            o.synced_from_offline, o.price_variance_paisa,
            o.bill_requested, o.bill_requested_at,
            o.delivery_fee_paisa, o.delivery_address,
            o.delivery_lat, o.delivery_lng,
            o.guests, o.order_context,
            hu.full_name AS handled_by_name,
            wu.full_name AS context_waiter_name,
            COALESCE(wu.full_name,
                     CASE WHEN lower(cr.name) = 'waiter' THEN cu.full_name ELSE NULL END
            ) AS waiter_name,
            cu.full_name AS created_by_name,
            cr.name AS created_by_role,
            o.fbr_invoice_no, o.fbr_status, o.fbr_error,
            o.created_by, o.paid_at, o.created_at, o.updated_at
       FROM orders o
       LEFT JOIN dining_tables dt ON dt.id = o.table_id
       LEFT JOIN customers c ON c.id = o.customer_id
       LEFT JOIN users u ON u.id = o.rider_user_id
       LEFT JOIN users hu ON hu.id = CASE
             WHEN o.order_context->>'handled_by_user_id' ~ '^[0-9a-fA-F-]{36}$'
             THEN (o.order_context->>'handled_by_user_id')::uuid END
       LEFT JOIN users wu ON wu.id = CASE
             WHEN o.order_context->>'waiter_user_id' ~ '^[0-9a-fA-F-]{36}$'
             THEN (o.order_context->>'waiter_user_id')::uuid END
       LEFT JOIN users cu ON cu.id = o.created_by
       LEFT JOIN roles cr ON cr.id = cu.role_id
      WHERE o.trading_day = $1::date
        ${branchId ? "AND o.branch_id = $2" : ""}
      ORDER BY o.created_at DESC`,
    branchId ? [day, branchId] : [day],
  );
  if (orders.rows.length === 0) return [];

  // Phase 6: the current delivery assignment per order (latest wins),
  // so the board shows the dispatch state next to the kitchen state.
  const deliveryIds = orders.rows.filter((o) => o.type === "delivery").map((o) => o.id);
  const deliveryByOrder = new Map<string, unknown>();
  if (deliveryIds.length > 0) {
    const assignments = await client.query(
      `SELECT DISTINCT ON (a.order_id)
              a.id, a.order_id, a.rider_user_id, a.status,
              a.assigned_at, a.picked_up_at, a.delivered_at
         FROM delivery_assignments a
        WHERE a.order_id = ANY($1)
        ORDER BY a.order_id, a.created_at DESC`,
      [deliveryIds],
    );
    for (const a of assignments.rows) {
      deliveryByOrder.set(a.order_id, {
        assignment_id: a.id,
        rider_user_id: a.rider_user_id,
        status: a.status,
        assigned_at: a.assigned_at,
        picked_up_at: a.picked_up_at,
        delivered_at: a.delivered_at,
      });
    }
  }

  const tickets = await client.query(
    `SELECT t.id, t.order_id, t.station_id, s.name AS station_name,
            t.kot_round, t.status, t.acknowledged_at, t.acknowledged_by,
            t.created_at
       FROM kot_tickets t
       JOIN kitchen_stations s ON s.id = t.station_id
      WHERE t.order_id = ANY($1)
      ORDER BY t.kot_round, t.created_at`,
    [orders.rows.map((o) => o.id)],
  );
  const byOrder = new Map<string, typeof tickets.rows>();
  for (const t of tickets.rows) {
    const list = byOrder.get(t.order_id) ?? [];
    list.push(t);
    byOrder.set(t.order_id, list);
  }
  return orders.rows.map((o) => {
    const ts = byOrder.get(o.id) ?? [];
    const roll = rollupKitchenState(ts);
    return {
      ...o,
      kitchen: { state: roll.state, acknowledged: roll.acknowledged, tickets: ts },
      delivery: deliveryByOrder.get(o.id) ?? null,
    } as BoardOrder;
  });
}

export interface OrderLineSummary {
  lines: HistoryLinePreview[];
  lineCount: number;
  /** formatItemsSummary(lines, lineCount) — "" when lineCount is 0. */
  summary: string;
}

/** Orders → History enrichment: ONE aggregated read for a whole page
 *  of orders (never a query per order). Per order it returns the
 *  first HISTORY_ITEMS_PREVIEW lines — in the detail's own order
 *  (sort_order, then created_at), names composed with their variant
 *  — plus the total line count, so the list can say "+N more".
 *  Voided lines are excluded: they were taken off the bill, so they
 *  are not part of what the order contained. Orders with no live
 *  lines are simply absent from the map. */
export async function fetchOrderLineSummaries(
  client: PoolClient,
  orderIds: string[],
): Promise<Map<string, OrderLineSummary>> {
  const out = new Map<string, OrderLineSummary>();
  if (orderIds.length === 0) return out;
  const res = await client.query(
    `SELECT oi.order_id,
            count(*)::int AS line_count,
            (array_agg(oi.name_snapshot ORDER BY oi.sort_order, oi.created_at))[1:${HISTORY_ITEMS_PREVIEW}] AS names,
            (array_agg(oi.variant_name_snapshot ORDER BY oi.sort_order, oi.created_at))[1:${HISTORY_ITEMS_PREVIEW}] AS variant_names,
            (array_agg(oi.qty ORDER BY oi.sort_order, oi.created_at))[1:${HISTORY_ITEMS_PREVIEW}] AS qtys
       FROM order_items oi
      WHERE oi.order_id = ANY($1) AND NOT oi.is_voided
      GROUP BY oi.order_id`,
    [orderIds],
  );
  for (const r of res.rows) {
    const names = (r.names ?? []) as string[];
    const variants = (r.variant_names ?? []) as (string | null)[];
    const qtys = (r.qtys ?? []) as number[];
    const lines: HistoryLinePreview[] = names.map((n, i) => ({
      name: composeLineName(n, variants[i] ?? null),
      qty: qtys[i] ?? 0,
    }));
    const lineCount = r.line_count as number;
    out.set(r.order_id as string, {
      lines,
      lineCount,
      summary: formatItemsSummary(lines, lineCount),
    });
  }
  return out;
}

/** Rupees for CSV export, from integer paisa with integer math only —
 *  the exported figure is the engine figure, digit for digit. */
export function paisaToRupees(p: number): string {
  const sign = p < 0 ? "-" : "";
  const abs = Math.abs(p);
  return `${sign}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

export function csvEscape(value: unknown): string {
  const s = value === null || value === undefined ? "" : String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
