// Staff Self Orders (052) — the PURE core: tender identity, the
// permission matrix and the totals arithmetic, with zero runtime
// imports beyond the canonical role list, so the exact rules are
// unit-testable with plain `node --test` (lib/staff-self-orders.test.ts)
// — the payroll.ts / payroll-math.ts split, followed deliberately.
// lib/staff-self-orders.ts holds the DB-backed flow and re-exports
// everything here; routes and UI import from there as usual.

import { STAFF_ROLES } from "./staff-roles.ts";

const num = (v: unknown): number => (typeof v === "number" ? v : Number(v ?? 0));

/** The one tender label every surface shows for a confirmed self
 *  order's payment — the record must read the same on the till, the
 *  receipt, the Z trail and the owner's books. */
export const SELF_ORDER_TENDER_NAME = "Staff Self Order — Salary Deduction";
/** method_type_snapshot for self-order payments: deliberately NOT
 *  'cash' (expected cash must never include salary-deduction money)
 *  and distinct in every snapshot-grouped tender report. */
export const SELF_ORDER_TENDER_TYPE = "staff_self";

/** Roles that may CREATE a self order: every staff role there is —
 *  the canonical STAFF_ROLES list, RIDER explicitly included. A
 *  rider is a full staff member: between deliveries he punches a
 *  self order from his own login exactly like anyone else, and no
 *  role is special-cased out. A self order is always the creator's
 *  OWN (server-stamped from the session), so creation needs no
 *  narrower gate; an unrecognised role name is refused (fail-closed,
 *  like every other gate in this app). */
export const SELF_ORDER_CREATOR_ROLES = STAFF_ROLES;
/** Roles that work the cashier queue: see the pending list and
 *  confirm/reject. (Kitchen/rider/waiter colleagues who are not the
 *  cashier-on-shift cannot settle another person's order — not even
 *  their own.) Independently of role, the CREATOR can never decide
 *  their own order — enforced in confirmSelfOrder/rejectSelfOrder
 *  (SELF_ORDER_OWN_DECIDE): a salary deduction always needs a second
 *  pair of eyes. */
export const SELF_ORDER_DECIDE_ROLES = ["owner", "supervisor", "cashier"] as const;
/** Roles that see the owner record (per-staff dues + settlements). */
export const SELF_ORDER_RECORD_ROLES = ["owner", "supervisor"] as const;

export function canCreateSelfOrder(role: string | null | undefined): boolean {
  return !!role && (SELF_ORDER_CREATOR_ROLES as readonly string[]).includes(role);
}

export function canDecideSelfOrder(role: string | null | undefined): boolean {
  return !!role && (SELF_ORDER_DECIDE_ROLES as readonly string[]).includes(role);
}

export function canViewSelfOrderRecord(role: string | null | undefined): boolean {
  return !!role && (SELF_ORDER_RECORD_ROLES as readonly string[]).includes(role);
}

/** Minimal order shape the guards care about. */
export interface SelfOrderFlags {
  staff_self_by?: string | null;
  self_status?: string | null;
  status?: string | null;
}

export function isSelfOrder(order: SelfOrderFlags): boolean {
  return !!order.staff_self_by && !!order.self_status && order.self_status !== "none";
}

export function isPendingSelfOrder(order: SelfOrderFlags): boolean {
  return isSelfOrder(order) && order.self_status === "pending";
}

/** Period keys are 'YYYY-MM' (the payroll period shape). */
export function isValidPeriod(period: unknown): period is string {
  return typeof period === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(period);
}

/** Current payroll period in Asia/Karachi (the tenant timezone every
 *  trading-day rule in this system uses). */
export function currentPeriod(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
  })
    .format(now)
    .slice(0, 7);
}

// ---------------------------------------------------------------------------
// Aggregation — the "mine" totals and the client's period math share
// this one reducer so the two screens can never disagree.
// ---------------------------------------------------------------------------

export interface SelfOrderTotals {
  pending_orders: number;
  pending_paisa: number;
  /** Confirmed AND still paid — the amount that is (or was) a due. */
  due_orders: number;
  due_paisa: number;
  rejected_orders: number;
}

/** The facts the conversion rule reads — gathered by the DB layer
 *  (order row + its payments sum + its customer's khata flag). */
export interface SelfOrderConversionFacts {
  status?: string | null;
  self_status?: string | null;
  staff_self_by?: string | null;
  type?: string | null;
  /** Σ order_payments.amount_paisa for the order. */
  payments_paisa?: number;
  /** The order's customer is the reserved Owner Khata account. */
  customer_is_owner_khata?: boolean;
}

export interface SelfOrderConversionRefusal {
  status: number;
  code: string;
  error: string;
}

/** Saved-order → self-order conversion (owner's ruling, Oct 23
 * 2026): a bill that was saved as a regular order can become a
 * staff self order in place — the SAME order, stamped pending —
 * instead of the cashier clearing it and re-ringing the items.
 * Only an order that is still financially untouched may convert:
 * open, unpaid (no payment rows at all), not a delivery, not an
 * Owner Khata bill, and not already a self order. Everything else
 * is a plain refusal the till can read aloud. Returns null when
 * the order may convert. */
export function selfOrderConversionRefusal(
  facts: SelfOrderConversionFacts,
): SelfOrderConversionRefusal | null {
  if (isPendingSelfOrder(facts)) {
    return {
      status: 409,
      code: "ALREADY_SELF_ORDER",
      error:
        "This order is already a staff self order — it is waiting in the Staff Self Orders queue for confirmation.",
    };
  }
  if (isSelfOrder(facts)) {
    return {
      status: 409,
      code: "SELF_ORDER_DECIDED",
      error:
        "This order was already decided as a staff self order — it cannot be converted again.",
    };
  }
  if (facts.type === "delivery") {
    return {
      status: 400,
      code: "SELF_ORDER_TYPE",
      error: "A self order cannot be a delivery order.",
    };
  }
  if (facts.status === "paid" || (facts.payments_paisa ?? 0) > 0) {
    return {
      status: 409,
      code: "ALREADY_PAID",
      error: "This order has been paid — a paid order cannot become a self order.",
    };
  }
  if (facts.customer_is_owner_khata) {
    return {
      status: 409,
      code: "OWNER_KHATA_ORDER",
      error: "This bill is on the Owner Khata — it cannot also be a staff self order.",
    };
  }
  if (facts.status === "held") {
    return {
      status: 409,
      code: "ORDER_ON_HOLD",
      error: "This order is on hold — resume it first, then send it as a self order.",
    };
  }
  if (facts.status !== "open") {
    return {
      status: 409,
      code: "ORDER_NOT_OPEN",
      error: `This order is ${facts.status ?? "not open"} — only an open, unpaid order can become a self order.`,
    };
  }
  return null;
}

/** Sum a list of self-order rows into headline totals. A confirmed
 *  order counts as a due only while it stands 'paid' — a refunded
 *  one (status 'refunded') has already left the dues, exactly like
 *  it left the sales figures. */
export function summarizeSelfOrders(
  rows: readonly { self_status?: string | null; status?: string | null; grand_total_paisa?: unknown }[],
): SelfOrderTotals {
  const t: SelfOrderTotals = {
    pending_orders: 0,
    pending_paisa: 0,
    due_orders: 0,
    due_paisa: 0,
    rejected_orders: 0,
  };
  for (const r of rows) {
    const total = num(r.grand_total_paisa);
    if (r.self_status === "pending") {
      t.pending_orders += 1;
      t.pending_paisa += total;
    } else if (r.self_status === "confirmed" && r.status === "paid") {
      t.due_orders += 1;
      t.due_paisa += total;
    } else if (r.self_status === "rejected") {
      t.rejected_orders += 1;
    }
  }
  return t;
}
