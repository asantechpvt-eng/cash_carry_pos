"use client";

// Your subscription (016) — the OWNER's read-only view of the
// subscription record AsanTech keeps for this restaurant: plan,
// period and status. It renders only for the owner: the endpoint is
// owner-gated, and on any non-200 (another role, signed out) this
// component quietly renders nothing. There is no edit control by
// design — plan changes are an AsanTech platform action.

import { useEffect, useState } from "react";
import { formatPaisa } from "@/lib/money";
import {
  SUBSCRIPTION_STATUS_LABELS,
  subscriptionDaysText,
  type SubscriptionView,
} from "@/lib/subscription-types";

const PILL_TONE: Record<SubscriptionView["status"], string> = {
  active: "bg-emerald-500/12 text-emerald-300",
  expiring: "bg-amber-500/12 text-amber-300",
  expired: "bg-red-500/12 text-red-300",
  cancelled: "bg-red-500/12 text-red-300",
};

function fmtDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00`);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString("en-PK", {
        day: "numeric",
        month: "short",
        year: "numeric",
      });
}

type CardState =
  | { kind: "loading" }
  | { kind: "hidden" }
  | { kind: "loaded"; sub: SubscriptionView | null };

export default function SubscriptionCard({
  retailFamily = false,
}: {
  /** Retail-family tenant (035): the empty-state line names a shop,
   *  never a restaurant. Restaurant tenants keep the exact wording. */
  retailFamily?: boolean;
}) {
  const [state, setState] = useState<CardState>({ kind: "loading" });

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const res = await fetch("/api/settings/subscription");
        // Non-200 = not the owner (the endpoint is owner-gated):
        // stay hidden rather than showing a "no record" card.
        if (!res.ok) {
          if (alive) setState({ kind: "hidden" });
          return;
        }
        const data = (await res.json().catch(() => ({}))) as {
          subscription?: SubscriptionView | null;
          error?: string;
        };
        if (data.error) {
          if (alive) setState({ kind: "hidden" });
          return;
        }
        if (alive) setState({ kind: "loaded", sub: data.subscription ?? null });
      } catch {
        if (alive) setState({ kind: "hidden" });
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  // Hidden while loading and for every non-owner role.
  if (state.kind !== "loaded") return null;
  const sub = state.sub;

  return (
    <section className="panel-sheen rounded-2xl border border-line bg-gradient-to-b from-raised/45 via-panel/95 to-panel p-5 shadow-xl">
      <div className="flex flex-wrap items-center gap-2.5">
        <h2 className="text-[15px] font-semibold tracking-tight text-ink">
          Your subscription
        </h2>
        {sub && (
          <span
            className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ring-white/10 ${PILL_TONE[sub.status]}`}
          >
            {SUBSCRIPTION_STATUS_LABELS[sub.status]}
          </span>
        )}
      </div>
      {sub === null ? (
        <p className="mt-2 text-sm leading-relaxed text-muted">
          No subscription is on record for your{" "}
          {retailFamily ? "shop" : "restaurant"} yet. Your plan is
          managed by AsanTech — if anything looks wrong, contact us and
          we will sort it out.
        </p>
      ) : (
        <>
          <dl className="mt-3 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            <div className="flex justify-between gap-3 sm:block">
              <dt className="text-muted">Plan</dt>
              <dd className="font-medium text-ink">{sub.planName}</dd>
            </div>
            <div className="flex justify-between gap-3 sm:block">
              <dt className="text-muted">Period</dt>
              <dd className="font-medium text-ink">
                {fmtDate(sub.startsOn)} →{" "}
                {sub.endsOn ? fmtDate(sub.endsOn) : "Open-ended"}
              </dd>
            </div>
            {sub.endsOn && subscriptionDaysText(sub) && (
              <div className="flex justify-between gap-3 sm:block">
                <dt className="text-muted">Time left</dt>
                <dd className="font-medium text-ink">
                  {subscriptionDaysText(sub)}
                </dd>
              </div>
            )}
            {sub.amountPaisa !== null && (
              <div className="flex justify-between gap-3 sm:block">
                <dt className="text-muted">Amount</dt>
                <dd className="tnum font-medium text-ink">
                  {formatPaisa(sub.amountPaisa)}
                </dd>
              </div>
            )}
          </dl>
          <p className="mt-3 text-xs leading-relaxed text-faint">
            Your subscription is managed by AsanTech — to change your
            plan, just contact us.
          </p>
        </>
      )}
    </section>
  );
}
