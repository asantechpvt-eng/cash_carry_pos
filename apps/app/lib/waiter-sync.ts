// Waiter offline sync — the server half of the waiter outbox
// (lib/waiter-offline.ts). POST /api/waiter/orders/sync drains it.
//
// A waiter order is an UNPAID dine-in order, not a sale: the sync
// replays the ONLINE waiter create/round routes' own machinery
// (prepareOrder / persistNewOrder / appendRoundToOrder) instead of
// the till sale sync's snapshot replay — the server re-prices the
// op's lines from the live menu (the waiter rings menu items at
// menu prices only; the op's price snapshots are the device's
// display data, never the server's truth).
//
// Idempotency, per op kind:
//   * waiter_order — orders.client_ref (006). A re-sent op returns
//     the existing order; a duplicate order is physically
//     impossible. The whole op (create + all its rounds) runs in
//     ONE transaction, so a failure anywhere rolls the order back
//     whole — there is never a half-synced order.
//   * waiter_round — the round's clientRef, stamped on its
//     kot_tickets (migration 086). A replay answers duplicate.
//
// Refusals, and which ones retry:
//   * RETRYABLE (the op stays queued, drains again on its own):
//     NO_OPEN_SESSION (no drawer open at the branch yet — the
//     cashier opens one and the order lands), SESSION_CLOSED (the
//     order's drawer closed), ORDER_NOT_SYNCED (a round whose
//     order op has not landed yet — it lands behind it),
//     INTERNAL (an unexpected error — never blame the op).
//   * HARD (retryable: false — the op is kept visible under "Needs
//     attention", out of auto-drains, until a human retries or
//     discards it): BAD_OP (malformed op), BRANCH/TABLE/CUSTOMER
//     not found, a line the menu no longer carries (the waiter
//     re-rings — an unpaid order can be re-rung; a paid sale could
//     not, which is why the till's policy differs), an order that
//     is paid/voided and cannot take rounds.
// A reservation link that went stale while offline is DROPPED,
// never a hard rejection (the order is created unlinked and the
// drop is audited — the desk can link it by hand).
import type { PoolClient } from "pg";
import { audit, type SessionClaims } from "@/lib/api";
import { resolveOfflineCustomer } from "@/lib/customers";
import { emitTenantEvent } from "@/lib/realtime";
import {
  parseWaiterOp,
  waiterOpServerLines,
  type WaiterOfflineOp,
  type WaiterOrderOp,
  type WaiterRoundOp,
} from "@/lib/waiter-offline";
import type { SyncResultItem } from "@/lib/outbox";
import {
  appendRoundToOrder,
  findBranchOpenSession,
  isFailure,
  persistNewOrder,
  prepareOrder,
  fetchOrderDetail,
  type ApiFailure,
} from "@/lib/till";
import { resolveCreatorWaiterId, validateWaiterLines } from "@/lib/waiter-logic";
import type { KotTicketRow } from "@/lib/kot";

export interface WaiterSyncOutcome {
  verdict: SyncResultItem;
  detail?: NonNullable<Awaited<ReturnType<typeof fetchOrderDetail>>>;
  tickets?: KotTicketRow[];
  round?: number;
  alreadyExisted: boolean;
}

function err(
  clientRef: string,
  code: string,
  error: string,
  retryable: boolean,
): WaiterSyncOutcome {
  return {
    verdict: { clientRef, status: "error", code, error, retryable },
    alreadyExisted: false,
  };
}

function isUuid(v: unknown): v is string {
  return (
    typeof v === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)
  );
}

async function syncWaiterOrder(
  client: PoolClient,
  session: SessionClaims,
  op: WaiterOrderOp,
): Promise<WaiterSyncOutcome> {
  // --- Idempotency: this client_ref already landed? -----------------------
  const existing = await client.query<{ id: string; order_number: number }>(
    "SELECT id, order_number FROM orders WHERE client_ref = $1",
    [op.clientRef],
  );
  if (existing.rows[0]) {
    const detail = await fetchOrderDetail(client, existing.rows[0].id);
    return {
      verdict: {
        clientRef: op.clientRef,
        status: "duplicate",
        orderId: existing.rows[0].id,
        orderNumber: existing.rows[0].order_number,
      },
      detail,
      tickets: [],
      alreadyExisted: true,
    };
  }

  const branch = await client.query(
    "SELECT id FROM branches WHERE id = $1 AND is_active = true",
    [op.branchId],
  );
  if (branch.rowCount === 0) {
    return err(op.clientRef, "BRANCH_NOT_FOUND", "Branch not found", false);
  }
  const table = await client.query(
    "SELECT id FROM dining_tables WHERE id = $1 AND branch_id = $2 AND is_active = true",
    [op.tableId, op.branchId],
  );
  if (table.rowCount === 0) {
    return err(op.clientRef, "TABLE_NOT_FOUND", "Table not found in this branch", false);
  }
  // The op's lines are ids-only by the time they reach the server
  // (waiterOpServerLines strips the device's price snapshots) —
  // validate them exactly like the online route validates its body.
  for (let r = 0; r < op.rounds.length; r++) {
    const linesError = validateWaiterLines(waiterOpServerLines(op.rounds[r]));
    if (linesError) {
      return err(op.clientRef, "BAD_LINES", `Round ${r + 1}: ${linesError}`, false);
    }
  }

  // Customer: a known id is re-validated; a name+phone captured
  // offline match-or-creates at sync (the till's resolveOfflineCustomer).
  let customerId: string | null = null;
  let customerAction: string | null = null;
  if (op.customerId) {
    const c = await client.query(
      "SELECT id FROM customers WHERE id = $1 AND is_active = true AND merged_into_id IS NULL",
      [op.customerId],
    );
    if (c.rowCount === 0) {
      return err(op.clientRef, "CUSTOMER_NOT_FOUND", "Customer not found", false);
    }
    customerId = op.customerId;
  } else if (op.customerName || op.customerPhone) {
    const resolved = await resolveOfflineCustomer(client, session.tenantId, {
      name: op.customerName ?? "",
      phone: op.customerPhone ?? null,
    });
    customerId = resolved.customerId;
    customerAction = resolved.action;
  }

  // The drawer: a waiter order still needs the cashier's open
  // session to attach the bill to (the online route's 409). At
  // sync that is a RETRYABLE refusal — the cashier opens the
  // drawer and the queued order lands on the next drain, never a
  // hard failure the waiter must re-ring.
  const till = await findBranchOpenSession(client, op.branchId);
  if (!till) {
    return err(
      op.clientRef,
      "NO_OPEN_SESSION",
      "No till session is open at this branch — a cashier must open the drawer before this order can sync",
      true,
    );
  }

  // Reservations (025): a stale seat link is dropped, never a hard
  // rejection — the order is created unlinked and the drop is
  // audited for the desk.
  let reservationId = op.reservationId;
  let reservationDropped = false;
  if (reservationId) {
    const booking = await client.query(
      `SELECT status, table_id, branch_id, seated_order_id
         FROM reservations WHERE id = $1`,
      [reservationId],
    );
    const b = booking.rows[0];
    if (
      !b ||
      b.status !== "seated" ||
      b.seated_order_id !== null ||
      b.table_id !== op.tableId ||
      b.branch_id !== op.branchId
    ) {
      reservationId = null;
      reservationDropped = true;
    }
  }

  // Round 1 opens the order — the online create's own machinery,
  // priced from the live menu at sync time.
  const prepared = await prepareOrder(
    client,
    { lines: waiterOpServerLines(op.rounds[0]), customerId },
    "dine_in",
  );
  if (isFailure(prepared)) {
    const p = prepared.payload as { error?: unknown; code?: unknown };
    return err(
      op.clientRef,
      typeof p.code === "string" ? p.code : "PREPARE_FAILED",
      typeof p.error === "string"
        ? p.error
        : "The order could not be priced from the menu",
      false,
    );
  }
  const creatorWaiterId = await resolveCreatorWaiterId(client, session.userId);
  const persisted = await persistNewOrder(client, session, {
    branchId: op.branchId,
    tillSessionId: till.id as string,
    type: "dine_in",
    tableId: op.tableId,
    customerId,
    status: "open",
    source: "waiter",
    orderContext: creatorWaiterId ? { waiter_user_id: creatorWaiterId } : null,
    prepared,
  });
  // Stamp the idempotency key persistNewOrder does not take: the
  // order is now findable by client_ref, and marked as synced
  // from offline for the flags/reporting the till's ops carry.
  await client.query(
    "UPDATE orders SET client_ref = $1, synced_from_offline = true WHERE id = $2",
    [op.clientRef, persisted.detail.id],
  );
  if (reservationId) {
    const linked = await client.query(
      `UPDATE reservations
          SET seated_order_id = $2, updated_at = now()
        WHERE id = $1 AND seated_order_id IS NULL`,
      [reservationId, persisted.detail.id],
    );
    if (linked.rowCount !== 1) {
      // Pre-validated above; reaching this means a race — roll
      // the whole thing back (throwing inside withTenant) rather
      // than leave an order the booking book doesn't know about.
      throw new Error("Reservation link failed after order create");
    }
  }

  // Rounds 2..n append in send order, through the same helper the
  // online rounds route runs.
  let tickets = persisted.tickets;
  let detail = persisted.detail;
  for (let r = 1; r < op.rounds.length; r++) {
    const appended = await appendRoundToOrder(
      client,
      session,
      {
        id: detail.id,
        type: detail.type,
        order_number: detail.order_number,
        branch_id: detail.branch_id,
        customer_id: detail.customer_id ?? null,
        discount_rule_id: detail.discount_rule_id ?? null,
        discount_reason_id: detail.discount_reason_id ?? null,
        discount_total_paisa: detail.discount_total_paisa,
        discount_approved_by: detail.discount_approved_by ?? null,
        discount_source: detail.discount_source ?? null,
        delivery_fee_paisa: detail.delivery_fee_paisa ?? 0,
        service_percent_override: detail.service_percent_override ?? null,
        tax_percent_override: detail.tax_percent_override ?? null,
      },
      waiterOpServerLines(op.rounds[r]),
      { offline: true },
    );
    if (isFailure(appended)) {
      // The whole op is one transaction: returning a failure here
      // rolls the create back too — a half-synced order never lands.
      const p = (appended as ApiFailure).payload as { error?: unknown; code?: unknown };
      return err(
        op.clientRef,
        typeof p.code === "string" ? p.code : "ROUND_FAILED",
        typeof p.error === "string" ? p.error : `Round ${r + 1} could not be added`,
        false,
      );
    }
    detail = appended.detail;
    tickets = [...tickets, ...appended.tickets];
  }

  if (customerAction === "create" && customerId) {
    await audit(client, session, "customer.created_from_offline", "customer", customerId, {
      order_id: detail.id,
      name: op.customerName,
      phone: op.customerPhone,
    });
  }
  if (reservationDropped) {
    await audit(client, session, "waiter.sync_reservation_dropped", "order", detail.id, {
      client_ref: op.clientRef,
      reservation_id: op.reservationId,
      reason: "Booking was no longer waiting to be seated on this table — order created unlinked",
    });
  }
  await audit(client, session, "order.sync", "order", detail.id, {
    client_ref: op.clientRef,
    order_number: detail.order_number,
    offline: true,
    via: "waiter",
    sold_at: op.soldAt,
    grand_total_paisa: detail.grand_total_paisa,
    rounds: op.rounds.length,
    tickets: tickets.length,
    customer_action: customerAction,
  });
  return {
    verdict: {
      clientRef: op.clientRef,
      status: "created",
      orderId: detail.id,
      orderNumber: detail.order_number,
    },
    detail,
    tickets,
    alreadyExisted: false,
  };
}

async function syncWaiterRound(
  client: PoolClient,
  session: SessionClaims,
  op: WaiterRoundOp,
): Promise<WaiterSyncOutcome> {
  // --- Idempotency: this round's tickets already exist? -------------------
  const stamped = await client.query(
    "SELECT order_id FROM kot_tickets WHERE order_id = $1 AND client_ref = $2 LIMIT 1",
    [op.orderId, op.clientRef],
  );
  if (stamped.rows[0]) {
    const order = await client.query<{ order_number: number }>(
      "SELECT order_number FROM orders WHERE id = $1",
      [op.orderId],
    );
    const detail = await fetchOrderDetail(client, op.orderId);
    return {
      verdict: {
        clientRef: op.clientRef,
        status: "duplicate",
        orderId: op.orderId,
        orderNumber: order.rows[0]?.order_number ?? op.orderNumber,
      },
      detail,
      tickets: [],
      alreadyExisted: true,
    };
  }

  // Lock the order row first: two appends to the same order
  // serialise here, so the round number and the client_ref check
  // above cannot race each other.
  const existing = await client.query(
    "SELECT * FROM orders WHERE id = $1 FOR UPDATE",
    [op.orderId],
  );
  const order = existing.rows[0];
  if (!order) {
    // The order op ahead of this round has not landed yet (or the
    // order was deleted): RETRYABLE — the round syncs behind its
    // order on a later drain, never a hard failure.
    return err(
      op.clientRef,
      "ORDER_NOT_SYNCED",
      "The order hasn't synced yet — this round will sync after it",
      true,
    );
  }
  if (order.status !== "open" && order.status !== "held") {
    return err(
      op.clientRef,
      "ORDER_CLOSED",
      `A ${order.status} order cannot take new rounds`,
      false,
    );
  }
  const till = await client.query(
    "SELECT status FROM till_sessions WHERE id = $1",
    [order.till_session_id],
  );
  if (till.rows[0]?.status !== "open") {
    return err(
      op.clientRef,
      "SESSION_CLOSED",
      "The till session for this order is closed",
      true,
    );
  }
  const linesError = validateWaiterLines(waiterOpServerLines(op.lines));
  if (linesError) {
    return err(op.clientRef, "BAD_LINES", linesError, false);
  }
  const appended = await appendRoundToOrder(
    client,
    session,
    order,
    waiterOpServerLines(op.lines),
    { clientRef: op.clientRef, offline: true },
  );
  if (isFailure(appended)) {
    const p = (appended as ApiFailure).payload as { error?: unknown; code?: unknown };
    return err(
      op.clientRef,
      typeof p.code === "string" ? p.code : "ROUND_FAILED",
      typeof p.error === "string" ? p.error : "The round could not be added",
      false,
    );
  }
  await audit(client, session, "order.sync", "order", order.id, {
    client_ref: op.clientRef,
    order_number: order.order_number,
    offline: true,
    via: "waiter_round",
    round: appended.round,
    grand_total_paisa: appended.detail.grand_total_paisa,
  });
  return {
    verdict: {
      clientRef: op.clientRef,
      status: "created",
      orderId: order.id,
      orderNumber: order.order_number,
    },
    detail: appended.detail,
    tickets: appended.tickets,
    round: appended.round,
    alreadyExisted: false,
  };
}

/** Sync ONE waiter op inside the caller's tenant transaction.
 *  The route loops ops in submission order and maps the outcome
 *  to the per-op verdict + doorbell events. */
export async function syncWaiterOp(
  client: PoolClient,
  session: SessionClaims,
  rawOp: unknown,
): Promise<WaiterSyncOutcome> {
  const parsed = parseWaiterOp(rawOp);
  if ("error" in parsed) {
    const clientRef =
      rawOp && typeof rawOp === "object" && isUuid((rawOp as { clientRef?: unknown }).clientRef)
        ? ((rawOp as { clientRef: string }).clientRef)
        : "unknown";
    return err(clientRef, parsed.code, parsed.error, false);
  }
  const op: WaiterOfflineOp = parsed.op;
  if (op.kind === "waiter_order") return syncWaiterOrder(client, session, op);
  return syncWaiterRound(client, session, op);
}

/** Doorbell events for a synced op, mirroring the online routes —
 *  called by the route AFTER the op's transaction commits. */
export async function emitWaiterSyncEvents(
  tenantId: string,
  actorUserId: string,
  op: WaiterOfflineOp,
  outcome: WaiterSyncOutcome,
): Promise<void> {
  if (outcome.alreadyExisted || !outcome.detail) return;
  const detail = outcome.detail;
  const tickets = outcome.tickets ?? [];
  if (op.kind === "waiter_order") {
    await emitTenantEvent(tenantId, "order.created", {
      orderId: detail.id,
      orderNumber: detail.order_number,
      branchId: detail.branch_id,
      status: detail.status,
      via: "waiter",
      offline: true,
      actorUserId,
    });
  } else {
    await emitTenantEvent(tenantId, "order.updated", {
      orderId: detail.id,
      branchId: detail.branch_id,
      reason: "round_add",
      round: outcome.round,
      offline: true,
      actorUserId,
    });
  }
  if (tickets.length > 0) {
    await emitTenantEvent(tenantId, "ticket.created", {
      orderId: detail.id,
      orderNumber: detail.order_number,
      branchId: detail.branch_id,
      // Owner order, Oct 24 2026 (no auto-open): see the waiter
      // create route — the till's doorbell skips waiter tickets.
      via: "waiter",
      offline: true,
      actorUserId,
      tickets: tickets.map((t) => ({
        id: t.id,
        stationId: t.station_id,
        stationName: t.station_name,
        round: t.kot_round,
        status: t.status,
      })),
    });
  }
}
