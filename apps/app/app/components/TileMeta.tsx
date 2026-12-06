"use client";

// The till item card's meta row: per-item prep time, variant code
// pills, and the add-on teaser — the three glanceable signals in
// the card's VIP text zone, each rendered as its own soft
// rounded-full pill. Everything here lives in the TEXT zone: the
// photo keeps only the in-cart ×N badge (the promotions campaign
// ribbon owns its bottom-left), and nothing in this row changes
// the card's width or grid.
//
// Shared by the real card (components/ItemCard, used by the till,
// waiter and storefront) and the menu form's preview tile
// (menu/items/ItemsManager) so the owner preview shows the same
// meta line the cashier gets.

import { variantCodes } from "@/lib/variant-codes";

/** Small clock chip: "18 min". Rendered only when a prep time is set. */
export function PrepChip({ minutes }: { minutes: number }) {
  return (
    <span className="inline-flex items-center gap-1 font-semibold text-muted">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="h-3 w-3"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v5l3 2" />
      </svg>
      <span className="tnum">{minutes} min</span>
    </span>
  );
}

const MAX_CODE_PILLS = 4;

export function TileMeta({
  prepMinutes,
  variantNames,
  addonCount,
}: {
  prepMinutes: number | null;
  variantNames: string[];
  addonCount: number;
}) {
  const codes = variantCodes(variantNames);
  // `!= null` (not `!==`): a till snapshot cached by an older app
  // version has no prep_minutes at all — undefined must hide the chip
  // exactly like NULL does.
  const hasPrep = prepMinutes != null;
  if (!hasPrep && codes.length === 0 && addonCount === 0) {
    return null;
  }
  const shown = codes.slice(0, MAX_CODE_PILLS);
  const extra = codes.length - shown.length;
  const chipBase =
    "inline-flex items-center gap-1 rounded-full px-[7px] py-[5px] border border-line bg-inset";
  return (
    <span className="mt-2.5 flex flex-wrap items-center gap-1 text-[11px] leading-none">
      {hasPrep && (
        <span className={chipBase}>
          <PrepChip minutes={prepMinutes} />
        </span>
      )}
      {shown.map((code, i) => (
        <span
          key={`${code}-${i}`}
          className={`${chipBase} text-[10px] font-bold tracking-wide text-ink2`}
        >
          {code}
        </span>
      ))}
      {extra > 0 && (
        <span className={`${chipBase} text-[10px] font-bold tracking-wide text-faint`}>
          +{extra}
        </span>
      )}
      {addonCount > 0 && (
        <span className="inline-flex items-center rounded-full bg-emerald-500/[0.12] px-[7px] py-[5px] font-bold text-accent ring-1 ring-emerald-500/20">
          +{addonCount} add-on{addonCount === 1 ? "" : "s"}
        </span>
      )}
    </span>
  );
}
