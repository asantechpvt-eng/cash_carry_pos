"use client";

// RoleGuide (Staff PWA) — a compact, dismissible card on each staff
// role's primary screen that says, in plain words, what THIS role
// does, in order. A new waiter/rider/cashier/kitchen hand should
// understand their whole job from this one card:
//
//   Waiter:  Table select karein → order lein → kitchen ko bhejein →
//            Ready ho to serve karein → bill cashier se
//   Rider:   Assigned delivery lein → Pickup → Navigate → Deliver →
//            cash settle
//   Kitchen: Naye tickets → banayein → Ready → serve par hatayein
//   Cashier: Session kholein → sale karein → blind close
//
// Behaviour:
//   - Self-contained: resolves the signed-in user + role from
//     /api/me (the same payload the shell uses) and renders only on
//     the matching role's screen — mounts are unconditional.
//   - Dismissal is per user + role, in localStorage
//     (`asantech:role-guide:<userId>:<role>`): one staffer's ✕ never
//     hides the guide from the next person on the same phone.
//   - Once dismissed, a small "❓ Guide" pill stays in its place, so
//     the guide is always one tap away without a settings trip.
//   - Owner/supervisor get no card (Home is their guide surface).
//   - The till passes `compact`: the same guide as one slim row, so
//     the working item grid starts higher on the till screen. Other
//     screens keep the full card.

import { useEffect, useState } from "react";

const GUIDES: Record<string, { title: string; steps: string[] }> = {
  cashier: {
    title: "Cashier guide — aap ka kaam",
    steps: [
      "Session kholein",
      "Items add karke sale karein",
      "Pay dabakar payment lein",
      "Din ke akhir mein blind close karein",
    ],
  },
  waiter: {
    title: "Waiter guide — aap ka kaam",
    steps: [
      "Table select karke order lein",
      "Kitchen ko bhejein",
      "Ready ho to serve karein",
      "Bill cashier se clear karwayein",
    ],
  },
  kitchen: {
    title: "Kitchen guide — aap ka kaam",
    steps: [
      "Naye tickets dekhein",
      "Banayein — Start dabayein",
      "Ready karein",
      "Serve hone par ticket hatayein",
    ],
  },
  // Paper-mode variant (owner order, Oct 23 2026): a paper kitchen
  // has no screen to work — the steps must describe the SLIP
  // workflow, never the screen one, or the card contradicts the
  // paper panel under it. Selected by the KDS page (the only
  // kitchen-guide mount) when its board reads as paper mode.
  "kitchen:paper": {
    title: "Kitchen guide — aap ka kaam",
    steps: [
      "Kitchen slips till se print hoti hain",
      "Slip parh kar khana banayein",
      "Aaj ki slips yahan dekhein",
      "Payment ke liye slip tap karke Till mein kholein",
    ],
  },
  rider: {
    title: "Rider guide — aap ka kaam",
    steps: [
      "Assigned delivery lein",
      "Pickup karein",
      "Navigate se customer tak pahunchein",
      "Deliver karein — cash settle karein",
    ],
  },
};

function storageKey(userId: string, role: string) {
  return `asantech:role-guide:${userId}:${role}`;
}

export default function RoleGuide({
  compact = false,
  variant,
}: {
  compact?: boolean;
  /** Mode variant of the role's guide (e.g. "paper" on the KDS page
   *  when the tenant's kitchen works from printed slips). Falls back
   *  to the role's standard guide when no variant exists. Dismissal
   *  stays keyed by role — it is the same card slot. */
  variant?: string;
}) {
  const [identity, setIdentity] = useState<{
    userId: string;
    role: string;
  } | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled || !d) return;
        const role = typeof d.role === "string" ? d.role.toLowerCase() : null;
        const userId = typeof d.user?.id === "string" ? d.user.id : null;
        if (!role || !userId || !GUIDES[role]) return;
        setIdentity({ userId, role });
        let dismissed = false;
        try {
          dismissed =
            window.localStorage.getItem(storageKey(userId, role)) === "1";
        } catch {
          dismissed = false;
        }
        setOpen(!dismissed);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  if (!identity) return null;
  const guide =
    (variant ? GUIDES[`${identity.role}:${variant}`] : undefined) ??
    GUIDES[identity.role];

  const hide = () => {
    try {
      window.localStorage.setItem(
        storageKey(identity.userId, identity.role),
        "1",
      );
    } catch {
      /* storage unavailable — the card simply hides for now */
    }
    setOpen(false);
  };

  if (!open) {
    return (
      <div className={compact ? "mb-2 flex justify-end" : "mb-3 flex justify-end"}>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className={
            compact
              ? "inline-flex min-h-10 max-[1100px]:min-h-11 items-center gap-1.5 rounded-full border border-line bg-panel px-3 py-1 text-xs font-medium text-muted shadow-sm transition brand-hover-border hover:text-ink"
              : "inline-flex min-h-10 items-center gap-1.5 rounded-full border border-line bg-panel px-3.5 py-2 text-[13px] font-medium text-muted shadow-sm transition brand-hover-border hover:text-ink max-[1100px]:min-h-11"
          }
          aria-label={`Show the ${identity.role} guide again`}
        >
          ❓ Guide
        </button>
      </div>
    );
  }

  // Compact variant (the till opts in): the same guide as ONE slim
  // row — title + all steps inline, sideways-scrollable on narrow
  // screens — so the working grid starts higher. Same steps, same
  // dismissal; only the till passes `compact`, other screens keep
  // the full card below.
  if (compact) {
    return (
      <section
        aria-label={guide.title}
        className="mb-2 flex items-center gap-2.5 overflow-x-auto rounded-2xl border border-emerald-500/25 bg-emerald-500/[0.06] px-3 py-2 shadow-sm"
      >
        <h2 className="shrink-0 whitespace-nowrap text-sm font-semibold tracking-tight text-ink">
          🧭 {guide.title}
        </h2>
        <ol className="flex items-center gap-1.5">
          {guide.steps.map((step, i) => (
            <li key={step} className="flex items-center gap-1.5">
              {i > 0 && (
                <span aria-hidden="true" className="text-emerald-400">
                  →
                </span>
              )}
              <span className="whitespace-nowrap rounded-full bg-inset px-2 py-1 text-sm font-medium leading-snug text-ink2">
                <span className="mr-1 font-bold text-emerald-400">{i + 1}.</span>
                {step}
              </span>
            </li>
          ))}
        </ol>
        <button
          type="button"
          aria-label="Hide guide"
          onClick={hide}
          className="ml-auto flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm text-muted transition hover:bg-emerald-500/10 hover:text-ink"
        >
          ✕
        </button>
      </section>
    );
  }

  return (
    <section
      aria-label={guide.title}
      className="mb-3 rounded-2xl border border-emerald-500/25 bg-emerald-500/[0.06] px-4 py-3 shadow-sm"
    >
      <div className="flex items-start justify-between gap-2">
        <h2 className="text-sm font-semibold tracking-tight text-ink">
          🧭 {guide.title}
        </h2>
        <button
          type="button"
          aria-label="Hide guide"
          onClick={hide}
          className="-mr-1.5 -mt-1.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-base text-muted transition hover:bg-emerald-500/10 hover:text-ink"
        >
          ✕
        </button>
      </div>
      <ol className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1.5">
        {guide.steps.map((step, i) => (
          <li key={step} className="flex items-center gap-1.5">
            {i > 0 && <span aria-hidden="true" className="text-emerald-400 max-sm:hidden">→</span>}
            <span className="rounded-full bg-inset px-2.5 py-1.5 text-sm font-medium leading-snug text-ink2">
              <span className="mr-1 font-bold text-emerald-400">{i + 1}.</span>
              {step}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
