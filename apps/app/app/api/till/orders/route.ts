import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  readJson,
  requireRole,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { emitTenantEvent } from "@/lib/realtime";
import { findActiveZone } from "@/lib/delivery-zones";
import {
  fail,
  isFailure,
  persistNewOrder,
  prepareOrder,
} from "@/lib/till";
import { ORDER_TYPES } from "@/lib/order-types";
import {
  assertContextUsers,
  parseGuests,
  parseOrderContext,
} from "@/lib/order-context";
const LIST_STATUSES = ["open", "held", "paid", "voided", "refunded", "rejected"] as const;

// GET /api/till/orders?branchId=&status=&sessionId=&limit=
// Order summaries (no line detail) for the hold/resume bar and history.
// Till-role only (audit fix, Oct 2026 — Full Audit v2 HIGH-2): this
// list carries totals, customer names and delivery addresses, and
// its only consumers are the till boot and the till's saved-orders
// lists — owner / supervisor / cashier, exactly like POST. Every
// other role reads through its own scoped endpoint (waiter orders,
// self orders, rider board, orders board detail); the [id] detail
// route is untouched by this gate.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const roleDenied = await requireRole(session, ["owner", "supervisor", "cashier"]);
  if (roleDenied) return roleDenied;
  const q = new URL(req.url).searchParams;
  const branchId = q.get("branchId");
  const status = q.get("status");
  const tillSessionId = q.get("sessionId");
  const limitRaw = Number(q.get("limit") ?? 50);
  const limit = Number.isInteger(limitRaw) ? Math.min(Math.max(limitRaw, 1), 200) : 50;
  if (branchId !== null && !isUuid(branchId)) return badRequest("branchId is invalid");
  if (tillSessionId !== null && !isUuid(tillSessionId)) {
    return badRequest("sessionId is invalid");
  }
  if (status !== null && !LIST_STATUSES.includes(status as (typeof LIST_STATUSES)[number])) {
    return badRequest(`status must be one of: ${LIST_STATUSES.join(", ")}`);
  }
  const orders = await withTenant(session.tenantId, async (client) => {
    const where: string[] = [];
    const values: unknown[] = [];
    if (branchId) { values.push(branchId); where.push(`o.branch_id = $${values.length}`); }
    if (status) { values.push(status); where.push(`o.status = $${values.length}`); }
    if (tillSessionId) { values.push(tillSessionId); where.push(`o.till_session_id = $${values.length}`); }
    values.push(limit);
    // Additive summary fields: the attached customer's name, the
    // bill's total item quantity (sum of line quantities) and the
    // paying tenders' snapshot names, so the till's resume strips,
    // the Desi Saved Orders list and the Desi Recent Orders strip
    // can label a row (who / how much / paid how) without a detail
    // fetch per order.
    const res = await client.query(
      `SELECT o.id, o.branch_id, o.till_session_id, o.order_number, o.trading_day, o.type,
              o.table_id, o.status, o.subtotal_paisa, o.discount_total_paisa,
              o.service_total_paisa, o.tax_total_paisa, o.grand_total_paisa,
              o.discount_name, o.created_by, o.paid_at, o.created_at, o.updated_at,
              o.client_ref, o.synced_from_offline, o.price_variance_paisa,
              o.bill_requested, o.bill_requested_at, o.delivery_fee_paisa,
              o.delivery_address, o.customer_id, o.rider_user_id,
              o.guests, o.order_context,
              o.staff_self_by, o.staff_self_name, o.self_status,
              c.name AS customer_name,
              -- Waiter attribution (owner order, Oct 24 2026):
              -- picked waiter first, else the creator when the
              -- creator is a waiter — so the till's Recent strip
              -- and Saved Orders list can show whose order it is
              -- without a detail fetch per row (text join: no
              -- uuid cast, a malformed context value can never
              -- break the list read).
              COALESCE(wu.full_name,
                       CASE WHEN lower(cr.name) = 'waiter' THEN cu.full_name ELSE NULL END
              ) AS waiter_name,
              COALESCE((SELECT SUM(oi.qty) FROM order_items oi WHERE oi.order_id = o.id), 0)::int AS items_count,
              (SELECT string_agg(s.m, ' + ') FROM (SELECT DISTINCT op.method_name_snapshot AS m FROM order_payments op WHERE op.order_id = o.id) s) AS tender_label
         FROM orders o
         LEFT JOIN customers c ON c.id = o.customer_id
         LEFT JOIN users wu ON wu.id::text = (o.order_context->>'waiter_user_id')
         LEFT JOIN users cu ON cu.id = o.created_by
         LEFT JOIN roles cr ON cr.id = cu.role_id
         ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
         ORDER BY o.created_at DESC LIMIT $${values.length}`,
      values,
    );
    return res.rows;
  });
  return NextResponse.json({ orders });
}

// POST /api/till/orders — create an order from a cart.
// The cart carries ids; prices and totals are rebuilt server-side by the
// billing engine (see lib/till.ts). Body:
//   { branchId, tillSessionId, type, tableId?, status?: "open"|"held",
//     lines: [...], discountRuleId? | discount?, discountReasonId?,
//     approvalPassword?, expectedTotalPaisa?,
//     deliveryAddress? (type "delivery"; defaults to the customer's
//     address), deliveryFeePaisa? (defaults to the tenant setting),
//     deliveryZoneId? (schema 028: an active delivery_zones row — the
//     area label; the fee above stays the money),
//     guests? (dine_in/service head-count), context? (schema 024
//     per-type details: drive_thru vehicle fields, takeaway pickup
//     note + handled-by, service type + waiter) }
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  // Ringing a sale at the till is a till role's act (owner /
  // supervisor / cashier), gated exactly like payment — a waiter
  // rings through the waiter routes onto the cashier's open session
  // and is refused 403 here.
  const roleDenied = await requireRole(session, ["owner", "supervisor", "cashier"]);
  if (roleDenied) return roleDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");

  if (!isUuid(body.branchId)) return badRequest("branchId is required");
  if (!isUuid(body.tillSessionId)) return badRequest("tillSessionId is required");
  const type = body.type ?? "takeaway";
  if (!ORDER_TYPES.includes(type as (typeof ORDER_TYPES)[number])) {
    return badRequest(`type must be one of: ${ORDER_TYPES.join(", ")}`);
  }
  const status = body.status ?? "open";
  if (status !== "open" && status !== "held") {
    return badRequest("status must be \"open\" or \"held\"");
  }
  if (body.tableId !== undefined && body.tableId !== null && !isUuid(body.tableId)) {
    return badRequest("tableId is invalid");
  }
  if (body.customerId !== undefined && body.customerId !== null && !isUuid(body.customerId)) {
    return badRequest("customerId is invalid");
  }
  if (body.deliveryZoneId !== undefined && body.deliveryZoneId !== null && !isUuid(body.deliveryZoneId)) {
    return badRequest("deliveryZoneId is invalid");
  }

  const result = await withTenant(session.tenantId, async (client) => {
    const branch = await client.query(
      "SELECT id FROM branches WHERE id = $1 AND is_active = true",
      [body.branchId],
    );
    if (branch.rowCount === 0) return fail(400, { error: "Branch not found" });

    const till = await client.query(
      "SELECT * FROM till_sessions WHERE id = $1",
      [body.tillSessionId],
    );
    const tillRow = till.rows[0];
    if (!tillRow) return fail(400, { error: "Till session not found" });
    if (tillRow.status !== "open") {
      return fail(400, { error: "This till session is closed — open a new session to sell" });
    }
    if (tillRow.branch_id !== body.branchId) {
      return fail(400, { error: "Till session belongs to a different branch" });
    }
    if (tillRow.opened_by !== session.userId) {
      return fail(403, { error: "This till session belongs to another cashier" });
    }
    if (body.tableId) {
      const table = await client.query(
        "SELECT id FROM dining_tables WHERE id = $1 AND branch_id = $2 AND is_active = true",
        [body.tableId, body.branchId],
      );
      if (table.rowCount === 0) {
        return fail(400, { error: "Table not found in this branch" });
      }
    }
    let customerAddress: string | null = null;
    if (body.customerId) {
      const customer = await client.query(
        "SELECT id, address FROM customers WHERE id = $1 AND is_active = true AND merged_into_id IS NULL",
        [body.customerId],
      );
      if (customer.rowCount === 0) {
        return fail(400, { error: "Customer not found" });
      }
      customerAddress = customer.rows[0].address ?? null;
    }
    // Delivery (Phase 6): the rider needs a customer and an address on
    // the order itself — snapshotted now, never re-read later.
    let deliveryAddress: string | null = null;
    if (type === "delivery") {
      if (!body.customerId) {
        return fail(400, { error: "A delivery order needs a customer" });
      }
      if (body.tableId) {
        return fail(400, { error: "A delivery order has no table" });
      }
      const rawAddress = body.deliveryAddress;
      if (rawAddress !== undefined && rawAddress !== null) {
        if (typeof rawAddress !== "string" || rawAddress.trim().length === 0 || rawAddress.length > 1000) {
          return fail(400, { error: "deliveryAddress must be a non-empty string" });
        }
        deliveryAddress = rawAddress.trim();
      } else {
        deliveryAddress = customerAddress;
      }
      if (!deliveryAddress) {
        return fail(400, { error: "A delivery order needs a delivery address (the customer has none on file)" });
      }
    }

    // Delivery zones (schema 028): the zone is the order's area label.
    // It must be one of the tenant's ACTIVE zones (RLS confines the
    // lookup); the fee was already resolved by the till + prepareOrder
    // exactly as before zones existed — the zone never re-prices.
    let deliveryZoneId: string | null = null;
    if (type === "delivery" && body.deliveryZoneId) {
      const zone = await findActiveZone(client, body.deliveryZoneId as string);
      if (!zone) {
        return fail(400, { error: "Delivery zone not found" });
      }
      deliveryZoneId = zone.id;
    }

    // Schema 024: per-type details — guests + the context JSON. Only
    // the fields belonging to this order type are kept (lib keeps the
    // mapping); user references must be this tenant's active staff.
    const guestsParsed = parseGuests(body);
    if (isFailure(guestsParsed)) return guestsParsed;
    const contextParsed = parseOrderContext(body, type as string);
    if (isFailure(contextParsed)) return contextParsed;
    const usersOk = await assertContextUsers(client, contextParsed.context);
    if (isFailure(usersOk)) return usersOk;

    const prepared = await prepareOrder(client, body, type as string);
    if (isFailure(prepared)) return prepared;

    return persistNewOrder(client, session, {
      branchId: body.branchId as string,
      tillSessionId: body.tillSessionId as string,
      type: type as string,
      tableId: (body.tableId as string | undefined) ?? null,
      customerId: (body.customerId as string | undefined) ?? null,
      status: status as "open" | "held",
      deliveryAddress,
      deliveryZoneId,
      guests: guestsParsed.guests,
      orderContext: contextParsed.context,
      prepared,
    });
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  // Doorbell AFTER the commit — the tickets themselves are already data.
  await emitTenantEvent(session.tenantId, "order.created", {
    orderId: result.detail.id,
    orderNumber: result.detail.order_number,
    branchId: result.detail.branch_id,
    status: result.detail.status,
    actorUserId: session.userId,
  });
  if (result.tickets.length > 0) {
    await emitTenantEvent(session.tenantId, "ticket.created", {
      orderId: result.detail.id,
      orderNumber: result.detail.order_number,
      branchId: result.detail.branch_id,
      actorUserId: session.userId,
      tickets: result.tickets.map((t) => ({
        id: t.id,
        stationId: t.station_id,
        stationName: t.station_name,
        round: t.kot_round,
        status: t.status,
      })),
    });
  }
  return NextResponse.json(
    { order: result.detail, tickets: result.tickets },
    { status: 201 },
  );
}
