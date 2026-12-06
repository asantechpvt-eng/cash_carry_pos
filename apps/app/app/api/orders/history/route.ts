import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireRole, badRequest, isUuid, requireSession, unauthorized, requireRestaurantTenant } from "@/lib/api";
import { fetchOrderLineSummaries } from "@/lib/orders-board";
import { ORDER_TYPES } from "@/lib/order-types";

const STATUSES = ["open", "held", "paid", "voided", "refunded", "rejected"];

// GET /api/orders/history?from=&to=&status=&type=&branchId=&limit=
// Past orders by trading day with a totals summary. `from`/`to` are
// trading days (YYYY-MM-DD, PKT); default = today only.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const denied = await requireRole(session, ["owner", "supervisor", "cashier"]);
  if (denied) return denied;
  const q = new URL(req.url).searchParams;
  const from = q.get("from");
  const to = q.get("to");
  const status = q.get("status");
  const type = q.get("type");
  const branchId = q.get("branchId");
  for (const [label, v] of [["from", from], ["to", to]] as const) {
    if (v !== null && !/^\d{4}-\d{2}-\d{2}$/.test(v)) {
      return badRequest(`${label} must be YYYY-MM-DD`);
    }
  }
  if (status !== null && !STATUSES.includes(status)) {
    return badRequest(`status must be one of: ${STATUSES.join(", ")}`);
  }
  if (type !== null && !(ORDER_TYPES as readonly string[]).includes(type)) {
    return badRequest(`type must be one of: ${ORDER_TYPES.join(", ")}`);
  }
  if (branchId !== null && !isUuid(branchId)) return badRequest("branchId is invalid");
  const limitRaw = Number(q.get("limit") ?? 200);
  const limit = Number.isInteger(limitRaw) ? Math.min(Math.max(limitRaw, 1), 1000) : 200;

  const data = await withTenant(session.tenantId, async (client) => {
    const where: string[] = [];
    const values: unknown[] = [];
    if (from) { values.push(from); where.push(`o.trading_day >= $${values.length}::date`); }
    if (to) { values.push(to); where.push(`o.trading_day <= $${values.length}::date`); }
    if (!from && !to) {
      where.push("o.trading_day = (now() AT TIME ZONE 'Asia/Karachi')::date");
    }
    if (status) { values.push(status); where.push(`o.status = $${values.length}`); }
    if (type) { values.push(type); where.push(`o.type = $${values.length}`); }
    if (branchId) { values.push(branchId); where.push(`o.branch_id = $${values.length}`); }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const ordersRes = await client.query(
      `SELECT o.id, o.branch_id, o.order_number, o.trading_day, o.type,
              o.status, o.subtotal_paisa, o.discount_total_paisa,
              o.service_total_paisa, o.tax_total_paisa, o.grand_total_paisa,
              o.discount_name, dt.name AS table_name,
              c.name AS customer_name, c.phone AS customer_phone,
              o.guests, o.order_context, o.rider_user_id,
              o.created_by, cu.full_name AS created_by_name,
              o.paid_at, o.created_at
         FROM orders o
         LEFT JOIN dining_tables dt ON dt.id = o.table_id
         LEFT JOIN customers c ON c.id = o.customer_id
         LEFT JOIN users cu ON cu.id = o.created_by
         ${clause}
        ORDER BY o.trading_day DESC, o.order_number DESC
        LIMIT ${limit}`,
      values,
    );
    // At-a-glance enrichment for the list: who made the bill rides
    // the join above (created_by_name — the order's creator, the
    // same person the detail view shows as "Created by"); what was
    // in the order comes from ONE aggregated line read for the
    // whole page, never a query per order. The till-picked waiter
    // (order_context.waiter_user_id) and rider (orders.rider_user_id)
    // resolve the same way — one users read for the page — so the
    // History "Handled by" cell can name them under the creator.
    const staffIds = new Set<string>();
    for (const o of ordersRes.rows) {
      const ctx = (o.order_context ?? null) as { waiter_user_id?: string } | null;
      if (ctx?.waiter_user_id) staffIds.add(ctx.waiter_user_id);
      if (o.rider_user_id) staffIds.add(o.rider_user_id as string);
    }
    let staffNames = new Map<string, string>();
    if (staffIds.size > 0) {
      const names = await client.query<{ id: string; full_name: string }>(
        "SELECT id, full_name FROM users WHERE id = ANY($1)",
        [[...staffIds]],
      );
      staffNames = new Map(names.rows.map((r) => [r.id, r.full_name]));
    }
    const lineSummaries = await fetchOrderLineSummaries(
      client,
      ordersRes.rows.map((o) => o.id as string),
    );
    const orders = ordersRes.rows.map((o) => {
      const ctx = (o.order_context ?? null) as { waiter_user_id?: string } | null;
      return {
        ...o,
        items_summary: lineSummaries.get(o.id as string)?.summary ?? "",
        context_waiter_name: ctx?.waiter_user_id ? (staffNames.get(ctx.waiter_user_id) ?? null) : null,
        rider_name: o.rider_user_id ? (staffNames.get(o.rider_user_id as string) ?? null) : null,
      };
    });
    const summary = await client.query(
      `SELECT count(*)::int AS orders,
              COALESCE(sum(o.subtotal_paisa), 0)::int AS subtotal_paisa,
              COALESCE(sum(o.discount_total_paisa), 0)::int AS discount_paisa,
              COALESCE(sum(o.service_total_paisa), 0)::int AS service_paisa,
              COALESCE(sum(o.tax_total_paisa), 0)::int AS tax_paisa,
              COALESCE(sum(o.grand_total_paisa), 0)::int AS total_paisa
         FROM orders o ${clause}`,
      values,
    );
    return { orders, summary: summary.rows[0] };
  });
  return NextResponse.json(data);
}
