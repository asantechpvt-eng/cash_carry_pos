// Core Reports (Phase 4, module M7) — pure read-models over the rows the
// till already wrote. NOTHING here recomputes a bill: every figure comes
// from the billing engine's stored snapshots on orders / order_items /
// order_payments / order_voids, so a report can never disagree with the
// till, the receipt or the drawer (Guarantee #2 — one engine, and the
// VINC failure mode "dashboard figures do not reconcile" is designed
// out, not tested around).
//
// Definitions (the ONLY definitions; every report below uses them):
//   Gross sales  = sum of grand_total_paisa over orders with status
//                  'paid'. A refunded order is NOT in gross sales — it
//                  appears in the refunds figure instead. Voided, open,
//                  held and REJECTED orders appear in no sales figure
//                  ('rejected', Phase 8, is the terminal state of a
//                  refused online order: it was never paid, never cooked,
//                  and — because every sales report below filters on
//                  status='paid' — it is excluded everywhere by the same
//                  one rule, not by per-report special cases).
//   Components   = subtotal / discount / service / tax are the orders'
//                  stored engine totals (discount_total_paisa is the
//                  combined line + order discount the till stored, so
//                  subtotal − discount + service + delivery + tax = gross on
//                  every row, by construction). Under tax-inclusive
//                  pricing (schema 014) the same columns carry net /
//                  extracted tax / gross, so the identity — and every
//                  figure here — holds unchanged.
//   Charge names = service figures are grouped by the names inside the
//                  orders' service_breakdown snapshots — i.e. the
//                  tenant's own configured charge names from Settings,
//                  never a second hardcoded label (Guarantee #5).
//   Tax groups   = grouped by rate from the orders' tax_breakdown
//                  snapshots, labelled with the tenant's tax profile
//                  name (the default profile's name when its rate
//                  matches, else a unique same-rate profile's).
//   Refunds      = order_voids rows with kind = 'refund' (amount is the
//                  refunded order's grand total; Phase 2 refunds are
//                  full-order). Per payment method, a refund is the
//                  refunded order's own payments handed back per method.
//   Trading day  = (created_at AT TIME ZONE 'Asia/Karachi')::date —
//                  the Karachi calendar date (midnight boundary;
//                  owner decision Oct 21, 2026, replacing the old
//                  04:00 rule). This is the identical expression the
//                  till uses to stamp orders.trading_day at creation
//                  (see TRADING_DAY_SQL in lib/orders-board.ts);
//                  reports derive it from created_at so the
//                  definition lives in exactly one formula instead
//                  of two copies that could drift.
//   Cash expected (a session) = opening float + cash payments applied
//                  on the session's PAID orders. Refunded orders have
//                  left 'paid', so their cash is out of the figure —
//                  precisely the Phase 2 close computation, which the
//                  Z-report reuses verbatim via sessionSummary() and,
//                  for closed sessions, the figures stored at close.

import type { PoolClient } from "pg";
import { isUuid } from "@/lib/api";
import { sessionSummary } from "@/lib/till";
import { TRADING_DAY_SQL } from "@/lib/orders-board";
import { ORDER_TYPES } from "@/lib/order-types";
import {
  ORDERS_REPORT_EXPORT_LIMIT,
  ordersPageOffset,
  parseOrdersPageParams,
  type OrdersReportPage,
} from "@/lib/reports-orders";

/** Trading-day expression for a timestamptz column/expression.
 *  Owner decision Oct 21, 2026: the trading day IS the Asia/Karachi
 *  calendar date (midnight boundary — "jo date, wohi din"); the old
 *  04:00 boundary was retired product-wide. */
export const tradingDayOf = (ts: string) =>
  `(${ts} AT TIME ZONE 'Asia/Karachi')::date`;

export interface ReportFilters {
  from: string | null;
  to: string | null;
  branchId: string | null;
  cashierId: string | null;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function parseReportFilters(
  q: URLSearchParams,
): { filters: ReportFilters } | { error: string } {
  const from = q.get("from");
  const to = q.get("to");
  const branchId = q.get("branchId");
  const cashierId = q.get("cashierId");
  for (const [label, v] of [["from", from], ["to", to]] as const) {
    if (v !== null && !DATE_RE.test(v)) {
      return { error: `${label} must be YYYY-MM-DD` };
    }
  }
  if (branchId !== null && !isUuid(branchId)) {
    return { error: "branchId is invalid" };
  }
  if (cashierId !== null && !isUuid(cashierId)) {
    return { error: "cashierId is invalid" };
  }
  return { filters: { from, to, branchId, cashierId } };
}

/** WHERE fragments for order-scoped reports (orders alias is always "o").
 *  With no explicit range, the scope is the current trading day — the
 *  same default as Order History. Exported for the Phase 8 reports
 *  (lib/reports-full.ts) so the filter definition lives in ONE place. */
export function orderWhere(f: ReportFilters): { clause: string; values: unknown[] } {
  const where: string[] = [];
  const values: unknown[] = [];
  const day = tradingDayOf("o.created_at");
  if (f.from) {
    values.push(f.from);
    where.push(`${day} >= $${values.length}::date`);
  }
  if (f.to) {
    values.push(f.to);
    where.push(`${day} <= $${values.length}::date`);
  }
  if (!f.from && !f.to) {
    where.push(`${day} = (${TRADING_DAY_SQL})`);
  }
  if (f.branchId) {
    values.push(f.branchId);
    where.push(`o.branch_id = $${values.length}`);
  }
  if (f.cashierId) {
    values.push(f.cashierId);
    where.push(`o.created_by = $${values.length}`);
  }
  return { clause: where.join(" AND "), values };
}

const int = (v: unknown): number => (typeof v === "number" ? v : Number(v ?? 0));

// ---------------------------------------------------------------------------
// Z-report — one till session, exactly as the drawer closed (or live).
// ---------------------------------------------------------------------------

export interface ZReport {
  session: {
    id: string;
    branch_id: string;
    branch_name: string | null;
    cashier_id: string;
    cashier_name: string | null;
    status: string;
    opened_at: string;
    closed_at: string | null;
    opening_float_paisa: number;
    expected_paisa: number | null; // stored at close; live when open
    blind_count_paisa: number | null;
    variance_paisa: number | null;
  };
  figures: {
    orders_paid: number;
    orders_open: number;
    orders_held: number;
    orders_voided: number;
    subtotal_paisa: number;
    discount_paisa: number;
    service_paisa: number;
    delivery_paisa: number;
    tax_paisa: number;
    gross_paisa: number;
    refunds_paisa: number;
    refunds_count: number;
    voids_count: number;
    cash_paisa: number;
    payments_by_method: { name: string; type: string; amount_paisa: number; payments: number }[];
    service_breakdown: { name: string; amount_paisa: number }[];
    tax_breakdown: {
      name: string | null;
      label: string;
      rate_percent: number;
      taxable_paisa: number;
      tax_paisa: number;
    }[];
  };
}

export async function zReport(
  client: PoolClient,
  sessionId: string,
): Promise<ZReport | null> {
  const res = await client.query(
    `SELECT s.*, b.name AS branch_name, u.full_name AS cashier_name
       FROM till_sessions s
       LEFT JOIN branches b ON b.id = s.branch_id
       LEFT JOIN users u ON u.id = s.opened_by
      WHERE s.id = $1`,
    [sessionId],
  );
  const row = res.rows[0];
  if (!row) return null;

  // The drawer's own arithmetic, shared with the close endpoint — for a
  // closed session these live figures equal the stored close figures by
  // construction (nothing about a closed session's orders can change:
  // refunds move orders OUT of 'paid' before close in practice, and the
  // stored expected/blind/variance below are what the Z prints).
  const summary = await sessionSummary(client, row);

  const totals = await client.query(
    `SELECT COALESCE(sum(subtotal_paisa), 0)::int AS subtotal,
            COALESCE(sum(discount_total_paisa), 0)::int AS discount,
            COALESCE(sum(service_total_paisa), 0)::int AS service,
            COALESCE(sum(delivery_fee_paisa), 0)::int AS delivery,
            COALESCE(sum(tax_total_paisa), 0)::int AS tax
       FROM orders
      WHERE till_session_id = $1 AND status = 'paid'`,
    [sessionId],
  );

  const serviceBreakdown = await client.query<{ name: string; amount: number }>(
    `SELECT e->>'name' AS name, sum((e->>'amount_paisa')::int)::int AS amount
       FROM orders o, jsonb_array_elements(o.service_breakdown) e
      WHERE o.till_session_id = $1 AND o.status = 'paid'
      GROUP BY 1 ORDER BY 2 DESC, 1`,
    [sessionId],
  );

  const taxRows = await client.query<{
    rate: string; taxable: number; tax: number;
  }>(
    `SELECT (e->>'rate_percent')::numeric AS rate,
            sum((e->>'taxable_paisa')::int)::int AS taxable,
            sum((e->>'tax_paisa')::int)::int AS tax
       FROM orders o, jsonb_array_elements(o.tax_breakdown) e
      WHERE o.till_session_id = $1 AND o.status = 'paid'
      GROUP BY (e->>'rate_percent')::numeric ORDER BY 1`,
    [sessionId],
  );
  // Label each rate with a tax profile name: the tenant's DEFAULT
  // profile when its rate matches (the normal case — one GST profile),
  // else the only profile carrying that rate. The figures themselves
  // never depend on this label.
  const profiles = await client.query<{
    name: string; rate_percent: string; is_default: boolean;
  }>("SELECT name, rate_percent::text AS rate_percent, is_default FROM tax_profiles");
  const namesByRate = new Map<string, string[]>();
  let defaultName: string | null = null;
  let defaultRate: number | null = null;
  for (const p of profiles.rows) {
    const key = String(Number(p.rate_percent));
    namesByRate.set(key, [...(namesByRate.get(key) ?? []), p.name]);
    if (p.is_default) {
      defaultName = p.name;
      defaultRate = Number(p.rate_percent);
    }
  }
  const taxBreakdown = taxRows.rows.map((r) => {
    const rate = Number(r.rate);
    const names = namesByRate.get(String(rate)) ?? [];
    const name =
      defaultRate === rate && defaultName
        ? defaultName
        : names.length === 1
          ? names[0]
          : null;
    return {
      name,
      label: name ? `${name} (${rate}%)` : `Tax @ ${rate}%`,
      rate_percent: rate,
      taxable_paisa: int(r.taxable),
      tax_paisa: int(r.tax),
    };
  });

  const voids = await client.query<{ n: number }>(
    `SELECT count(*)::int AS n
       FROM order_voids v JOIN orders o ON o.id = v.order_id
      WHERE o.till_session_id = $1 AND v.kind = 'void'`,
    [sessionId],
  );

  const closed = row.status === "closed";
  return {
    session: {
      id: row.id,
      branch_id: row.branch_id,
      branch_name: row.branch_name ?? null,
      cashier_id: row.opened_by,
      cashier_name: row.cashier_name ?? null,
      status: row.status,
      opened_at: row.opened_at,
      closed_at: row.closed_at,
      opening_float_paisa: row.opening_float_paisa,
      expected_paisa: closed ? row.expected_paisa : summary.expected_paisa,
      blind_count_paisa: row.blind_count_paisa,
      variance_paisa: row.variance_paisa,
    },
    figures: {
      orders_paid: summary.paid_orders,
      orders_open: summary.open_orders,
      orders_held: summary.held_orders,
      orders_voided: summary.voided_orders,
      subtotal_paisa: int(totals.rows[0]?.subtotal),
      discount_paisa: int(totals.rows[0]?.discount),
      service_paisa: int(totals.rows[0]?.service),
      delivery_paisa: int(totals.rows[0]?.delivery),
      tax_paisa: int(totals.rows[0]?.tax),
      gross_paisa: summary.gross_paisa,
      refunds_paisa: summary.refunds_paisa,
      refunds_count: summary.refunds,
      voids_count: int(voids.rows[0]?.n),
      cash_paisa: summary.cash_paisa,
      payments_by_method: summary.payments_by_method,
      service_breakdown: serviceBreakdown.rows.map((r) => ({
        name: r.name,
        amount_paisa: int(r.amount),
      })),
      tax_breakdown: taxBreakdown,
    },
  };
}

/** Sessions list for the Z-report picker (newest first). */
export async function listReportSessions(
  client: PoolClient,
  f: ReportFilters,
) {
  const where: string[] = [];
  const values: unknown[] = [];
  const day = tradingDayOf("s.opened_at");
  if (f.from) {
    values.push(f.from);
    where.push(`${day} >= $${values.length}::date`);
  }
  if (f.to) {
    values.push(f.to);
    where.push(`${day} <= $${values.length}::date`);
  }
  if (f.branchId) {
    values.push(f.branchId);
    where.push(`s.branch_id = $${values.length}`);
  }
  if (f.cashierId) {
    values.push(f.cashierId);
    where.push(`s.opened_by = $${values.length}`);
  }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const res = await client.query(
    `SELECT s.id, s.branch_id, b.name AS branch_name,
            s.opened_by AS cashier_id, u.full_name AS cashier_name,
            s.status, s.opened_at, s.closed_at, s.opening_float_paisa,
            s.expected_paisa, s.blind_count_paisa, s.variance_paisa,
            (SELECT count(*)::int FROM orders o WHERE o.till_session_id = s.id) AS orders_count
       FROM till_sessions s
       LEFT JOIN branches b ON b.id = s.branch_id
       LEFT JOIN users u ON u.id = s.opened_by
       ${clause}
      ORDER BY s.opened_at DESC
      LIMIT 200`,
    values,
  );
  return res.rows;
}

// ---------------------------------------------------------------------------
// Daily Sales — per trading day, with per-branch rows inside each day.
// ---------------------------------------------------------------------------

export interface DailyFigures {
  orders: number;
  subtotal_paisa: number;
  discount_paisa: number;
  service_paisa: number;
  delivery_paisa: number;
  tax_paisa: number;
  gross_paisa: number;
  refunds_paisa: number;
  refunds_count: number;
  net_paisa: number; // gross − refunds
  avg_bill_paisa: number; // gross / paid orders, rounded to the paisa
}

function dailyFigures(r: {
  orders: number; subtotal: number; discount: number; service: number;
  delivery?: number;
  tax: number; gross: number; refunds: number; refundsCount: number;
}): DailyFigures {
  return {
    orders: r.orders,
    subtotal_paisa: r.subtotal,
    discount_paisa: r.discount,
    service_paisa: r.service,
    delivery_paisa: r.delivery ?? 0,
    tax_paisa: r.tax,
    gross_paisa: r.gross,
    refunds_paisa: r.refunds,
    refunds_count: r.refundsCount,
    net_paisa: r.gross - r.refunds,
    avg_bill_paisa: r.orders > 0 ? Math.round(r.gross / r.orders) : 0,
  };
}

export async function dailySales(client: PoolClient, f: ReportFilters) {
  const { clause, values } = orderWhere(f);
  const day = tradingDayOf("o.created_at");
  const sales = await client.query(
    `SELECT ${day}::text AS trading_day, o.branch_id, b.name AS branch_name,
            count(*)::int AS orders,
            sum(o.subtotal_paisa)::int AS subtotal,
            sum(o.discount_total_paisa)::int AS discount,
            sum(o.service_total_paisa)::int AS service,
            sum(o.delivery_fee_paisa)::int AS delivery,
            sum(o.tax_total_paisa)::int AS tax,
            sum(o.grand_total_paisa)::int AS gross
       FROM orders o JOIN branches b ON b.id = o.branch_id
      WHERE o.status = 'paid' AND ${clause}
      GROUP BY 1, 2, 3 ORDER BY 1, 3`,
    values,
  );
  const refunds = await client.query(
    `SELECT ${day}::text AS trading_day, o.branch_id,
            count(*)::int AS n, sum(v.amount_paisa)::int AS total
       FROM order_voids v JOIN orders o ON o.id = v.order_id
      WHERE v.kind = 'refund' AND ${clause}
      GROUP BY 1, 2`,
    values,
  );
  const refundByKey = new Map<string, { n: number; total: number }>();
  for (const r of refunds.rows) {
    refundByKey.set(`${r.trading_day}|${r.branch_id}`, {
      n: int(r.n),
      total: int(r.total),
    });
  }

  // Phase 5 meta: how much of the day arrived via offline sync, and the
  // total price variance those sales carried (prices that moved while
  // tills were offline). Visibility only — the figures above already
  // include these orders at their sold totals.
  const offline = await client.query(
    `SELECT ${day}::text AS trading_day,
            count(*)::int AS n,
            COALESCE(sum(o.price_variance_paisa), 0)::int AS variance
       FROM orders o
      WHERE o.status = 'paid' AND o.synced_from_offline = true AND ${clause}
      GROUP BY 1`,
    values,
  );
  const offlineByDay = new Map<string, { orders: number; variance_paisa: number }>();
  for (const r of offline.rows) {
    offlineByDay.set(r.trading_day, { orders: int(r.n), variance_paisa: int(r.variance) });
  }

  const days = new Map<string, {
    trading_day: string;
    acc: Parameters<typeof dailyFigures>[0];
    branches: { branch_id: string; branch_name: string; figures: DailyFigures }[];
  }>();
  for (const r of sales.rows) {
    const rf = refundByKey.get(`${r.trading_day}|${r.branch_id}`) ?? { n: 0, total: 0 };
    const figures = dailyFigures({
      orders: int(r.orders), subtotal: int(r.subtotal), discount: int(r.discount),
      service: int(r.service), delivery: int(r.delivery), tax: int(r.tax), gross: int(r.gross),
      refunds: rf.total, refundsCount: rf.n,
    });
    let dayRow = days.get(r.trading_day);
    if (!dayRow) {
      dayRow = {
        trading_day: r.trading_day,
        acc: { orders: 0, subtotal: 0, discount: 0, service: 0, delivery: 0, tax: 0, gross: 0, refunds: 0, refundsCount: 0 },
        branches: [],
      };
      days.set(r.trading_day, dayRow);
    }
    dayRow.acc.orders += figures.orders;
    dayRow.acc.subtotal += figures.subtotal_paisa;
    dayRow.acc.discount += figures.discount_paisa;
    dayRow.acc.service += figures.service_paisa;
    dayRow.acc.delivery = (dayRow.acc.delivery ?? 0) + figures.delivery_paisa;
    dayRow.acc.tax += figures.tax_paisa;
    dayRow.acc.gross += figures.gross_paisa;
    dayRow.acc.refunds += figures.refunds_paisa;
    dayRow.acc.refundsCount += figures.refunds_count;
    dayRow.branches.push({
      branch_id: r.branch_id,
      branch_name: r.branch_name,
      figures,
    });
  }
  return {
    days: [...days.values()].map((d) => ({
      trading_day: d.trading_day,
      totals: dailyFigures(d.acc),
      offline: offlineByDay.get(d.trading_day) ?? { orders: 0, variance_paisa: 0 },
      branches: d.branches,
    })),
  };
}

/** Sales by order type over the filtered range (schema 024) — paid
 *  orders only, from the stored engine totals, with EVERY type
 *  present (zeros where a type sold nothing) so the strip on the
 *  Daily Sales tab always shows the full five. */
export async function salesByType(client: PoolClient, f: ReportFilters) {
  const { clause, values } = orderWhere(f);
  const res = await client.query<{ type: string; orders: number; gross: number }>(
    `SELECT o.type, count(*)::int AS orders,
            COALESCE(sum(o.grand_total_paisa), 0)::int AS gross
       FROM orders o
      WHERE o.status = 'paid' AND ${clause}
      GROUP BY o.type`,
    values,
  );
  const byType = new Map(res.rows.map((r) => [r.type, r]));
  return {
    byType: ORDER_TYPES.map((type) => ({
      type,
      orders: int(byType.get(type)?.orders),
      gross_paisa: int(byType.get(type)?.gross),
    })),
  };
}

// ---------------------------------------------------------------------------
// Payment Modes — what the money came in as. Amounts are order_payments
// .amount_paisa (the applied amounts, which sum to the bills' totals).
// ---------------------------------------------------------------------------

export async function paymentModes(client: PoolClient, f: ReportFilters) {
  const { clause, values } = orderWhere(f);
  const paid = await client.query(
    `SELECT p.method_name_snapshot AS name, p.method_type_snapshot AS type,
            count(*)::int AS payments, sum(p.amount_paisa)::int AS amount
       FROM order_payments p JOIN orders o ON o.id = p.order_id
      WHERE o.status = 'paid' AND ${clause}
      GROUP BY 1, 2 ORDER BY 4 DESC, 1`,
    values,
  );
  const refunded = await client.query(
    `SELECT p.method_name_snapshot AS name, p.method_type_snapshot AS type,
            sum(p.amount_paisa)::int AS amount
       FROM order_payments p JOIN orders o ON o.id = p.order_id
      WHERE o.status = 'refunded' AND ${clause}
      GROUP BY 1, 2`,
    values,
  );
  const refundByKey = new Map<string, number>();
  for (const r of refunded.rows) {
    refundByKey.set(`${r.name}|${r.type}`, int(r.amount));
  }
  const total = paid.rows.reduce((a, r) => a + int(r.amount), 0);
  const modes = paid.rows.map((r) => {
    const amount = int(r.amount);
    return {
      name: r.name,
      type: r.type,
      payments: int(r.payments),
      amount_paisa: amount,
      share_percent: total > 0 ? Math.round((amount * 10000) / total) / 100 : 0,
      refunds_paisa: refundByKey.get(`${r.name}|${r.type}`) ?? 0,
    };
  });
  // A method whose only activity in range was refunded orders still
  // shows its refunds, with zero current sales.
  for (const r of refunded.rows) {
    if (!modes.some((m) => m.name === r.name && m.type === r.type)) {
      modes.push({
        name: r.name,
        type: r.type,
        payments: 0,
        amount_paisa: 0,
        share_percent: 0,
        refunds_paisa: int(r.amount),
      });
    }
  }
  return {
    modes,
    total_paisa: total,
    refunds_total_paisa: modes.reduce((a, m) => a + m.refunds_paisa, 0),
  };
}

// ---------------------------------------------------------------------------
// Orders (per-order report) — one row per order in scope, EVERY status
// shown honestly (paid, open, held, voided, refunded, rejected), newest
// first, paginated. The row figures are the orders' stored totals; the
// payment label is the applied payments' method-name snapshots.
//
// Reconciliation is by construction, not by hope: the summary below
// aggregates the SAME stored columns over the SAME orderWhere scope
// with the SAME definitions as dailySales() / paymentModes() —
//   totals.paid_gross_paisa  = sum of grand_total_paisa over paid
//     orders = the Daily Sales gross summed over the same scope;
//   totals.by_method amounts = the applied order_payments sums over
//     paid orders = the Payment Modes rows over the same scope, and
//     they add up to totals.payments_total_paisa = paid_gross_paisa
//     (applied amounts sum to the bills' totals — see paymentModes).
// ---------------------------------------------------------------------------

export type { OrdersReportPage } from "@/lib/reports-orders";
export { ORDERS_REPORT_EXPORT_LIMIT } from "@/lib/reports-orders";

/** The Orders report's full query: the shared report filters plus the
 *  pagination params (lib/reports-orders.ts — pure, unit-tested). */
export function parseOrdersReportQuery(
  q: URLSearchParams,
): { filters: ReportFilters; page: OrdersReportPage } | { error: string } {
  const parsed = parseReportFilters(q);
  if ("error" in parsed) return parsed;
  return { filters: parsed.filters, page: parseOrdersPageParams(q) };
}

const ORDER_LIST_COLUMNS = `
  SELECT o.id, o.order_number, o.created_at,
         ${tradingDayOf("o.created_at")}::text AS trading_day,
         o.type, o.status, o.grand_total_paisa,
         dt.name AS table_name, c.name AS customer_name,
         COALESCE((SELECT sum(oi.qty)::int FROM order_items oi
                    WHERE oi.order_id = o.id), 0) AS items_count,
         (SELECT string_agg(DISTINCT p.method_name_snapshot, ' + ')
            FROM order_payments p WHERE p.order_id = o.id) AS payment_methods,
         u.full_name AS created_by_name
    FROM orders o
    LEFT JOIN dining_tables dt ON dt.id = o.table_id
    LEFT JOIN customers c ON c.id = o.customer_id
    LEFT JOIN users u ON u.id = o.created_by`;

function mapOrderListRow(r: Record<string, unknown>) {
  return {
    id: r.id as string,
    order_number: int(r.order_number),
    created_at: r.created_at as string,
    trading_day: r.trading_day as string,
    type: r.type as string,
    status: r.status as string,
    table_name: (r.table_name as string | null) ?? null,
    customer_name: (r.customer_name as string | null) ?? null,
    items_count: int(r.items_count),
    grand_total_paisa: int(r.grand_total_paisa),
    payment_methods: (r.payment_methods as string | null) ?? null,
    created_by_name: (r.created_by_name as string | null) ?? null,
  };
}

export async function ordersReport(
  client: PoolClient,
  f: ReportFilters,
  page: OrdersReportPage,
) {
  const { clause, values } = orderWhere(f);
  const offset = ordersPageOffset(page);
  const rows = await client.query(
    `${ORDER_LIST_COLUMNS}
      WHERE ${clause}
      ORDER BY o.created_at DESC, o.order_number DESC
      LIMIT ${page.pageSize} OFFSET ${offset}`,
    values,
  );

  const byStatus = await client.query(
    `SELECT o.status, count(*)::int AS n,
            COALESCE(sum(o.grand_total_paisa), 0)::int AS total
       FROM orders o
      WHERE ${clause}
      GROUP BY o.status`,
    values,
  );
  const statusRows = byStatus.rows.map((r) => ({
    status: r.status as string,
    orders: int(r.n),
    total_paisa: int(r.total),
  }));
  const totalCount = statusRows.reduce((a, s) => a + s.orders, 0);
  const paidRow = statusRows.find((s) => s.status === "paid");

  // The Payment Modes paid-side query, verbatim in shape: applied
  // amounts over paid orders, grouped by the stored method snapshots.
  const byMethod = await client.query(
    `SELECT p.method_name_snapshot AS name, p.method_type_snapshot AS type,
            count(*)::int AS payments, sum(p.amount_paisa)::int AS amount
       FROM order_payments p JOIN orders o ON o.id = p.order_id
      WHERE o.status = 'paid' AND ${clause}
      GROUP BY 1, 2 ORDER BY 4 DESC, 1`,
    values,
  );
  const methodRows = byMethod.rows.map((r) => ({
    name: r.name as string,
    type: r.type as string,
    payments: int(r.payments),
    amount_paisa: int(r.amount),
  }));

  return {
    orders: rows.rows.map(mapOrderListRow),
    page: page.page,
    page_size: page.pageSize,
    total_count: totalCount,
    totals: {
      orders: totalCount,
      by_status: statusRows,
      paid_orders: paidRow?.orders ?? 0,
      paid_gross_paisa: paidRow?.total_paisa ?? 0,
      by_method: methodRows,
      payments_total_paisa: methodRows.reduce((a, m) => a + m.amount_paisa, 0),
    },
  };
}

/** The full filtered scope for the CSV export (same rows, same order,
 *  capped at ORDERS_REPORT_EXPORT_LIMIT — the caller reports the cap
 *  honestly via `truncated`). */
export async function ordersReportExportRows(client: PoolClient, f: ReportFilters) {
  const { clause, values } = orderWhere(f);
  const rows = await client.query(
    `${ORDER_LIST_COLUMNS}
      WHERE ${clause}
      ORDER BY o.created_at DESC, o.order_number DESC
      LIMIT ${ORDERS_REPORT_EXPORT_LIMIT + 1}`,
    values,
  );
  const truncated = rows.rows.length > ORDERS_REPORT_EXPORT_LIMIT;
  return {
    orders: rows.rows.slice(0, ORDERS_REPORT_EXPORT_LIMIT).map(mapOrderListRow),
    truncated,
  };
}

// ---------------------------------------------------------------------------
// Items Sold — quantities and amounts per sold line. A line's identity is
// its snapshot (name + variant), so later menu edits never rewrite the
// report. "gross" is qty × the stored unit price (before line discount) —
// summed over paid orders it equals the orders' subtotal figure exactly.
// ---------------------------------------------------------------------------

export async function itemsSold(client: PoolClient, f: ReportFilters) {
  const { clause, values } = orderWhere(f);
  const rows = await client.query(
    `SELECT oi.item_id, oi.deal_id,
            oi.name_snapshot AS name,
            oi.variant_name_snapshot AS variant_name,
            CASE WHEN oi.deal_id IS NOT NULL THEN 'Deals'
                 WHEN mc.name IS NULL THEN 'Uncategorized'
                 ELSE mc.name END AS category,
            sum(oi.qty)::int AS qty,
            sum(oi.unit_price_paisa * oi.qty)::int AS gross,
            sum(oi.line_discount_paisa)::int AS line_discount,
            sum(oi.line_total_paisa)::int AS net
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       LEFT JOIN menu_items mi ON mi.id = oi.item_id
       LEFT JOIN menu_categories mc ON mc.id = mi.category_id
      WHERE o.status = 'paid' AND oi.is_voided = false AND ${clause}
      GROUP BY 1, 2, 3, 4, 5
      ORDER BY 7 DESC, 3`,
    values,
  );
  const totalGross = rows.rows.reduce((a, r) => a + int(r.gross), 0);
  const items = rows.rows.map((r) => ({
    item_id: r.item_id,
    deal_id: r.deal_id,
    name: r.name,
    variant_name: r.variant_name,
    identity: r.variant_name ? `${r.name} (${r.variant_name})` : r.name,
    category: r.category,
    qty: int(r.qty),
    gross_paisa: int(r.gross),
    line_discount_paisa: int(r.line_discount),
    net_paisa: int(r.net),
    share_percent:
      totalGross > 0 ? Math.round((int(r.gross) * 10000) / totalGross) / 100 : 0,
  }));
  const catMap = new Map<string, { category: string; qty: number; gross_paisa: number }>();
  for (const it of items) {
    const c = catMap.get(it.category) ?? { category: it.category, qty: 0, gross_paisa: 0 };
    c.qty += it.qty;
    c.gross_paisa += it.gross_paisa;
    catMap.set(it.category, c);
  }
  return {
    items,
    categories: [...catMap.values()].sort((a, b) => b.gross_paisa - a.gross_paisa),
    total_qty: items.reduce((a, i) => a + i.qty, 0),
    total_gross_paisa: totalGross,
  };
}

// ---------------------------------------------------------------------------
// Sales by Cashier — the person who CREATED the order owns its figures
// (orders.created_by). Refunds counted here are refunds of that cashier's
// orders; sessions are the drawers they opened in range.
// ---------------------------------------------------------------------------

export async function salesByCashier(client: PoolClient, f: ReportFilters) {
  const { clause, values } = orderWhere(f);
  const sales = await client.query(
    `SELECT o.created_by AS user_id, u.full_name AS name,
            count(*)::int AS orders, sum(o.grand_total_paisa)::int AS gross
       FROM orders o JOIN users u ON u.id = o.created_by
      WHERE o.status = 'paid' AND ${clause}
      GROUP BY 1, 2 ORDER BY 3 DESC, 2`,
    values,
  );
  const refunds = await client.query(
    `SELECT o.created_by AS user_id, count(*)::int AS n
       FROM order_voids v JOIN orders o ON o.id = v.order_id
      WHERE v.kind = 'refund' AND ${clause}
      GROUP BY 1`,
    values,
  );
  const refundByUser = new Map<string, number>(
    refunds.rows.map((r) => [r.user_id, int(r.n)]),
  );

  // Sessions opened in range (same trading-day definition, on opened_at).
  const sWhere: string[] = [];
  const sValues: unknown[] = [];
  const sDay = tradingDayOf("s.opened_at");
  if (f.from) {
    sValues.push(f.from);
    sWhere.push(`${sDay} >= $${sValues.length}::date`);
  }
  if (f.to) {
    sValues.push(f.to);
    sWhere.push(`${sDay} <= $${sValues.length}::date`);
  }
  if (!f.from && !f.to) sWhere.push(`${sDay} = (${TRADING_DAY_SQL})`);
  if (f.branchId) {
    sValues.push(f.branchId);
    sWhere.push(`s.branch_id = $${sValues.length}`);
  }
  if (f.cashierId) {
    sValues.push(f.cashierId);
    sWhere.push(`s.opened_by = $${sValues.length}`);
  }
  const sessions = await client.query(
    `SELECT s.opened_by AS user_id, count(*)::int AS n
       FROM till_sessions s
      WHERE ${sWhere.join(" AND ")}
      GROUP BY 1`,
    sValues,
  );
  const sessionsByUser = new Map<string, number>(
    sessions.rows.map((r) => [r.user_id, int(r.n)]),
  );

  return {
    cashiers: sales.rows.map((r) => ({
      user_id: r.user_id,
      name: r.name,
      sessions: sessionsByUser.get(r.user_id) ?? 0,
      orders: int(r.orders),
      gross_paisa: int(r.gross),
      avg_bill_paisa: int(r.orders) > 0 ? Math.round(int(r.gross) / int(r.orders)) : 0,
      refunds_count: refundByUser.get(r.user_id) ?? 0,
    })),
  };
}
