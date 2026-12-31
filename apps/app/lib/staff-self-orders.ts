// Staff Self Orders (schema 052) — the owner's flow: a staff member
// punches an order from their OWN login (their friend is visiting);
// the order waits PENDING — not a sale, no kitchen tickets, no
// payments. The cashier works a separate "Staff Self Orders" queue on
// the till: CONFIRM turns the order into a recorded sale paid with
// the dedicated tender "Staff Self Order — Salary Deduction" and
// fires the kitchen tickets at that moment (the online-order
// acceptance pattern, lib/storefront.ts); REJECT is terminal and the
// order never becomes a sale. The confirmed total is a salary DUE
// against the staff member, settled by finalized salary sheets on the
// tracked-advance pattern (031): a balance, oldest first, capped so
// a net never goes below zero, the rest carrying forward.
//
// Identity is SERVER-STAMPED: staff_self_by is always the session
// user at creation. No request body field can name another staff
// member — there is simply no code path that reads one.
//
// Permission matrix (enforced in app/api/till/self-orders):
//   create        — EVERY staff role (SELF_ORDER_CREATOR_ROLES =
//                   STAFF_ROLES): owner, supervisor, cashier, kitchen,
//                   waiter and RIDER. A rider is a full staff member
//                   (owner's ruling): between deliveries he punches
//                   a self order from his own login exactly like
//                   anyone else — no role is special-cased out.
//   queue + decide— cashier, supervisor, owner (the cashier-on-shift
//                   pattern). A rider/waiter/kitchen colleague cannot
//                   confirm — not even their own order.
//   record        — owner, supervisor.
//   mine          — the session user themself, any staff role; the
//                   scope is the session, never a parameter.
//
// Money integrity notes:
//   * A pending self order is orders.status 'open' with NO payment
//     rows, so every sales figure (which counts 'paid') ignores it,
//     and the till's pay/hold/KOT/edit/void routes refuse it — the
//     queue decision is the only way out of pending.
//   * The confirm settle runs the pay chokepoint's own effects
//     (stock deduction + FBR, lib/till pay route) in the same
//     transaction; loyalty is skipped (a self order has no customer)
//     and khata is skipped (the due is staff-side, tracked here).
//   * The tender's payments snapshot type 'staff_self': session/Z
//     expected cash sums cash-type payments only, so the drawer is
//     never inflated; day-posting buckets it into "other" and the
//     payments-explain-gross tripwire still balances to the paisa.
//   * Dues are computed from live order state (self_status
//     'confirmed' AND status 'paid'), so voiding/refunding a
//     confirmed self order through the existing owner flows removes
//     its due automatically — as long as no finalized sheet has
//     settled it yet. A refund AFTER settlement stays settled on the
//     frozen sheet (like every frozen payroll figure); the owner
//     reverses it with a bonus adjustment, which is the system's
//     standing answer for post-finalize corrections.
//   * THE MONTH RULE (Audit v2 #17, owner decision Oct 24 2026): a
//     salary sheet settles only dues due by its own month — a self
//     order counts for a sheet only when its trading-day month is
//     on or before the sheet month. A due from a later month stays
//     for its own month's sheet and is never swept into an earlier
//     (e.g. backdated) sheet; an earlier month's unsettled due
//     still carries forward.

import type { PoolClient } from "pg";
import { audit, type SessionClaims } from "@/lib/api";
import {
  fail,
  fetchOrderDetail,
  findBranchOpenSession,
  isFailure,
  persistNewOrder,
  prepareOrder,
  type ApiFailure,
} from "@/lib/till";
import { cancelLiveTickets, createTicketsForRound } from "@/lib/kot";
import { deductStockForPaidOrder } from "@/lib/inventory";
import { applyFbrForPaidOrder } from "@/lib/fbr";

export type { ApiFailure };
export { isFailure };

const num = (v: unknown): number => (typeof v === "number" ? v : Number(v ?? 0));

// The pure rules (tender identity, permission matrix, period shape,
// totals) live in lib/staff-self-orders-core.ts — dependency-free so
// the unit suite can pin them (the payroll-math split). Everything
// is re-exported here so routes/UI keep one import surface.
export {
  SELF_ORDER_TENDER_NAME,
  SELF_ORDER_TENDER_TYPE,
  SELF_ORDER_CREATOR_ROLES,
  SELF_ORDER_DECIDE_ROLES,
  SELF_ORDER_RECORD_ROLES,
  canCreateSelfOrder,
  canDecideSelfOrder,
  canViewSelfOrderRecord,
  isSelfOrder,
  isPendingSelfOrder,
  isValidPeriod,
  currentPeriod,
  summarizeSelfOrders,
  selfOrderConversionRefusal,
  type SelfOrderFlags,
  type SelfOrderTotals,
  type SelfOrderConversionFacts,
  type SelfOrderConversionRefusal,
} from "./staff-self-orders-core.ts";
import {
  SELF_ORDER_TENDER_NAME,
  SELF_ORDER_TENDER_TYPE,
  isSelfOrder,
  selfOrderConversionRefusal,
} from "./staff-self-orders-core.ts";

/** The refusal the till's ordinary order routes return for a pending
 *  self order — one message, one code, everywhere. */
export function pendingSelfOrderRefusal(): ApiFailure {
  return fail(409, {
    error:
      "This is a pending staff self order — it can only be confirmed or rejected from the Staff Self Orders queue on the till.",
    code: "SELF_ORDER_PENDING",
  });
}

// ---------------------------------------------------------------------------
// Create — the staff member punches the order from their own session.
// Mirrors the waiter create (lib/api/waiter/orders): the order lives
// on the branch's OPEN till session (the cashier's drawer it will be
// confirmed against); with no open session there is nothing for the
// cashier to confirm it on, so creation is a loud 409.
//
// The optional `staff` identity is the Desi picker's staff pick,
// resolved + authorised by the route: the cashier rings a staff
// meal under that member's name. Without it, the stamped identity
// is the session user, exactly as before.
// ---------------------------------------------------------------------------

const SELF_ORDER_TYPES = ["dine_in", "takeaway", "service", "drive_thru"] as const;

export async function createSelfOrder(
  client: PoolClient,
  session: SessionClaims,
  body: Record<string, unknown>,
  staff?: { userId: string; fullName: string },
): Promise<{ detail: NonNullable<Awaited<ReturnType<typeof fetchOrderDetail>>> } | ApiFailure> {
  const branchId = body.branchId as string;
  const type = (body.type as string) ?? "takeaway";
  if (!(SELF_ORDER_TYPES as readonly string[]).includes(type)) {
    return fail(400, {
      error: `A self order cannot be of type "${type}" — dine-in, takeaway, service or drive-thru only`,
      code: "SELF_ORDER_TYPE",
    });
  }
  const branch = await client.query(
    "SELECT id FROM branches WHERE id = $1 AND is_active = true",
    [branchId],
  );
  if (branch.rowCount === 0) return fail(400, { error: "Branch not found" });

  const tableId = (body.tableId as string | undefined) ?? null;
  if (tableId) {
    if (type !== "dine_in") {
      return fail(400, { error: "Only a dine-in self order can name a table" });
    }
    const table = await client.query(
      "SELECT id FROM dining_tables WHERE id = $1 AND branch_id = $2 AND is_active = true",
      [tableId, branchId],
    );
    if (table.rowCount === 0) {
      return fail(400, { error: "Table not found in this branch" });
    }
  }

  const till = await findBranchOpenSession(client, branchId);
  if (!till) {
    return fail(409, {
      error:
        "No till is open at this branch right now — a self order needs the cashier's open till to wait on for confirmation.",
      code: "NO_OPEN_TILL_SESSION",
    });
  }

  // Price through the ONE engine path, with the discount fields the
  // caller sent (prepareOrder validates them, incl. PIN approvals).
  // No customer, no coupon, no loyalty: a self order is the staff
  // member's own bill, and its "customer" is recorded in
  // staff_self_by — never in the customers table.
  const prepared = await prepareOrder(
    client,
    {
      lines: body.lines,
      discountRuleId: body.discountRuleId,
      discount: body.discount,
      discountReasonId: body.discountReasonId,
      approvalPassword: body.approvalPassword,
    },
    type,
  );
  if (isFailure(prepared)) return prepared;

  const { detail } = await persistNewOrder(client, session, {
    branchId,
    tillSessionId: till.id as string,
    type,
    tableId,
    status: "open",
    // The kitchen must NOT see this order until the cashier confirms.
    deferTickets: true,
    prepared,
  });

  // Stamp the identity in the same transaction. Default: the
  // session user — the classic flow, where a self order carries
  // its creator's identity. When the route resolved a
  // picker-chosen staff member (the cashier rings a staff meal
  // under that member's name; the route gates naming SOMEONE ELSE
  // to the queue-deciding roles and verifies the member is an
  // active user of this tenant), that identity is stamped
  // instead. created_by and the audit actor stay the session user
  // either way — who RANG the order is never hidden.
  const staffUserId = staff?.userId ?? session.userId;
  let staffName = staff?.fullName ?? null;
  if (!staff) {
    const me = await client.query<{ full_name: string }>(
      "SELECT full_name FROM users WHERE id = $1",
      [session.userId],
    );
    staffName = me.rows[0]?.full_name ?? null;
  }
  await client.query(
    `UPDATE orders
        SET staff_self_by = $2, staff_self_name = $3,
            self_status = 'pending', updated_at = now()
      WHERE id = $1`,
    [detail.id, staffUserId, staffName],
  );
  await audit(client, session, "order.self_create", "order", detail.id as string, {
    order_number: detail.order_number,
    grand_total_paisa: detail.grand_total_paisa,
    staff_self_by: staffUserId,
    staff_self_name: staffName,
    branch_id: branchId,
  });
  const fresh = await fetchOrderDetail(client, detail.id as string);
  return { detail: fresh! };
}

// ---------------------------------------------------------------------------
// Convert — a bill that was saved as a REGULAR order becomes a
// staff self order IN PLACE (owner's ruling, Oct 23 2026: pressing
// Send Self Order on a saved bill must work — the cashier no longer
// clears the bill and re-rings the items). The SAME order is
// stamped pending for the picked staff member: same id, same
// lines, same totals, NO new order row, NO void. Its kitchen
// tickets — fired when the bill was saved / KOT'd — are left
// exactly as they stand: no CANCEL slip, no new round, no re-fire
// (the kitchen may already be cooking it; that work stands). From
// the stamp on, the order is a pending self order in every way
// the fresh flow's is: the till's ordinary routes refuse it, the
// queue lists it, and Confirm settles it with the salary-
// deduction tender. Confirm's ticket creation is conflict-safe
// (ON CONFLICT DO NOTHING in lib/kot), so the tickets that already
// exist are never duplicated — confirmSelfOrder reports them as
// pre-existing so the till presents the confirm-time slip set as
// a REPRINT, never as a fresh send.
//
// Eligibility is the pure rule in the core
// (selfOrderConversionRefusal): open, unpaid (zero payment rows),
// not a delivery, not an Owner Khata bill, not already a self
// order. The optional `staff` identity is the Desi picker's staff
// pick, resolved + authorised by the route exactly as at create.
// ---------------------------------------------------------------------------

export async function convertOrderToSelfOrder(
  client: PoolClient,
  session: SessionClaims,
  orderId: string,
  staff?: { userId: string; fullName: string },
): Promise<{ detail: NonNullable<Awaited<ReturnType<typeof fetchOrderDetail>>> } | ApiFailure> {
  const res = await client.query("SELECT * FROM orders WHERE id = $1", [orderId]);
  const order = res.rows[0];
  if (!order) return fail(404, { error: "Order not found" });

  const payments = await client.query<{ total: string }>(
    "SELECT COALESCE(SUM(amount_paisa), 0)::bigint AS total FROM order_payments WHERE order_id = $1",
    [orderId],
  );
  let customerIsKhata = false;
  if (order.customer_id) {
    const cust = await client.query<{ is_owner_khata: boolean }>(
      "SELECT is_owner_khata FROM customers WHERE id = $1",
      [order.customer_id as string],
    );
    customerIsKhata = cust.rows[0]?.is_owner_khata === true;
  }
  const refusal = selfOrderConversionRefusal({
    status: order.status as string,
    self_status: order.self_status as string,
    staff_self_by: order.staff_self_by as string | null,
    type: order.type as string,
    payments_paisa: num(payments.rows[0]?.total),
    customer_is_owner_khata: customerIsKhata,
  });
  if (refusal) {
    return fail(refusal.status, { error: refusal.error, code: refusal.code });
  }

  const staffUserId = staff?.userId ?? session.userId;
  let staffName = staff?.fullName ?? null;
  if (!staff) {
    const me = await client.query<{ full_name: string }>(
      "SELECT full_name FROM users WHERE id = $1",
      [session.userId],
    );
    staffName = me.rows[0]?.full_name ?? null;
  }

  // Wait on the cashier's drawer like a fresh self order does: if
  // the branch has an open till session, the order moves onto it
  // (its original session may belong to an earlier shift). With no
  // open session the stamp on the original session stands — the
  // queue is branch-scoped and Confirm does not consult the
  // session, so the order is never stranded.
  const till = await findBranchOpenSession(client, order.branch_id as string);

  // The WHERE repeats the eligibility core so a race (a payment
  // landing between the read and the stamp) can never convert a
  // touched order — it refuses instead.
  const stamped = await client.query(
    `UPDATE orders
        SET staff_self_by = $2, staff_self_name = $3,
            self_status = 'pending',
            till_session_id = COALESCE($4, till_session_id),
            updated_at = now()
      WHERE id = $1 AND self_status = 'none' AND status = 'open'
      RETURNING id`,
    [orderId, staffUserId, staffName, till ? (till.id as string) : null],
  );
  if (stamped.rowCount === 0) {
    return fail(409, {
      error: "This order changed while it was being sent — reload it and try again.",
      code: "ORDER_CHANGED",
    });
  }
  await audit(client, session, "order.self_convert", "order", orderId, {
    order_number: order.order_number,
    grand_total_paisa: order.grand_total_paisa,
    staff_self_by: staffUserId,
    staff_self_name: staffName,
    branch_id: order.branch_id,
    converted_from_regular: true,
  });
  const fresh = await fetchOrderDetail(client, orderId);
  return { detail: fresh! };
}

// ---------------------------------------------------------------------------
// The system tender — find-or-create the tenant's one salary-
// deduction payment method. The row's own type stays 'other' (the
// 003 CHECK allows nothing else); the PAYMENT snapshots carry the
// canonical name + the 'staff_self' type.
// ---------------------------------------------------------------------------

async function ensureSelfOrderTender(
  client: PoolClient,
  tenantId: string,
): Promise<{ id: string }> {
  const flagged = await client.query<{ id: string; is_active: boolean }>(
    "SELECT id, is_active FROM payment_methods WHERE is_staff_self = true LIMIT 1",
  );
  if (flagged.rows[0]) {
    if (!flagged.rows[0].is_active) {
      // A system tender must always be usable — an owner who switched
      // it off in Settings gets it back at the next confirm rather
      // than a queue that can never settle.
      await client.query(
        "UPDATE payment_methods SET is_active = true, updated_at = now() WHERE id = $1",
        [flagged.rows[0].id],
      );
    }
    return { id: flagged.rows[0].id };
  }
  const named = await client.query<{ id: string }>(
    "SELECT id FROM payment_methods WHERE name = $1 LIMIT 1",
    [SELF_ORDER_TENDER_NAME],
  );
  if (named.rows[0]) {
    await client.query(
      "UPDATE payment_methods SET is_staff_self = true, is_active = true, updated_at = now() WHERE id = $1",
      [named.rows[0].id],
    );
    return { id: named.rows[0].id };
  }
  const created = await client.query<{ id: string }>(
    `INSERT INTO payment_methods (tenant_id, name, type, is_active, sort_order, is_staff_self)
     VALUES ($1, $2, 'other', true, 999, true)
     RETURNING id`,
    [tenantId, SELF_ORDER_TENDER_NAME],
  );
  return { id: created.rows[0].id };
}

// ---------------------------------------------------------------------------
// Confirm — the cashier's decision that makes it a sale. One
// transaction: payment row with the dedicated tender, status → paid,
// self_status → confirmed, kitchen tickets fire, stock + FBR run
// their pay-chokepoint effects.
// ---------------------------------------------------------------------------

export async function confirmSelfOrder(
  client: PoolClient,
  session: SessionClaims,
  orderId: string,
) {
  const res = await client.query("SELECT * FROM orders WHERE id = $1", [orderId]);
  const order = res.rows[0];
  if (!order) return fail(404, { error: "Order not found" });
  if (!isSelfOrder(order)) {
    return fail(400, { error: "This is not a staff self order", code: "NOT_SELF_ORDER" });
  }
  if (order.self_status !== "pending" || order.status !== "open") {
    return fail(409, {
      error: `This self order is not waiting for confirmation (status ${order.status}, self ${order.self_status})`,
      code: "NOT_PENDING",
    });
  }
  // A self order is a salary deduction against its creator — the
  // creator can never be its own approver, even when their role is a
  // decide role (a cashier's own order waits for another cashier, a
  // supervisor or the owner).
  if (order.staff_self_by === session.userId) {
    return fail(403, {
      error: "You cannot confirm your own self order — another cashier, a supervisor or the owner must decide it.",
      code: "SELF_ORDER_OWN_DECIDE",
    });
  }
  const tender = await ensureSelfOrderTender(client, session.tenantId);
  const total = num(order.grand_total_paisa);
  await client.query(
    `INSERT INTO order_payments
       (tenant_id, order_id, payment_method_id, method_name_snapshot,
        method_type_snapshot, amount_paisa, tendered_paisa, change_paisa, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$6,0,$7)`,
    [
      session.tenantId,
      orderId,
      tender.id,
      SELF_ORDER_TENDER_NAME,
      SELF_ORDER_TENDER_TYPE,
      total,
      session.userId,
    ],
  );
  await client.query(
    `UPDATE orders
        SET status = 'paid', paid_at = now(),
            self_status = 'confirmed',
            self_decided_by = $2, self_decided_at = now(),
            updated_at = now()
      WHERE id = $1`,
    [orderId, session.userId],
  );
  // A CONVERTED self order (convertOrderToSelfOrder) already has
  // its kitchen tickets — they were fired when the bill was saved
  // as a regular order, and the kitchen may already be cooking it.
  // createTicketsForRound is conflict-safe (ON CONFLICT DO
  // NOTHING), so the call below creates nothing for such an order;
  // the pre-count lets the confirm report the tickets as
  // PRE-EXISTING, and the till then presents the confirm-time slip
  // set as a REPRINT — the kitchen must not cook the order twice.
  const preTickets = await client.query<{ n: number }>(
    "SELECT COUNT(*)::int AS n FROM kot_tickets WHERE order_id = $1",
    [orderId],
  );
  const ticketsPreexisting = (preTickets.rows[0]?.n ?? 0) > 0;
  // THE moment the kitchen learns about this order — the same ticket
  // path as every other order (the online-acceptance precedent).
  const tickets = await createTicketsForRound(
    client,
    session.tenantId,
    { id: orderId, branch_id: order.branch_id },
    1,
  );
  // The pay chokepoint's other two effects, in this transaction:
  // recipe stock leaves the shelf, and the fiscal invoice is
  // allocated exactly like any other paid sale.
  await deductStockForPaidOrder(client, session, orderId);
  await applyFbrForPaidOrder(client, session, orderId);
  await audit(client, session, "order.self_confirm", "order", orderId, {
    order_number: order.order_number,
    grand_total_paisa: total,
    staff_self_by: order.staff_self_by,
    staff_self_name: order.staff_self_name,
    tender: SELF_ORDER_TENDER_NAME,
    tickets: tickets.length,
    tickets_preexisting: ticketsPreexisting,
  });
  const detail = await fetchOrderDetail(client, orderId);
  return { order: detail, tickets, ticketsPreexisting };
}

// ---------------------------------------------------------------------------
// Reject — terminal, never a sale, kept on the record with the
// decider + reason (audit_log carries the same trail).
// ---------------------------------------------------------------------------

export async function rejectSelfOrder(
  client: PoolClient,
  session: SessionClaims,
  orderId: string,
  reason: string | null,
) {
  const res = await client.query("SELECT * FROM orders WHERE id = $1", [orderId]);
  const order = res.rows[0];
  if (!order) return fail(404, { error: "Order not found" });
  if (!isSelfOrder(order)) {
    return fail(400, { error: "This is not a staff self order", code: "NOT_SELF_ORDER" });
  }
  if (order.self_status !== "pending" || order.status !== "open") {
    return fail(409, {
      error: `This self order is not waiting for confirmation (status ${order.status}, self ${order.self_status})`,
      code: "NOT_PENDING",
    });
  }
  if (order.staff_self_by === session.userId) {
    return fail(403, {
      error: "You cannot reject your own self order — another cashier, a supervisor or the owner must decide it.",
      code: "SELF_ORDER_OWN_DECIDE",
    });
  }
  await client.query(
    `UPDATE orders
        SET status = 'rejected', self_status = 'rejected',
            self_reject_reason = $2,
            self_decided_by = $3, self_decided_at = now(),
            updated_at = now()
      WHERE id = $1`,
    [orderId, reason, session.userId],
  );
  // Belt and braces, the online-reject precedent: a pending order has
  // no tickets by construction, but a live one must never cook.
  await cancelLiveTickets(client, orderId);
  await audit(client, session, "order.self_reject", "order", orderId, {
    order_number: order.order_number,
    staff_self_by: order.staff_self_by,
    staff_self_name: order.staff_self_name,
    reason,
  });
  const detail = await fetchOrderDetail(client, orderId);
  return { order: detail };
}

// ---------------------------------------------------------------------------
// Reads — queue (cashier), mine (the staff member), record (owner /
// supervisor). All under the caller's RLS tenant context.
// ---------------------------------------------------------------------------

export interface SelfOrderQueueRow {
  id: string;
  order_number: number;
  branch_id: string;
  type: string;
  table_id: string | null;
  grand_total_paisa: number;
  created_at: string;
  staff_self_by: string;
  staff_self_name: string | null;
  items: { name: string; variant: string | null; qty: number; line_total_paisa: number }[];
}

/** Pending self orders waiting on a branch's cashier, oldest first
 *  (the queue is worked in arrival order). */
export async function listSelfOrderQueue(
  client: PoolClient,
  branchId: string,
): Promise<SelfOrderQueueRow[]> {
  const res = await client.query(
    `SELECT o.id, o.order_number, o.branch_id, o.type, o.table_id,
            o.grand_total_paisa, o.created_at::text AS created_at,
            o.staff_self_by, o.staff_self_name,
            COALESCE((
              SELECT jsonb_agg(jsonb_build_object(
                       'name', i.name_snapshot,
                       'variant', i.variant_name_snapshot,
                       'qty', i.qty,
                       'line_total_paisa', i.line_total_paisa)
                     ORDER BY i.sort_order, i.created_at)
                FROM order_items i
               WHERE i.order_id = o.id AND i.is_voided = false
            ), '[]'::jsonb) AS items
       FROM orders o
      WHERE o.branch_id = $1 AND o.self_status = 'pending' AND o.status = 'open'
      ORDER BY o.created_at ASC`,
    [branchId],
  );
  return res.rows.map((r) => ({
    ...r,
    grand_total_paisa: num(r.grand_total_paisa),
    items: (r.items as SelfOrderQueueRow["items"]) ?? [],
  }));
}

/** The staff member's own self orders in one payroll period
 *  (trading-day month — the stored trading_day already carries the
 *  calendar-day rule, so the bucket is exact). */
export async function listMySelfOrders(
  client: PoolClient,
  userId: string,
  period: string,
) {
  const res = await client.query(
    `SELECT * FROM orders
      WHERE staff_self_by = $1
        AND to_char(trading_day, 'YYYY-MM') = $2
      ORDER BY created_at DESC`,
    [userId, period],
  );
  return res.rows;
}

// ---------------------------------------------------------------------------
// Dues — the salary side. A due exists only while its order stands
// confirmed AND paid and is not yet fully settled by a finalized
// salary sheet (the tracked-advance balance definition, 031).
// ---------------------------------------------------------------------------

export interface SelfOrderBalance {
  id: string;
  outstanding_paisa: number;
}

/** One staff member's unsettled confirmed self orders, oldest first
 *  — the FIFO the salary-sheet finalize settles against. When
 *  `period` (a sheet month, 'YYYY-MM') is given, only orders whose
 *  trading-day month is ON OR BEFORE that month count — the month
 *  rule (Audit v2 #17): a self-order due from a later month is
 *  never swept into an earlier sheet. Omitted = the whole
 *  outstanding balance (the "owed right now" views). */
export async function openSelfOrderBalancesFifo(
  client: PoolClient,
  userId: string,
  period?: string | null,
): Promise<SelfOrderBalance[]> {
  const values: unknown[] = [userId];
  let periodFilter = "";
  if (period) {
    values.push(period);
    periodFilter = ` AND to_char(o.trading_day, 'YYYY-MM') <= $${values.length}`;
  }
  const res = await client.query<{ id: string; outstanding: string | number }>(
    `SELECT o.id,
            (o.grand_total_paisa - COALESCE(s.settled, 0))::bigint AS outstanding
       FROM orders o
       LEFT JOIN (
         SELECT order_id, sum(amount_paisa) AS settled
           FROM staff_self_order_settlements GROUP BY order_id
       ) s ON s.order_id = o.id
      WHERE o.staff_self_by = $1
        AND o.self_status = 'confirmed' AND o.status = 'paid'
        AND o.grand_total_paisa - COALESCE(s.settled, 0) > 0
        ${periodFilter}
      ORDER BY o.created_at, o.id`,
    values,
  );
  return res.rows.map((r) => ({ id: r.id, outstanding_paisa: num(r.outstanding) }));
}

/** Total self-order balance still owed by a staff member right now.
 *  With `period`, only dues due by that sheet month count (the
 *  month rule — see openSelfOrderBalancesFifo). */
export async function outstandingSelfOrderPaisa(
  client: PoolClient,
  userId: string,
  period?: string | null,
): Promise<number> {
  const open = await openSelfOrderBalancesFifo(client, userId, period);
  return open.reduce((sum, o) => sum + o.outstanding_paisa, 0);
}

export interface SelfOrderRecordRow {
  user_id: string;
  staff_self_name: string | null;
  full_name: string;
  staff_code: string | null;
  role_name: string | null;
  confirmed_orders: number;
  confirmed_paisa: number;
  pending_orders: number;
  pending_paisa: number;
  rejected_orders: number;
  /** Settled by finalized sheets OF THIS PERIOD. */
  settled_paisa: number;
  /** Still owed right now, all periods. A sheet draws only the part
   *  due by its own month (the month rule, Audit v2 #17), so this
   *  is the "owed back" total, not any one sheet's take. */
  outstanding_paisa: number;
}

/** The owner's per-staff record for one period: whose self orders,
 *  how much, what is already settled and what is still owed. */
export async function selfOrderRecordForPeriod(
  client: PoolClient,
  period: string,
): Promise<SelfOrderRecordRow[]> {
  const agg = await client.query(
    `SELECT o.staff_self_by AS user_id,
            max(o.staff_self_name) AS staff_self_name,
            u.full_name, u.staff_code, lower(r.name) AS role_name,
            count(*) FILTER (WHERE o.self_status = 'confirmed' AND o.status = 'paid')::int AS confirmed_orders,
            COALESCE(sum(o.grand_total_paisa) FILTER (WHERE o.self_status = 'confirmed' AND o.status = 'paid'), 0)::bigint AS confirmed_paisa,
            count(*) FILTER (WHERE o.self_status = 'pending')::int AS pending_orders,
            COALESCE(sum(o.grand_total_paisa) FILTER (WHERE o.self_status = 'pending'), 0)::bigint AS pending_paisa,
            count(*) FILTER (WHERE o.self_status = 'rejected')::int AS rejected_orders
       FROM orders o
       JOIN users u ON u.id = o.staff_self_by
       LEFT JOIN roles r ON r.id = u.role_id
      WHERE o.staff_self_by IS NOT NULL
        AND to_char(o.trading_day, 'YYYY-MM') = $1
      GROUP BY o.staff_self_by, u.full_name, u.staff_code, r.name
      ORDER BY confirmed_paisa DESC, u.full_name`,
    [period],
  );
  const settled = await client.query<{ user_id: string; settled: string | number }>(
    `SELECT o.staff_self_by AS user_id, sum(s.amount_paisa)::bigint AS settled
       FROM staff_self_order_settlements s
       JOIN orders o ON o.id = s.order_id
       JOIN salary_sheets sh ON sh.id = s.sheet_id
      WHERE sh.period = $1
      GROUP BY o.staff_self_by`,
    [period],
  );
  const outstanding = await client.query<{ user_id: string; owed: string | number }>(
    `SELECT o.staff_self_by AS user_id,
            sum(o.grand_total_paisa - COALESCE(st.settled, 0))::bigint AS owed
       FROM orders o
       LEFT JOIN (
         SELECT order_id, sum(amount_paisa) AS settled
           FROM staff_self_order_settlements GROUP BY order_id
       ) st ON st.order_id = o.id
      WHERE o.self_status = 'confirmed' AND o.status = 'paid'
      GROUP BY o.staff_self_by`,
  );
  const settledBy = new Map(settled.rows.map((r) => [r.user_id, num(r.settled)]));
  const owedBy = new Map(outstanding.rows.map((r) => [r.user_id, num(r.owed)]));
  return agg.rows.map((r) => ({
    user_id: r.user_id,
    staff_self_name: r.staff_self_name,
    full_name: r.full_name,
    staff_code: r.staff_code,
    role_name: r.role_name,
    confirmed_orders: num(r.confirmed_orders),
    confirmed_paisa: num(r.confirmed_paisa),
    pending_orders: num(r.pending_orders),
    pending_paisa: num(r.pending_paisa),
    rejected_orders: num(r.rejected_orders),
    settled_paisa: settledBy.get(r.user_id) ?? 0,
    outstanding_paisa: owedBy.get(r.user_id) ?? 0,
  }));
}
