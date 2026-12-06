import { withTenant } from "@asantech/db";
import { requireRole, badRequest, isUuid, requireSession, unauthorized, requireRestaurantTenant } from "@/lib/api";
import { csvEscape, fetchOrderLineSummaries, paisaToRupees } from "@/lib/orders-board";
import { ORDER_TYPES } from "@/lib/order-types";

const STATUSES = ["open", "held", "paid", "voided", "refunded"];

// GET /api/orders/history/export?from=&to=&status=&type=&branchId=
// CSV download of the same rows /api/orders/history returns. Amounts
// are the stored engine figures rendered from integer paisa — the
// export can never disagree with the till or the receipt.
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

  const rows = await withTenant(session.tenantId, async (client) => {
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
    const orders = await client.query(
      `SELECT o.id, o.order_number, o.trading_day, o.created_at, o.type,
              dt.name AS table_name, c.name AS customer_name,
              c.phone AS customer_phone, o.subtotal_paisa,
              o.discount_total_paisa, o.service_total_paisa,
              o.tax_total_paisa, o.grand_total_paisa, o.status,
              cu.full_name AS created_by_name,
              (SELECT string_agg(p.method_name_snapshot, '; ')
                 FROM order_payments p WHERE p.order_id = o.id) AS payment_methods
         FROM orders o
         LEFT JOIN dining_tables dt ON dt.id = o.table_id
         LEFT JOIN customers c ON c.id = o.customer_id
         LEFT JOIN users cu ON cu.id = o.created_by
         ${clause}
        ORDER BY o.trading_day, o.order_number`,
      values,
    );
    // Same enrichment as the History list: who made the bill
    // (created_by_name, the order's creator) rides the join; the
    // items summary comes from ONE aggregated line read for the
    // whole export, never a query per order.
    const lineSummaries = await fetchOrderLineSummaries(
      client,
      orders.rows.map((o) => o.id as string),
    );
    return orders.rows.map((o) => ({
      ...o,
      items_summary: lineSummaries.get(o.id as string)?.summary ?? "",
    }));
  });

  const header = [
    "order_number", "date", "type", "table", "customer", "customer_phone",
    "subtotal", "discount", "service", "tax", "total", "payment_methods", "status",
    "handled_by", "items",
  ];
  const lines = [header.join(",")];
  for (const r of rows) {
    lines.push(
      [
        r.order_number,
        new Date(r.created_at as string).toISOString(),
        r.type,
        csvEscape(r.table_name),
        csvEscape(r.customer_name),
        csvEscape(r.customer_phone),
        paisaToRupees(r.subtotal_paisa as number),
        paisaToRupees(r.discount_total_paisa as number),
        paisaToRupees(r.service_total_paisa as number),
        paisaToRupees(r.tax_total_paisa as number),
        paisaToRupees(r.grand_total_paisa as number),
        csvEscape(r.payment_methods),
        r.status,
        csvEscape(r.created_by_name),
        csvEscape(r.items_summary),
      ].join(","),
    );
  }
  const filename = `orders-${from ?? "today"}-${to ?? from ?? ""}.csv`.replace(/-+$/, "");
  return new Response(lines.join("\n") + "\n", {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${filename || "orders.csv"}"`,
    },
  });
}
