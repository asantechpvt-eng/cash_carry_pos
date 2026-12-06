// Notification system — server core + event producers.
//
// A notification is a ROW, written at the real domain moment inside
// the caller's transaction (fan-out: one row per recipient user, so
// role scoping is by construction — a bell only ever reads rows
// addressed to its owner). Toasts and sounds are presentation over
// the rows (components/NotificationCenter.tsx); a missed popup is
// never a lost alert.
//
// Failure discipline: a notification must NEVER fail a sale, a ticket
// or a booking. Every fan-out runs behind a SAVEPOINT — if the insert
// fails, the notification is rolled back and logged, and the domain
// transaction proceeds untouched.

import type { PoolClient } from "pg";
import {
  dedupeKeyFor,
  mergePrefs,
  pickRecipientIds,
  type NotificationKind,
  type NotificationPrefs,
  type RoleUser,
} from "./notification-kinds.ts";
import { formatPaisa } from "./money.ts";
import { ownerKhataChargeNotice } from "./owner-khata-core.ts";

export type { NotificationKind };

export interface NotificationRow {
  id: string;
  kind: string;
  title: string;
  body: string;
  href: string | null;
  payload: Record<string, unknown>;
  read_at: string | null;
  created_at: string;
}

export interface NotificationSpec {
  kind: NotificationKind;
  title: string;
  body?: string;
  href?: string | null;
  payload?: Record<string, unknown>;
  /** Sweep dedupe subject — when set, one row per (user, kind,
   *  subject) ever (unique partial index + ON CONFLICT DO NOTHING). */
  dedupeSubject?: string;
}

/* ------------------------- recipient lookup ------------------------ */

/** Active users of the tenant with their (lowercased) role names —
 *  the fan-out address book. RLS scopes the read to the tenant; the
 *  explicit tenant_id filter is belt-and-braces for a table whose
 *  rows carry the tenant on their face. */
export async function activeUsersByRole(
  client: PoolClient,
  tenantId: string,
): Promise<RoleUser[]> {
  const res = await client.query<{ id: string; role: string | null }>(
    `SELECT u.id, lower(r.name) AS role
       FROM users u
       LEFT JOIN roles r ON r.id = u.role_id
      WHERE u.tenant_id = $1 AND u.is_active = true`,
    [tenantId],
  );
  return res.rows
    .filter((r) => typeof r.role === "string")
    .map((r) => ({ id: r.id, role: r.role as string }));
}

/* --------------------------- fan-out write ------------------------- */

let savepointSeq = 0;

/** Insert one row per recipient. Returns the user ids a row was
 *  ACTUALLY created for (dedupe conflicts return nobody), or [] on
 *  any failure — the caller's transaction is never poisoned. */
export async function createNotifications(
  client: PoolClient,
  tenantId: string,
  spec: NotificationSpec,
  recipientUserIds: string[],
): Promise<string[]> {
  const recipients = [...new Set(recipientUserIds)];
  if (recipients.length === 0) return [];
  const sp = `asantech_notif_${++savepointSeq}`;
  try {
    await client.query(`SAVEPOINT ${sp}`);
    const payload = {
      ...(spec.payload ?? {}),
      ...(spec.dedupeSubject ? { dedupe: spec.dedupeSubject } : {}),
    };
    const dedupeKey = spec.dedupeSubject
      ? dedupeKeyFor(spec.kind, spec.dedupeSubject)
      : null;
    const values: unknown[] = [tenantId, spec.kind, spec.title, spec.body ?? "", spec.href ?? null, JSON.stringify(payload), dedupeKey];
    const rowsSql = recipients
      .map((uid, i) => {
        values.push(uid);
        return `($1, $${values.length}, $2, $3, $4, $5, $6::jsonb, $7)`;
      })
      .join(", ");
    const res = await client.query<{ user_id: string }>(
      `INSERT INTO notifications
         (tenant_id, user_id, kind, title, body, href, payload, dedupe_key)
       VALUES ${rowsSql}
       ON CONFLICT (tenant_id, user_id, dedupe_key)
         WHERE dedupe_key IS NOT NULL
         DO NOTHING
       RETURNING user_id`,
      values,
    );
    await client.query(`RELEASE SAVEPOINT ${sp}`);
    return res.rows.map((r) => r.user_id);
  } catch (err) {
    try {
      await client.query(`ROLLBACK TO SAVEPOINT ${sp}`);
      await client.query(`RELEASE SAVEPOINT ${sp}`);
    } catch {
      /* the transaction itself is gone — nothing more to protect */
    }
    console.error(
      `[notifications] fan-out for kind=${spec.kind} failed (dropped):`,
      err,
    );
    return [];
  }
}

/** Fan out to every active user holding one of `roles`, minus the
 *  acting user. Returns the user ids rows were created for. */
export async function notifyRoles(
  client: PoolClient,
  tenantId: string,
  roles: readonly string[],
  spec: NotificationSpec,
  excludeUserId?: string | null,
): Promise<string[]> {
  const users = await activeUsersByRole(client, tenantId);
  const ids = pickRecipientIds(users, roles, excludeUserId);
  return createNotifications(client, tenantId, spec, ids);
}

/* ------------------------- order audience -------------------------- */

export interface OrderAudience {
  waiterUserId: string | null;
  /** The cashier who owns the order: its till session's opener, else
   *  the creator when the creator is a cashier. */
  cashierUserId: string | null;
  createdBy: string | null;
}

const UUID_RE = /^[0-9a-fA-F-]{36}$/;

/** Who an order "belongs" to for ready/rider notifications: the
 *  waiter (order_context waiter, else a waiter creator) and the
 *  till-session cashier. */
export async function orderAudience(
  client: PoolClient,
  orderId: string,
): Promise<OrderAudience | null> {
  const res = await client.query<{
    created_by: string;
    ctx_waiter: string | null;
    session_cashier: string | null;
    creator_role: string | null;
  }>(
    `SELECT o.created_by,
            o.order_context->>'waiter_user_id' AS ctx_waiter,
            s.opened_by AS session_cashier,
            lower(cr.name) AS creator_role
       FROM orders o
       LEFT JOIN till_sessions s ON s.id = o.till_session_id
       LEFT JOIN users cu ON cu.id = o.created_by
       LEFT JOIN roles cr ON cr.id = cu.role_id
      WHERE o.id = $1`,
    [orderId],
  );
  const r = res.rows[0];
  if (!r) return null;
  const waiterUserId =
    r.ctx_waiter && UUID_RE.test(r.ctx_waiter)
      ? r.ctx_waiter
      : r.creator_role === "waiter"
        ? r.created_by
        : null;
  const cashierUserId =
    r.session_cashier ??
    (r.creator_role === "cashier" ? r.created_by : null);
  return { waiterUserId, cashierUserId, createdBy: r.created_by };
}

/* ----------------------------- producers --------------------------- */

const orderHref = (orderId: string) => `/orders?order=${orderId}`;

/** 1 — a web-store order arrived (pending). → cashier + owner. */
export async function notifyOnlineOrder(
  client: PoolClient,
  tenantId: string,
  args: { orderId: string; orderNumber: number },
): Promise<string[]> {
  return notifyRoles(client, tenantId, ["cashier", "owner"], {
    kind: "online_order",
    title: `New online order #${args.orderNumber}`,
    body: "A web-store order just arrived — review it in Orders.",
    href: orderHref(args.orderId),
    payload: { order_id: args.orderId, order_number: args.orderNumber },
  });
}

/** 1b — a staff self order arrived (pending). → the roles that work
 *  the cashier queue (cashier + supervisor + owner), minus the staff
 *  member who punched it: their next action is the queue decision. */
export async function notifySelfOrderPending(
  client: PoolClient,
  tenantId: string,
  args: {
    orderId: string;
    orderNumber: number;
    staffName: string | null;
    amountPaisa: number;
    actorUserId?: string | null;
  },
): Promise<string[]> {
  return notifyRoles(
    client,
    tenantId,
    ["cashier", "supervisor", "owner"],
    {
      kind: "staff_self_order_pending",
      title: `Staff self order #${args.orderNumber} — awaiting confirmation`,
      body: `${args.staffName ?? "A staff member"} punched a self order of ${formatPaisa(args.amountPaisa)} — confirm or reject it in the Staff Self Orders queue on the till.`,
      href: "/till",
      payload: {
        order_id: args.orderId,
        order_number: args.orderNumber,
        amount_paisa: args.amountPaisa,
        state: "pending",
      },
    },
    args.actorUserId,
  );
}

/** 1c — a staff self order was decided. → the staff member who
 *  punched it (and only them): confirmed means the amount now stands
 *  against their salary; rejected means it never became a sale. */
export async function notifySelfOrderDecided(
  client: PoolClient,
  tenantId: string,
  args: {
    orderId: string;
    orderNumber: number;
    staffUserId: string;
    decided: "confirmed" | "rejected";
    amountPaisa: number;
    reason?: string | null;
  },
): Promise<string[]> {
  const confirmed = args.decided === "confirmed";
  return createNotifications(
    client,
    tenantId,
    {
      kind: "staff_self_order_decided",
      title: confirmed
        ? `Your self order #${args.orderNumber} was confirmed`
        : `Your self order #${args.orderNumber} was rejected`,
      body: confirmed
        ? `${formatPaisa(args.amountPaisa)} is recorded as a staff self order — it will be deducted from your salary.`
        : `It was not added to the record.${args.reason ? ` Reason: ${args.reason}` : ""}`,
      href: "/self-orders",
      payload: {
        order_id: args.orderId,
        order_number: args.orderNumber,
        amount_paisa: args.amountPaisa,
        state: args.decided,
      },
    },
    [args.staffUserId],
  );
}

/** 1d — a CASHIER charged a bill to the owner's personal khata. →
 *  owner role only, the moment it happens (the pay route): nothing is
 *  ever charged to the owner's name silently. The owner's own charges
 *  never notify (he rang them himself). */
export async function notifyOwnerKhataCharged(
  client: PoolClient,
  tenantId: string,
  args: {
    orderId: string;
    orderNumber: number;
    amountPaisa: number;
    cashierName: string;
    actorUserId?: string | null;
  },
): Promise<string[]> {
  const notice = ownerKhataChargeNotice(
    formatPaisa(args.amountPaisa),
    args.cashierName,
    args.orderNumber,
  );
  return notifyRoles(
    client,
    tenantId,
    ["owner"],
    {
      kind: "owner_khata_charged",
      title: notice.title,
      body: notice.body,
      href: "/self-orders",
      payload: {
        order_id: args.orderId,
        order_number: args.orderNumber,
        amount_paisa: args.amountPaisa,
        cashier_name: args.cashierName,
      },
    },
    args.actorUserId,
  );
}

/** 2 — a KOT round fired (tickets created). → kitchen role. Called
 *  from createTicketsForRound, the one funnel every round passes. */
export async function notifyKdsNew(
  client: PoolClient,
  tenantId: string,
  args: {
    orderId: string;
    orderNumber: number;
    round: number;
    stationNames: string[];
    actorUserId?: string | null;
  },
): Promise<string[]> {
  const stations = [...new Set(args.stationNames)].filter(Boolean);
  return notifyRoles(
    client,
    tenantId,
    ["kitchen"],
    {
      kind: "kds_new",
      title: `New kitchen ticket — Order #${args.orderNumber}`,
      body:
        stations.length > 0
          ? `${stations.join(", ")} · Round ${args.round}`
          : `Round ${args.round} — see the kitchen board.`,
      href: "/kds",
      payload: {
        order_id: args.orderId,
        order_number: args.orderNumber,
        round: args.round,
      },
    },
    args.actorUserId,
  );
}

/** 3 — an order's kitchen work finished. → its waiter + the
 *  till-session cashier who owns it. */
export async function notifyOrderReady(
  client: PoolClient,
  tenantId: string,
  args: {
    orderId: string;
    orderNumber: number;
    actorUserId?: string | null;
  },
): Promise<string[]> {
  const audience = await orderAudience(client, args.orderId);
  if (!audience) return [];
  const ids = [audience.waiterUserId, audience.cashierUserId].filter(
    (v): v is string => typeof v === "string" && v !== args.actorUserId,
  );
  return createNotifications(
    client,
    tenantId,
    {
      kind: "order_ready",
      title: `Order #${args.orderNumber} is ready`,
      body: "The kitchen has finished this order.",
      href: orderHref(args.orderId),
      payload: { order_id: args.orderId, order_number: args.orderNumber },
    },
    ids,
  );
}

/** The audience for kitchen-progress hand-offs (preparing /
 *  served): every cashier-role user of the tenant + the order's own
 *  waiter, minus the acting user. Unlike order_ready (which targets
 *  the one session cashier who owns the bill), these go to the
 *  cashier ROLE — any counter hand can pick the order up. */
async function cashiersPlusWaiter(
  client: PoolClient,
  tenantId: string,
  orderId: string,
  actorUserId?: string | null,
): Promise<string[]> {
  const users = await activeUsersByRole(client, tenantId);
  const ids = pickRecipientIds(users, ["cashier"], actorUserId);
  const audience = await orderAudience(client, orderId);
  const waiter = audience?.waiterUserId ?? null;
  if (waiter && waiter !== actorUserId && !ids.includes(waiter)) {
    ids.push(waiter);
  }
  return ids;
}

/** 3b — the kitchen started work on an order (its first ticket
 *  moved to preparing). → its waiter + the cashier role. Deduped
 *  per order: later rounds starting never re-alert. */
export async function notifyOrderPreparing(
  client: PoolClient,
  tenantId: string,
  args: {
    orderId: string;
    orderNumber: number;
    actorUserId?: string | null;
  },
): Promise<string[]> {
  const ids = await cashiersPlusWaiter(
    client,
    tenantId,
    args.orderId,
    args.actorUserId,
  );
  return createNotifications(
    client,
    tenantId,
    {
      kind: "order_preparing",
      title: `Order #${args.orderNumber} is being prepared`,
      body: "The kitchen has started on this order.",
      href: orderHref(args.orderId),
      payload: { order_id: args.orderId, order_number: args.orderNumber },
      dedupeSubject: args.orderId,
    },
    ids,
  );
}

/** 3c — an order's kitchen work is fully served (every live ticket
 *  served). → its waiter + the cashier role. Deduped per order. */
export async function notifyOrderServed(
  client: PoolClient,
  tenantId: string,
  args: {
    orderId: string;
    orderNumber: number;
    actorUserId?: string | null;
  },
): Promise<string[]> {
  const ids = await cashiersPlusWaiter(
    client,
    tenantId,
    args.orderId,
    args.actorUserId,
  );
  return createNotifications(
    client,
    tenantId,
    {
      kind: "order_served",
      title: `Order #${args.orderNumber} served`,
      body: "The order has been served.",
      href: orderHref(args.orderId),
      payload: { order_id: args.orderId, order_number: args.orderNumber },
      dedupeSubject: args.orderId,
    },
    ids,
  );
}

/** 4a — a rider was assigned. → the rider (+ the ordering cashier
 *  when someone else dispatched it; the dispatcher is the actor and
 *  is never alerted about their own action). */
export async function notifyRiderAssigned(
  client: PoolClient,
  tenantId: string,
  args: {
    orderId: string;
    orderNumber: number;
    riderUserId: string;
    actorUserId: string;
  },
): Promise<string[]> {
  const created: string[] = [];
  if (args.riderUserId !== args.actorUserId) {
    created.push(
      ...(await createNotifications(
        client,
        tenantId,
        {
          kind: "rider_update",
          title: `New delivery — Order #${args.orderNumber}`,
          body: "A delivery was assigned to you.",
          href: orderHref(args.orderId),
          payload: {
            order_id: args.orderId,
            order_number: args.orderNumber,
            event: "assigned",
          },
        },
        [args.riderUserId],
      )),
    );
  }
  const audience = await orderAudience(client, args.orderId);
  const cashier = audience?.cashierUserId ?? audience?.createdBy ?? null;
  if (cashier && cashier !== args.actorUserId && cashier !== args.riderUserId) {
    created.push(
      ...(await createNotifications(
        client,
        tenantId,
        {
          kind: "rider_update",
          title: `Rider assigned — Order #${args.orderNumber}`,
          body: "A rider was assigned to this delivery order.",
          href: orderHref(args.orderId),
          payload: {
            order_id: args.orderId,
            order_number: args.orderNumber,
            event: "assigned",
          },
        },
        [cashier],
      )),
    );
  }
  return created;
}

/** 4b — the rider picked up / delivered. → the ordering cashier (the
 *  rider is the actor and already knows). */
export async function notifyRiderTransition(
  client: PoolClient,
  tenantId: string,
  args: {
    orderId: string;
    orderNumber: number;
    riderUserId: string;
    action: "picked_up" | "delivered";
    actorUserId: string;
  },
): Promise<string[]> {
  const audience = await orderAudience(client, args.orderId);
  const cashier = audience?.cashierUserId ?? audience?.createdBy ?? null;
  const recipients = [args.riderUserId, cashier].filter(
    (v): v is string =>
      typeof v === "string" && v !== args.actorUserId,
  );
  if (recipients.length === 0) return [];
  const delivered = args.action === "delivered";
  return createNotifications(
    client,
    tenantId,
    {
      kind: "rider_update",
      title: delivered
        ? `Order #${args.orderNumber} delivered`
        : `Order #${args.orderNumber} picked up`,
      body: delivered
        ? "The rider has completed this delivery."
        : "The rider has picked up the delivery.",
      href: orderHref(args.orderId),
      payload: {
        order_id: args.orderId,
        order_number: args.orderNumber,
        event: args.action,
      },
    },
    recipients,
  );
}

/** 5a — a booking was taken. → owner + cashier. */
export async function notifyReservationNew(
  client: PoolClient,
  tenantId: string,
  args: {
    reservationId: string;
    guestName: string;
    guests: number;
    reservedForIso: string;
    actorUserId?: string | null;
  },
): Promise<string[]> {
  const when = new Date(args.reservedForIso).toLocaleString("en-PK", {
    timeZone: "Asia/Karachi",
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
  return notifyRoles(
    client,
    tenantId,
    ["owner", "cashier"],
    {
      kind: "reservation_new",
      title: `New reservation — ${args.guestName}`,
      body: `${args.guests} guest${args.guests === 1 ? "" : "s"} · ${when}`,
      href: "/reservations",
      payload: { reservation_id: args.reservationId },
    },
    args.actorUserId,
  );
}

/** 6 — a customer left feedback. → owner + supervisor. The public
 *  feedback POST (app/api/feedback/[slug], feedback module) calls
 *  this in its insert transaction when that branch merges. */
export async function notifyFeedbackNew(
  client: PoolClient,
  tenantId: string,
  args: { rating?: number | null },
): Promise<string[]> {
  return notifyRoles(client, tenantId, ["owner", "supervisor"], {
    kind: "feedback_new",
    title: "New customer feedback",
    body:
      typeof args.rating === "number"
        ? `A customer rated their experience ${args.rating} of 5.`
        : "A customer left feedback — see what they said.",
    href: "/feedback",
    payload: { rating: args.rating ?? null },
  });
}

/** 7 — an order was voided (unpaid) or refunded (paid) under a
 *  supervisor's PIN. → the OWNER role only: voids and refunds are
 *  the money events an owner must never learn about late. The actor
 *  is excluded — an owner voiding their own order does not alert
 *  themselves; a supervisor's or cashier's void alerts every owner.
 *  Deduped per order (the transition itself is terminal; the key is
 *  belt-and-braces against a replayed request). */
export async function notifyOrderVoided(
  client: PoolClient,
  tenantId: string,
  args: {
    orderId: string;
    orderNumber: number;
    voidKind: "void" | "refund";
    amountPaisa: number;
    actorUserId?: string | null;
  },
): Promise<string[]> {
  const refund = args.voidKind === "refund";
  return notifyRoles(
    client,
    tenantId,
    ["owner"],
    {
      kind: refund ? "order_refunded" : "order_voided",
      title: refund
        ? `Order #${args.orderNumber} refunded`
        : `Order #${args.orderNumber} voided`,
      body: `${formatPaisa(args.amountPaisa)} — ${
        refund ? "refunded" : "voided"
      } with a supervisor's PIN approval.`,
      href: orderHref(args.orderId),
      payload: {
        order_id: args.orderId,
        order_number: args.orderNumber,
        amount_paisa: args.amountPaisa,
      },
      dedupeSubject: args.orderId,
    },
    args.actorUserId,
  );
}

/** 7b — an order was PAID. → owner + supervisor (sound pass, Oct
 *  2026 — the owner: "jb order pay ho to alerts ay sound k sath").
 *  Every payment path funnels here: the till pay route (till sales,
 *  Desi till, waiter orders settled at the cashier, delivery COD,
 *  storefront orders settled at the till) and the offline sync's
 *  payment finalize. The cashier who took the payment is the actor
 *  and is excluded by the standing rule — they already know; the
 *  alert exists so the owner (and the floor supervisor) HEAR the
 *  money land. Supervisor is included because money events are
 *  their in-day reconciliation job (the same posture as
 *  feedback_new); voids/refunds stay owner-only.
 *
 *  NEVER throws: this producer runs inside the payment transaction,
 *  and an alert must not be able to fail a sale — any internal error
 *  is logged and swallowed, returning []. */
export async function notifyOrderPaid(
  client: PoolClient,
  tenantId: string,
  args: {
    orderId: string;
    orderNumber: number;
    amountPaisa: number;
    actorUserId?: string | null;
    /** True when the payment was taken offline and is landing at
     *  sync time — the bell body says so honestly. */
    offline?: boolean;
  },
): Promise<string[]> {
  try {
    return await notifyRoles(
      client,
      tenantId,
      ["owner", "supervisor"],
      {
        kind: "order_paid",
        title: `Order #${args.orderNumber} paid`,
        body: args.offline
          ? `${formatPaisa(args.amountPaisa)} — offline sale, paid at sync.`
          : `${formatPaisa(args.amountPaisa)} — payment received.`,
        href: orderHref(args.orderId),
        payload: {
          order_id: args.orderId,
          order_number: args.orderNumber,
          amount_paisa: args.amountPaisa,
          offline: args.offline === true,
        },
      },
      args.actorUserId,
    );
  } catch (err) {
    console.error("[notifications] order_paid fan-out failed (dropped):", err);
    return [];
  }
}

/** 7c — a table asked for its bill. → the cashier who owns the
 *  order (its till session's opener), falling back to the cashier
 *  role when the order has no session cashier yet. Before this
 *  kind existed the bill request was only a flag on the Live
 *  Orders board — a cashier looking anywhere else heard nothing.
 *  Deduped per order: toggling the request off and on again never
 *  re-rings. NEVER throws (same discipline as notifyOrderPaid). */
export async function notifyBillRequested(
  client: PoolClient,
  tenantId: string,
  args: {
    orderId: string;
    orderNumber: number;
    actorUserId?: string | null;
  },
): Promise<string[]> {
  try {
    const audience = await orderAudience(client, args.orderId);
    let ids: string[] = [];
    if (
      audience?.cashierUserId &&
      audience.cashierUserId !== args.actorUserId
    ) {
      ids = [audience.cashierUserId];
    } else {
      const users = await activeUsersByRole(client, tenantId);
      ids = pickRecipientIds(users, ["cashier"], args.actorUserId);
    }
    if (ids.length === 0) return [];
    return await createNotifications(
      client,
      tenantId,
      {
        kind: "bill_requested",
        title: `Bill requested — Order #${args.orderNumber}`,
        body: "The table has asked for the bill.",
        href: orderHref(args.orderId),
        payload: {
          order_id: args.orderId,
          order_number: args.orderNumber,
        },
        dedupeSubject: args.orderId,
      },
      ids,
    );
  } catch (err) {
    console.error(
      "[notifications] bill_requested fan-out failed (dropped):",
      err,
    );
    return [];
  }
}

/** 8 — a staff member filed a leave request. → the OWNER and the
 *  SUPERVISOR: both may decide a leave (LEAVE_DECIDE_ROLES, Oct 25
 *  2026 — the supervisor decides from the Leave requests tab in
 *  Staff, the owner from there or from Payroll & HR), so both hear
 *  about it at once. The bell links to Staff, the one queue both
 *  deciders can open. */
export async function notifyLeaveRequested(
  client: PoolClient,
  tenantId: string,
  args: {
    leaveId: string;
    userId: string;
    fromDate: string;
    toDate: string;
  },
): Promise<string[]> {
  const who = await client.query<{ full_name: string }>(
    "SELECT full_name FROM users WHERE id = $1",
    [args.userId],
  );
  const name = who.rows[0]?.full_name ?? "A staff member";
  const day = (d: string) =>
    new Date(`${d}T00:00:00Z`).toLocaleDateString("en-PK", {
      timeZone: "UTC",
      day: "numeric",
      month: "short",
    });
  const range =
    args.fromDate === args.toDate
      ? day(args.fromDate)
      : `${day(args.fromDate)} → ${day(args.toDate)}`;
  return notifyRoles(
    client,
    tenantId,
    ["owner", "supervisor"],
    {
      kind: "leave_requested",
      title: `Leave request — ${name}`,
      body: `${range} · waiting for a decision in Staff.`,
      href: "/staff",
      payload: { leave_id: args.leaveId, user_id: args.userId },
    },
    args.userId,
  );
}

/** 8b — a staff member filed an advance request (My Requests, 085,
 *  Oct 25 2026). → the OWNER and the ACCOUNTANT: money is decided
 *  by the finance pair only (the supervisor never approves an
 *  advance — the decide route refuses him). The bell links to
 *  Payroll & HR, where the advances tab carries the queue. */
export async function notifyAdvanceRequested(
  client: PoolClient,
  tenantId: string,
  args: {
    requestId: string;
    userId: string;
    amountPaisa: number;
  },
): Promise<string[]> {
  const who = await client.query<{ full_name: string }>(
    "SELECT full_name FROM users WHERE id = $1",
    [args.userId],
  );
  const name = who.rows[0]?.full_name ?? "A staff member";
  return notifyRoles(
    client,
    tenantId,
    ["owner", "accountant"],
    {
      kind: "advance_requested",
      title: `Advance request — ${name}`,
      body: `${formatPaisa(args.amountPaisa)} · waiting for a decision in Payroll & HR.`,
      href: "/payroll",
      payload: { advance_request_id: args.requestId, user_id: args.userId },
    },
    args.userId,
  );
}

/** A section raised a stock demand (069). → owner + supervisor —
 *  the roles that work the Demands screen — and the PURCHASER
 *  (071): the demand reaches the buyer the moment it is raised, so
 *  he knows what a section has asked for before it is even
 *  approved. The ACCOUNTANT joins the audience with 078: he is an
 *  approver now (Adjust & Approve) so a new demand is his work
 *  too. Minus the requester (a manager who raised a demand is
 *  never alerted about their own). Non-voice kind: a demand is
 *  work to do, not a till event. */
export async function notifyStockDemandNew(
  client: PoolClient,
  tenantId: string,
  args: {
    demandId: string;
    sectionName: string;
    requestedBy: string;
    lineCount: number;
    summary: string;
  },
): Promise<string[]> {
  return notifyRoles(
    client,
    tenantId,
    ["owner", "supervisor", "purchaser", "accountant"],
    {
      kind: "stock_demand_new",
      title: `New stock demand — ${args.sectionName}`,
      body: `${args.summary} · ${args.lineCount} item${args.lineCount === 1 ? "" : "s"} — review it in Demands.`,
      href: "/demands",
      payload: { demand_id: args.demandId, section_name: args.sectionName },
    },
    args.requestedBy,
  );
}

/** A demand was approved / rejected / received (069). → the staff
 *  member who raised it, so their section knows where things stand
 *  without asking. A deleted requester simply gets no row.
 *
 *  Purchaser audience (071): on APPROVED the demand becomes the
 *  purchaser's work, so purchasers are told too — the same kind
 *  (stock_demand_decided is the demand-decision family; the
 *  purchaser copy points at his own screen, /demands). The decider
 *  and the requester are excluded from that audience: the decider
 *  just did it, and the requester already gets the row above. */
export async function notifyStockDemandDecided(
  client: PoolClient,
  tenantId: string,
  args: {
    demandId: string;
    sectionName: string;
    requestedBy: string | null;
    outcome: "approved" | "rejected" | "received";
    rejectReason?: string | null;
    actorId?: string | null;
    /** Adjust & Approve (078): set when the approval carried
     *  quantity changes. The REQUESTER's copy then says exactly
     *  what changed (each changed/removed line) plus the note;
     *  the purchaser copy above stays the standard one — his
     *  purchase list shows the finals with the asked marks. */
    adjustment?: {
      actorLabel: string;
      changesText: string;
      note: string | null;
    } | null;
  },
): Promise<string[]> {
  if (args.outcome === "approved") {
    const users = await activeUsersByRole(client, tenantId);
    const purchaserIds = pickRecipientIds(
      users,
      ["purchaser"],
      args.actorId ?? null,
    ).filter((id) => id !== args.requestedBy);
    await createNotifications(
      client,
      tenantId,
      {
        kind: "stock_demand_decided",
        title: `Stock demand approved — ${args.sectionName}`,
        body: "An approved demand is ready to buy — see it on the purchase list in Demands.",
        href: "/demands",
        payload: {
          demand_id: args.demandId,
          section_name: args.sectionName,
          outcome: "approved",
        },
      },
      purchaserIds,
    );
  }
  if (!args.requestedBy) return [];
  const adjusted = args.outcome === "approved" && args.adjustment != null;
  const body =
    args.outcome === "approved"
      ? adjusted
        ? `${args.adjustment!.actorLabel} changed your demand — ${args.adjustment!.changesText}.${args.adjustment!.note ? ` Note: "${args.adjustment!.note}"` : ""} It is on the purchase list now.`
        : "Your demand was approved — it is on the purchase list now."
      : args.outcome === "rejected"
        ? `Your demand was rejected${args.rejectReason ? `: ${args.rejectReason}` : "."}`
        : "Your demand was received — the stock is in the store now.";
  return createNotifications(client, tenantId, {
    kind: "stock_demand_decided",
    title: adjusted
      ? `Stock demand approved with changes — ${args.sectionName}`
      : `Stock demand ${args.outcome} — ${args.sectionName}`,
    body,
    href: "/my-section",
    payload: { demand_id: args.demandId, section_name: args.sectionName, outcome: args.outcome },
  }, [args.requestedBy]);
}

/** A PURCHASER received a demand (071). → owner + supervisor, so
 *  the people who approved the spend hear that the goods actually
 *  arrived — when a manager receives it themselves they already
 *  know, so this producer fires only for a purchaser's receive.
 *  Same decided kind (it is the demand's completion event), the
 *  managers' copy points at /demands. */
export async function notifyStockDemandReceived(
  client: PoolClient,
  tenantId: string,
  args: {
    demandId: string;
    sectionName: string;
    summary: string;
    receivedById: string;
    receivedByName: string;
  },
): Promise<string[]> {
  return notifyRoles(
    client,
    tenantId,
    ["owner", "supervisor"],
    {
      kind: "stock_demand_decided",
      title: `Stock demand received — ${args.sectionName}`,
      body: `${args.summary} — brought in by ${args.receivedByName}. The stock is in the store.`,
      href: "/demands",
      payload: {
        demand_id: args.demandId,
        section_name: args.sectionName,
        outcome: "received",
      },
    },
    args.receivedById,
  );
}

/* ------------------------------ reads ------------------------------ */

export async function listNotifications(
  client: PoolClient,
  tenantId: string,
  userId: string,
  limit: number,
): Promise<NotificationRow[]> {
  const res = await client.query<NotificationRow>(
    `SELECT id, kind, title, body, href, payload, read_at, created_at
       FROM notifications
      WHERE tenant_id = $1 AND user_id = $2
      ORDER BY created_at DESC
      LIMIT $3`,
    [tenantId, userId, limit],
  );
  return res.rows;
}

export async function countUnread(
  client: PoolClient,
  tenantId: string,
  userId: string,
): Promise<number> {
  const res = await client.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM notifications
      WHERE tenant_id = $1 AND user_id = $2 AND read_at IS NULL`,
    [tenantId, userId],
  );
  return res.rows[0]?.n ?? 0;
}

/** Mark one notification read (id given) or all of the user's. Rows
 *  are only ever touched for their own user — the WHERE carries the
 *  user id, so a foreign id is a silent no-op, never an oracle. */
export async function markNotificationsRead(
  client: PoolClient,
  tenantId: string,
  userId: string,
  id?: string | null,
): Promise<number> {
  const res = id
    ? await client.query(
        `UPDATE notifications SET read_at = now()
          WHERE tenant_id = $1 AND user_id = $2 AND id = $3 AND read_at IS NULL`,
        [tenantId, userId, id],
      )
    : await client.query(
        `UPDATE notifications SET read_at = now()
          WHERE tenant_id = $1 AND user_id = $2 AND read_at IS NULL`,
        [tenantId, userId],
      );
  return res.rowCount ?? 0;
}

/** Opportunistic retention: drop the caller's rows older than 30
 *  days. The route calls this on a throttled basis only. */
export async function pruneOldNotifications(
  client: PoolClient,
  tenantId: string,
  userId: string,
): Promise<void> {
  await client.query(
    `DELETE FROM notifications
      WHERE tenant_id = $1 AND user_id = $2
        AND created_at < now() - interval '30 days'`,
    [tenantId, userId],
  );
}

/* ------------------------------ prefs ------------------------------ */

export async function getNotificationPrefs(
  client: PoolClient,
  tenantId: string,
  userId: string,
): Promise<NotificationPrefs> {
  const res = await client.query<{ prefs: unknown }>(
    `SELECT prefs FROM notification_prefs
      WHERE tenant_id = $1 AND user_id = $2`,
    [tenantId, userId],
  );
  return mergePrefs(res.rows[0]?.prefs);
}

export async function putNotificationPrefs(
  client: PoolClient,
  tenantId: string,
  userId: string,
  prefs: NotificationPrefs,
): Promise<void> {
  await client.query(
    `INSERT INTO notification_prefs (tenant_id, user_id, prefs)
     VALUES ($1, $2, $3::jsonb)
     ON CONFLICT (tenant_id, user_id)
     DO UPDATE SET prefs = EXCLUDED.prefs, updated_at = now()`,
    [tenantId, userId, JSON.stringify(prefs)],
  );
}
