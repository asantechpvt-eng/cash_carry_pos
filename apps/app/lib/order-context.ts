// Per-type order details (schema 024) — orders.order_context jsonb.
// Display data captured at the counter; it never feeds the bill and
// is never printed. Which fields belong to which type:
//
//   drive_thru → vehicle_token, vehicle_number
//   takeaway   → pickup_note, handled_by_user_id
//   service    → service_type, waiter_user_id
//   dine_in    → waiter_user_id (the till's Dine-in details picker;
//   the detail view already renders it as "Waiter: …")
//   delivery   → (none in context — delivery uses its first-class
//   address/fee columns plus the delivery_assignments lifecycle;
//   the panel's rider picker writes through the rider endpoint,
//   never through context, so the board and the order cannot drift)
//
// orders.guests (a real column) carries the head-count for dine-in
// and service; it is handled separately from this JSON.

import type { PoolClient } from "pg";
import { isUuid } from "./api";
import { fail, type ApiFailure } from "./till";

export interface OrderContext {
  vehicle_token?: string;
  vehicle_number?: string;
  pickup_note?: string;
  handled_by_user_id?: string;
  service_type?: string;
  waiter_user_id?: string;
}

const TEXT_LIMITS: Record<string, number> = {
  vehicle_token: 40,
  vehicle_number: 24,
  pickup_note: 200,
  service_type: 80,
};

const FIELDS_BY_TYPE: Record<string, (keyof OrderContext)[]> = {
  drive_thru: ["vehicle_token", "vehicle_number"],
  takeaway: ["pickup_note", "handled_by_user_id"],
  service: ["service_type", "waiter_user_id"],
  dine_in: ["waiter_user_id"],
};

/** Pull the type-relevant context out of a request body (the body's
 *  `context` object), validating shapes and lengths. Irrelevant keys
 *  are dropped, empty strings are dropped; returns null when nothing
 *  remains. */
export function parseOrderContext(
  body: Record<string, unknown>,
  type: string,
): { context: OrderContext | null } | ApiFailure {
  const fields = FIELDS_BY_TYPE[type];
  if (!fields) return { context: null };
  const raw = body.context;
  if (raw === undefined || raw === null) return { context: null };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return fail(400, { error: "context must be an object" });
  }
  const src = raw as Record<string, unknown>;
  const out: OrderContext = {};
  for (const field of fields) {
    const v = src[field];
    if (v === undefined || v === null) continue;
    if (field === "handled_by_user_id" || field === "waiter_user_id") {
      if (!isUuid(v)) return fail(400, { error: `context.${field} is invalid` });
      out[field] = v as string;
      continue;
    }
    if (typeof v !== "string") {
      return fail(400, { error: `context.${field} must be a string` });
    }
    const trimmed = v.trim();
    if (trimmed.length > (TEXT_LIMITS[field] ?? 200)) {
      return fail(400, { error: `context.${field} is too long` });
    }
    if (trimmed) out[field] = trimmed;
  }
  return { context: Object.keys(out).length > 0 ? out : null };
}

/** Parse the guests head-count from a request body. Absent → null
 *  (not provided); 0 → null (not set); 1..200 → the count. */
export function parseGuests(
  body: Record<string, unknown>,
): { guests: number | null; provided: boolean } | ApiFailure {
  const v = body.guests;
  if (v === undefined) return { guests: null, provided: false };
  if (v === null) return { guests: null, provided: true };
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 200) {
    return fail(400, { error: "guests must be an integer between 0 and 200" });
  }
  return { guests: v === 0 ? null : v, provided: true };
}

/** Verify the user references inside a context belong to this tenant:
 *  handled-by may be any active staff member; the service waiter must
 *  hold the waiter role (the picker only offers waiters — this is the
 *  server keeping that promise). RLS scopes the queries to the tenant. */
export async function assertContextUsers(
  client: PoolClient,
  context: OrderContext | null,
): Promise<true | ApiFailure> {
  if (!context) return true;
  if (context.handled_by_user_id) {
    const u = await client.query(
      "SELECT id FROM users WHERE id = $1 AND is_active = true",
      [context.handled_by_user_id],
    );
    if (u.rowCount === 0) {
      return fail(400, { error: "context.handled_by_user_id is not an active staff member" });
    }
  }
  if (context.waiter_user_id) {
    const u = await client.query(
      `SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id
        WHERE u.id = $1 AND u.is_active = true AND r.name = 'waiter'`,
      [context.waiter_user_id],
    );
    if (u.rowCount === 0) {
      return fail(400, { error: "context.waiter_user_id is not an active waiter" });
    }
  }
  return true;
}
