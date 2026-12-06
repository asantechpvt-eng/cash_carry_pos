// Subscription records (016) — AsanTech's manual per-restaurant
// bookkeeping: which plan a restaurant is on, from when, until when.
// RECORD-KEEPING ONLY: nothing in the system enforces these records
// (no billing, no lockout at expiry, no plan→feature automation).
// The platform displays a DERIVED status; tenants get a read-only
// owner view of their own current record. Owner's decided policy
// (12 Oct 2026): expiry produces a WARNING ONLY — /api/me carries
// the current summary so AppShell can show the owner a slim,
// non-blocking banner; nothing anywhere locks or refuses work
// because of subscription state.
//
// Derived status rule (Asia/Karachi calendar day, computed in SQL as
// days_remaining = ends_on - today):
//   cancelled_at set        -> "cancelled"
//   ends_on NULL            -> "active"   (open-ended)
//   days_remaining < 0      -> "expired"  (the day AFTER ends_on)
//   days_remaining <= 7     -> "expiring" (INCLUDING ends_on = today:
//                                          a subscription still runs
//                                          ON its end date)
//   otherwise               -> "active"
//
// Every read runs under withTenant(...) RLS (platform actions open
// the affected tenant's context, exactly like the feature doors in
// lib/features.ts), so a tenant's records are only ever visible
// inside that tenant's context.

import type { PoolClient } from "pg";
import {
  deriveSubscriptionStatus,
  type SubscriptionView,
} from "@/lib/subscription-types";

export {
  SUBSCRIPTION_PLAN_PRESETS,
  deriveSubscriptionStatus,
  type SubscriptionStatus,
  type SubscriptionView,
  type SubscriptionBadge,
} from "@/lib/subscription-types";

interface SubscriptionDbRow {
  id: string;
  plan_name: string;
  starts_on: string;
  ends_on: string | null;
  // node-pg returns BIGINT as a string.
  amount_paisa: string | number | null;
  notes: string | null;
  is_current: boolean;
  cancelled_at: string | null;
  created_at: string;
  created_by: string | null;
  days_remaining: number | null;
}

const SUBSCRIPTION_SELECT = `
  SELECT id, plan_name, starts_on::text AS starts_on,
         ends_on::text AS ends_on, amount_paisa, notes, is_current,
         cancelled_at, created_at, created_by,
         CASE WHEN ends_on IS NULL THEN NULL
              ELSE (ends_on - (now() AT TIME ZONE 'Asia/Karachi')::date)
         END AS days_remaining
    FROM subscriptions
   WHERE tenant_id = $1
   ORDER BY created_at DESC, id DESC`;

function toView(row: SubscriptionDbRow): SubscriptionView {
  return {
    id: row.id,
    planName: row.plan_name,
    startsOn: row.starts_on,
    endsOn: row.ends_on,
    amountPaisa:
      row.amount_paisa === null ? null : Number(row.amount_paisa),
    notes: row.notes,
    status: deriveSubscriptionStatus({
      endsOn: row.ends_on,
      daysRemaining: row.days_remaining,
      cancelled: row.cancelled_at !== null,
    }),
    daysRemaining: row.days_remaining,
    isCurrent: row.is_current,
    cancelledAt: row.cancelled_at,
    createdAt: row.created_at,
    createdBy: row.created_by,
  };
}

export interface SubscriptionState {
  current: SubscriptionView | null;
  /** Every record, newest first — the current one included. */
  history: SubscriptionView[];
}

/** Current + full history for a tenant, inside an open RLS context. */
export async function getSubscriptionState(
  client: PoolClient,
  tenantId: string,
): Promise<SubscriptionState> {
  const res = await client.query<SubscriptionDbRow>(SUBSCRIPTION_SELECT, [
    tenantId,
  ]);
  const history = res.rows.map(toView);
  return {
    current: history.find((s) => s.isCurrent) ?? null,
    history,
  };
}

/** Strict YYYY-MM-DD that is also a real calendar date. */
export function isDateString(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const [, y, mo, d] = m;
  const dt = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
  return (
    dt.getUTCFullYear() === Number(y) &&
    dt.getUTCMonth() === Number(mo) - 1 &&
    dt.getUTCDate() === Number(d)
  );
}
