"use client";

// Shared bits for the platform console screens (Overview / Tenants /
// Onboard / tenant detail) — the tenant row shape from
// GET /api/platform/tenants, the fetch helper, and the ONE rendering
// of the status + subscription badges, so every platform screen
// shows a tenant identically.

import {
  SUBSCRIPTION_STATUS_LABELS,
  SUBSCRIPTION_STATUS_PILL,
  subscriptionDaysText,
  type SubscriptionBadge,
} from "@/lib/subscription-types";
import {
  BUSINESS_TYPE_LABELS,
  coerceBusinessType,
} from "@/lib/business-type";

export interface PlatformTenant {
  tenant_id: string;
  name: string;
  slug: string;
  status: string;
  /** Business type (035; desi 042): "restaurant", "retail" or "desi_restaurant". */
  business_type: string;
  plan_name: string | null;
  monthly_fee_paisa: number;
  created_at: string;
  branches_count: number;
  users_count: number;
  paid_orders_count: number;
  subscription: SubscriptionBadge | null;
}

export async function pfetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    headers: { "content-type": "application/json" },
    ...init,
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data;
}

/* Ring colour per subscription status — pairs with the shared
   SUBSCRIPTION_STATUS_PILL bg/text mapping (lib, unchanged) to give
   every badge the design system's ringed-pill treatment. */
export const SUBSCRIPTION_RING: Record<string, string> = {
  active: "ring-emerald-400/25",
  expiring: "ring-amber-400/25",
  expired: "ring-red-400/25",
  cancelled: "ring-red-400/25",
};

export function BusinessTypePill({ businessType }: { businessType: string }) {
  const type = coerceBusinessType(businessType);
  const label = BUSINESS_TYPE_LABELS[type];
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${
        type === "retail"
          ? "bg-sky-500/12 text-sky-300 ring-sky-400/25"
          : type === "desi_restaurant"
            ? "bg-amber-500/12 text-amber-300 ring-amber-400/25"
            : "bg-teal-500/12 text-teal-300 ring-teal-400/25"
      }`}
    >
      {label}
    </span>
  );
}

export function TenantStatusPill({ status }: { status: string }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${
        status === "active"
          ? "bg-emerald-500/12 text-emerald-300 ring-emerald-400/25"
          : status === "suspended"
            ? "bg-red-500/12 text-red-300 ring-red-400/25"
            : "bg-raised text-muted ring-white/10"
      }`}
    >
      {status}
    </span>
  );
}

export function SubscriptionPill({
  subscription,
}: {
  subscription: SubscriptionBadge | null;
}) {
  if (!subscription) {
    return (
      <span className="inline-flex items-center rounded-full bg-raised px-2.5 py-0.5 text-xs font-semibold text-muted ring-1 ring-inset ring-white/10">
        No subscription
      </span>
    );
  }
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${SUBSCRIPTION_RING[subscription.status] ?? "ring-white/10"} ${SUBSCRIPTION_STATUS_PILL[subscription.status]}`}
    >
      {subscription.planName} · {SUBSCRIPTION_STATUS_LABELS[subscription.status]}
      {subscriptionDaysText(subscription)
        ? ` · ${subscriptionDaysText(subscription)}`
        : subscription.endsOn === null && subscription.status === "active"
          ? " · open-ended"
          : ""}
    </span>
  );
}

/** Plain-words rendering of a platform audit action for the Overview
 *  activity feed — the platform's own actions, said plainly. Known
 *  actions get a proper phrase; anything new falls back to a
 *  readable version of the action name (never raw snake_case). */
export function platformActionText(
  action: string,
  details: Record<string, unknown>,
): string {
  switch (action) {
    case "platform.tenant_create":
      return details?.business_type === "retail"
        ? "Retail tenant onboarded"
        : details?.business_type === "desi_restaurant"
          ? "Desi Restaurant onboarded"
          : "Restaurant onboarded";
    case "platform.tenant_business_type_updated":
      return `Business type changed${typeof details?.business_type === "string" ? ` — ${details.business_type}` : ""}`;
    case "platform.tenant_suspended":
      return "Tenant suspended";
    case "platform.tenant_active":
      return "Tenant reactivated";
    case "platform.tenant_closed":
      return "Tenant closed";
    case "platform.tenant_features_updated":
      return "Module features changed";
    case "platform.staff_create":
      return `Staff member added${typeof details?.name === "string" ? ` — ${details.name}` : ""}`;
    case "platform.staff_deactivate":
      return "Staff member deactivated";
    case "platform.staff_reactivate":
      return "Staff member reactivated";
    case "platform.staff_password_reset":
      return "Staff password reset";
    case "platform.staff_pin_reset":
      return "Staff access reset";
    case "platform.subscription_set":
      return `Subscription set${typeof details?.plan_name === "string" ? ` — ${details.plan_name}` : ""}`;
    case "platform.subscription_cancelled":
      return "Subscription cancelled";
    case "platform.stats_viewed":
      return "Viewed performance stats";
    default:
      return action
        .replace(/^platform\./, "")
        .replace(/_/g, " ")
        .replace(/^./, (c) => c.toUpperCase());
  }
}
