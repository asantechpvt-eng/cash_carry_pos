// Subscription records (016) — client-safe types + the one derived
// status rule, shared by the platform UI, the tenant Settings card
// and the server lib (lib/subscriptions.ts). No imports beyond types,
// so client components can use this directly.
//
// Derived status rule (Asia/Karachi calendar day; days_remaining =
// ends_on - today, computed server-side):
//   cancelled               -> "cancelled"
//   ends_on NULL            -> "active"   (open-ended)
//   days_remaining < 0      -> "expired"  (the day AFTER ends_on)
//   days_remaining <= 7     -> "expiring" (INCLUDING ends_on = today:
//                                          a subscription still runs
//                                          ON its end date)
//   otherwise               -> "active"
//
// These records are bookkeeping only — a status here never locks a
// restaurant out of anything (see 016's header).

export const SUBSCRIPTION_PLAN_PRESETS = [
  "Demo",
  "Trial",
  "Monthly",
  "Annual",
] as const;

export type SubscriptionStatus =
  | "active"
  | "expiring"
  | "expired"
  | "cancelled";

export interface SubscriptionView {
  id: string;
  planName: string;
  startsOn: string; // YYYY-MM-DD
  endsOn: string | null; // YYYY-MM-DD, null = open-ended
  amountPaisa: number | null;
  notes: string | null;
  status: SubscriptionStatus;
  /** ends_on - Karachi today; null when open-ended. Negative = expired. */
  daysRemaining: number | null;
  isCurrent: boolean;
  cancelledAt: string | null;
  createdAt: string;
  createdBy: string | null;
}

export interface SubscriptionBadge {
  planName: string;
  status: SubscriptionStatus;
  daysRemaining: number | null;
  endsOn: string | null;
}

/** The one derivation rule, shared by every surface. */
export function deriveSubscriptionStatus(input: {
  endsOn: string | null;
  daysRemaining: number | null;
  cancelled: boolean;
}): SubscriptionStatus {
  if (input.cancelled) return "cancelled";
  if (input.endsOn === null || input.daysRemaining === null) return "active";
  if (input.daysRemaining < 0) return "expired";
  if (input.daysRemaining <= 7) return "expiring";
  return "active";
}

export const SUBSCRIPTION_STATUS_LABELS: Record<SubscriptionStatus, string> = {
  active: "Active",
  expiring: "Expiring",
  expired: "Expired",
  cancelled: "Cancelled",
};

/** Pill classes per status, matching the platform's inline pill style. */
export const SUBSCRIPTION_STATUS_PILL: Record<SubscriptionStatus, string> = {
  active: "bg-emerald-500/15 text-emerald-300",
  expiring: "bg-amber-500/15 text-amber-300",
  expired: "bg-red-500/15 text-red-300",
  cancelled: "bg-red-500/15 text-red-300",
};

/** "42 days left" / "1 day left" / "Ends today" / "Expired 3 days ago". */
export function subscriptionDaysText(sub: {
  endsOn: string | null;
  daysRemaining: number | null;
  status: SubscriptionStatus;
}): string | null {
  if (sub.endsOn === null || sub.daysRemaining === null) return null;
  const d = sub.daysRemaining;
  if (sub.status === "cancelled") return null;
  if (d > 1) return `${d} days left`;
  if (d === 1) return "1 day left";
  if (d === 0) return "Ends today";
  if (d === -1) return "Expired 1 day ago";
  return `Expired ${-d} days ago`;
}
