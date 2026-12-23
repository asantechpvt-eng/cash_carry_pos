// Cash+ / Cash- badge (owner Dec 12, 2026 ~04:49 PKT: "in reports
// add cash+ and cash- name ... cash+ green color or cash- red").
// Renders next to a cash movement's amount: "Cash+" in green for
// money in, "Cash-" in red for money out. Pass null to render
// nothing (zero amounts, non-cash legs, balances).
import { cashFlowLabel, type CashFlowDirection } from "@/lib/cash-flow-label";

export function CashFlowBadge({ direction }: { direction: CashFlowDirection | null }) {
  if (direction === null) return null;
  return (
    <span
      className={`ml-2 inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-bold ${
        direction === "in"
          ? "bg-emerald-500/12 text-emerald-300"
          : "bg-red-500/12 text-red-300"
      }`}
    >
      {cashFlowLabel(direction)}
    </span>
  );
}

/**
 * The payment-mode badge next to a NON-cash entry's amount
 * (owner Dec 23, 2026): "Head Office", "Bank Transfer",
 * "Card", "Credit" — same pill shape as Cash+/Cash-, green
 * for money in, red for money out, so every Cash In / Out
 * entry carries a visible tag next to its amount, not only
 * the cash ones.
 */
export function ModeBadge({
  badge,
}: {
  badge: { label: string; direction: CashFlowDirection } | null;
}) {
  if (badge === null) return null;
  return (
    <span
      className={`ml-2 inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-bold ${
        badge.direction === "in"
          ? "bg-emerald-500/12 text-emerald-300"
          : "bg-red-500/12 text-red-300"
      }`}
    >
      {badge.label}
    </span>
  );
}
