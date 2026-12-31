// Delivery lifecycle + rider settlements (Phase 6, M9).
//
// The lifecycle is deliberately separate from payment: an order is paid
// at the till whenever the money arrives (prepaid card, or COD cash when
// the rider returns); the ASSIGNMENT tracks the food: assigned ->
// picked_up -> delivered, or 'returned' when the order is handed back /
// taken away before pickup (a reassign closes the old row this way — the
// history is never deleted, and the audit log names the reason).
//
// Settlement: per rider, per branch, per trading day. Figures are
// computed from the same rows everything else reads (assignments +
// order_payments) and snapshotted into rider_settlements by a
// supervisor's PIN. After that the day is LOCKED: the row's UNIQUE
// constraint makes a second settle impossible, and a late 'delivered'
// transition for a settled day is refused (see transitionAssignment).
import type { PoolClient } from "pg";
import { audit, type SessionClaims } from "@/lib/api";
import { verifySupervisorPassword } from "@/lib/approver";
import { fail, type ApiFailure } from "@/lib/till";
import {
  notifyRiderAssigned,
  notifyRiderTransition,
} from "@/lib/notifications";

export type { ApiFailure };

export interface AssignmentRow {
  id: string;
  order_id: string;
  rider_user_id: string;
  assigned_by: string;
  status: string;
  assigned_at: string;
  picked_up_at: string | null;
  delivered_at: string | null;
  returned_at: string | null;
  [key: string]: unknown;
}

export async function getActiveAssignment(
  client: PoolClient,
  orderId: string,
): Promise<AssignmentRow | null> {
  const res = await client.query(
    `SELECT * FROM delivery_assignments
      WHERE order_id = $1 AND status IN ('assigned', 'picked_up')
      ORDER BY created_at DESC LIMIT 1`,
    [orderId],
  );
  return (res.rows[0] as AssignmentRow) ?? null;
}

export async function getLatestAssignment(
  client: PoolClient,
  orderId: string,
): Promise<AssignmentRow | null> {
  const res = await client.query(
    `SELECT * FROM delivery_assignments
      WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1`,
    [orderId],
  );
  return (res.rows[0] as AssignmentRow) ?? null;
}

interface OrderLite {
  id: string;
  branch_id: string;
  type: string;
  status: string;
  trading_day: string;
  rider_user_id: string | null;
  order_number: number;
}

export async function loadOrderLite(
  client: PoolClient,
  orderId: string,
): Promise<OrderLite | null> {
  const res = await client.query(
    "SELECT id, branch_id, type, status, trading_day, rider_user_id, order_number FROM orders WHERE id = $1",
    [orderId],
  );
  return (res.rows[0] as OrderLite) ?? null;
}

/** Assign (or reassign) the rider of a delivery order. Reassigning is
 *  only possible before pickup; afterwards the food is physically with
 *  the rider and the assignment is locked. */
export async function assignRider(
  client: PoolClient,
  session: SessionClaims,
  order: OrderLite,
  riderUserId: string,
): Promise<AssignmentRow | ApiFailure> {
  if (order.type !== "delivery") {
    return fail(400, { error: "Only delivery orders take a rider assignment" });
  }
  if (order.status === "voided" || order.status === "refunded") {
    return fail(400, { error: `A ${order.status} order cannot be dispatched` });
  }
  const rider = await client.query(
    `SELECT u.id FROM users u
       JOIN roles r ON r.id = u.role_id
      WHERE u.id = $1 AND r.name = 'rider' AND u.is_active = true`,
    [riderUserId],
  );
  if (rider.rowCount === 0) {
    return fail(400, { error: "That user is not an active rider of this restaurant" });
  }
  const latest = await getLatestAssignment(client, order.id);
  if (latest?.status === "delivered") {
    return fail(400, {
      error: "This order has already been delivered",
      code: "ORDER_ALREADY_DELIVERED",
    });
  }
  const active = await getActiveAssignment(client, order.id);
  if (active) {
    if (active.rider_user_id === riderUserId) return active; // no-op
    if (active.status === "picked_up") {
      return fail(400, {
        error: "The rider has already picked this order up — it cannot be reassigned",
        code: "ALREADY_PICKED_UP",
      });
    }
    await client.query(
      `UPDATE delivery_assignments
          SET status = 'returned', returned_at = now(), updated_at = now()
        WHERE id = $1`,
      [active.id],
    );
    await audit(client, session, "delivery.reassign_close", "delivery_assignment", active.id, {
      order_id: order.id,
      from_rider: active.rider_user_id,
      to_rider: riderUserId,
    });
  }
  const inserted = await client.query(
    `INSERT INTO delivery_assignments (tenant_id, order_id, rider_user_id, assigned_by)
     VALUES ($1, $2, $3, $4) RETURNING *`,
    [session.tenantId, order.id, riderUserId, session.userId],
  );
  await client.query(
    "UPDATE orders SET rider_user_id = $1, updated_at = now() WHERE id = $2",
    [riderUserId, order.id],
  );
  await audit(client, session, "delivery.assign", "order", order.id, {
    rider_user_id: riderUserId,
    assignment_id: inserted.rows[0].id,
  });
  // Notification (rider_update): the rider learns of the assignment
  // from their bell even if this screen is closed; the ordering
  // cashier is covered when someone else dispatched it.
  await notifyRiderAssigned(client, session.tenantId, {
    orderId: order.id,
    orderNumber: order.order_number,
    riderUserId,
    actorUserId: session.userId,
  });
  return inserted.rows[0] as AssignmentRow;
}

/** Take the rider off a delivery order (before pickup). */
export async function unassignRider(
  client: PoolClient,
  session: SessionClaims,
  order: OrderLite,
): Promise<{ cleared: boolean } | ApiFailure> {
  const active = await getActiveAssignment(client, order.id);
  if (active?.status === "picked_up") {
    return fail(400, {
      error: "The rider has already picked this order up — it cannot be unassigned",
      code: "ALREADY_PICKED_UP",
    });
  }
  if (active) {
    await client.query(
      `UPDATE delivery_assignments
          SET status = 'returned', returned_at = now(), updated_at = now()
        WHERE id = $1`,
      [active.id],
    );
  }
  await client.query(
    "UPDATE orders SET rider_user_id = NULL, updated_at = now() WHERE id = $1",
    [order.id],
  );
  await audit(client, session, "delivery.unassign", "order", order.id, {
    assignment_id: active?.id ?? null,
  });
  return { cleared: true };
}

export type AssignmentAction = "picked_up" | "delivered";

const TRANSITIONS: Record<AssignmentAction, { from: string[]; stamp: string }> = {
  picked_up: { from: ["assigned"], stamp: "picked_up_at" },
  delivered: { from: ["picked_up"], stamp: "delivered_at" },
};

/** Advance an assignment. The caller (route) has already checked that
 *  the session user is allowed to act on this assignment. */
export async function transitionAssignment(
  client: PoolClient,
  session: SessionClaims,
  assignment: AssignmentRow,
  order: OrderLite,
  action: AssignmentAction,
): Promise<AssignmentRow | ApiFailure> {
  const rule = TRANSITIONS[action];
  if (!rule.from.includes(assignment.status)) {
    return fail(400, {
      error: `Cannot mark ${action} from status "${assignment.status}"`,
      code: "INVALID_TRANSITION",
      from: assignment.status,
      action,
    });
  }
  if (action === "delivered") {
    // A settled day is frozen history — a late delivery must be settled
    // as part of ITS day, never smuggled into a closed one.
    const settled = await client.query(
      `SELECT id FROM rider_settlements
        WHERE rider_user_id = $1 AND branch_id = $2 AND trading_day = $3`,
      [assignment.rider_user_id, order.branch_id, order.trading_day],
    );
    if (settled.rowCount && settled.rowCount > 0) {
      return fail(409, {
        error: "This rider's day is already settled — the delivery cannot be recorded against a settled day",
        code: "SETTLED_DAY_LOCKED",
      });
    }
  }
  const res = await client.query(
    `UPDATE delivery_assignments
        SET status = $1, ${rule.stamp} = now(), updated_at = now()
      WHERE id = $2 RETURNING *`,
    [action, assignment.id],
  );
  await audit(client, session, `delivery.${action}`, "delivery_assignment", assignment.id, {
    order_id: order.id,
    rider_user_id: assignment.rider_user_id,
  });
  // Notification (rider_update): the ordering cashier's bell records
  // the pickup / delivery the moment it happens.
  await notifyRiderTransition(client, session.tenantId, {
    orderId: order.id,
    orderNumber: order.order_number,
    riderUserId: assignment.rider_user_id,
    action,
    actorUserId: session.userId,
  });
  return res.rows[0] as AssignmentRow;
}

// ---------------------------------------------------------------------------
// Settlements
// ---------------------------------------------------------------------------
export interface RiderDayFigures {
  delivered_count: number;
  cod_cash_paisa: number;
  fees_earned_paisa: number;
  net_payable_paisa: number;
  rider_fee_paisa: number;
}

/** The live figures for one rider + branch + trading day, from the raw
 *  rows: delivered assignments of that day's orders; COD cash = cash
 *  payments actually applied on those (paid) orders; fees = delivered
 *  count × the tenant's per-order rider fee. */
export async function computeRiderDay(
  client: PoolClient,
  branchId: string,
  riderUserId: string,
  tradingDay: string,
): Promise<RiderDayFigures> {
  const settings = await client.query<{ rider_fee_paisa: number }>(
    "SELECT rider_fee_paisa FROM tenant_settings",
  );
  const riderFee = settings.rows[0]?.rider_fee_paisa ?? 0;
  const res = await client.query<{ delivered: number; cod: number }>(
    `WITH delivered AS (
       SELECT DISTINCT a.order_id
         FROM delivery_assignments a
         JOIN orders o ON o.id = a.order_id
        WHERE a.rider_user_id = $1 AND a.status = 'delivered'
          AND o.branch_id = $2 AND o.trading_day = $3::date
     )
     SELECT (SELECT count(*)::int FROM delivered) AS delivered,
            COALESCE((
              SELECT sum(p.amount_paisa)::int
                FROM order_payments p
                JOIN orders o ON o.id = p.order_id
               WHERE p.order_id IN (SELECT order_id FROM delivered)
                 AND p.method_type_snapshot = 'cash'
                 AND o.status = 'paid'
            ), 0) AS cod`,
    [riderUserId, branchId, tradingDay],
  );
  const delivered = res.rows[0]?.delivered ?? 0;
  const cod = res.rows[0]?.cod ?? 0;
  const fees = delivered * riderFee;
  return {
    delivered_count: delivered,
    cod_cash_paisa: cod,
    fees_earned_paisa: fees,
    net_payable_paisa: cod - fees,
    rider_fee_paisa: riderFee,
  };
}

export async function getSettlement(
  client: PoolClient,
  branchId: string,
  riderUserId: string,
  tradingDay: string,
) {
  const res = await client.query(
    `SELECT s.*, u.full_name AS rider_name, sb.full_name AS settled_by_name
       FROM rider_settlements s
       JOIN users u ON u.id = s.rider_user_id
       JOIN users sb ON sb.id = s.settled_by
      WHERE s.branch_id = $1 AND s.rider_user_id = $2 AND s.trading_day = $3::date`,
    [branchId, riderUserId, tradingDay],
  );
  return res.rows[0] ?? null;
}

/** Settle a rider's day. PIN-gated like a refund: the supervisor whose
 *  PIN is presented becomes settled_by. The snapshot is immutable —
 *  there is deliberately no update path anywhere. */
export async function settleRiderDay(
  client: PoolClient,
  session: SessionClaims,
  args: { branchId: string; riderUserId: string; tradingDay: string; password: string },
): Promise<Record<string, unknown> | ApiFailure> {
  const branch = await client.query(
    "SELECT id FROM branches WHERE id = $1 AND is_active = true",
    [args.branchId],
  );
  if (branch.rowCount === 0) return fail(400, { error: "Branch not found" });
  const rider = await client.query(
    `SELECT u.id FROM users u
       JOIN roles r ON r.id = u.role_id
      WHERE u.id = $1 AND r.name = 'rider' AND u.is_active = true`,
    [args.riderUserId],
  );
  if (rider.rowCount === 0) {
    return fail(400, { error: "That user is not an active rider of this restaurant" });
  }
  const existing = await getSettlement(client, args.branchId, args.riderUserId, args.tradingDay);
  if (existing) {
    return fail(409, {
      error: "This rider's day is already settled — settled days are immutable",
      code: "ALREADY_SETTLED",
      settlement: existing,
    });
  }
  const approver = await verifySupervisorPassword(client, args.password);
  if (!approver) return fail(401, { error: "Incorrect supervisor password" });

  const figures = await computeRiderDay(client, args.branchId, args.riderUserId, args.tradingDay);
  const inserted = await client.query(
    `INSERT INTO rider_settlements
       (tenant_id, branch_id, rider_user_id, trading_day, delivered_count,
        cod_cash_paisa, fees_earned_paisa, net_payable_paisa, rider_fee_paisa,
        status, settled_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'settled',$10)
     RETURNING *`,
    [
      session.tenantId,
      args.branchId,
      args.riderUserId,
      args.tradingDay,
      figures.delivered_count,
      figures.cod_cash_paisa,
      figures.fees_earned_paisa,
      figures.net_payable_paisa,
      figures.rider_fee_paisa,
      approver.userId,
    ],
  );
  await audit(client, session, "delivery.settle", "rider_settlement", inserted.rows[0].id, {
    rider_user_id: args.riderUserId,
    branch_id: args.branchId,
    trading_day: args.tradingDay,
    ...figures,
    settled_by: approver.userId,
  });
  return { ...inserted.rows[0], figures };
}

/** Current trading day (the Asia/Karachi calendar date) as YYYY-MM-DD. */
export async function currentTradingDay(client: PoolClient): Promise<string> {
  const res = await client.query<{ d: string }>(
    "SELECT (now() AT TIME ZONE 'Asia/Karachi')::date::text AS d",
  );
  return res.rows[0].d;
}
