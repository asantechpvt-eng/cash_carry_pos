// RetailProductCard — the ONE product card for the retail pack
// (owner decision, Oct 2026: retail products are sold WITHOUT
// photos, so instead of the restaurant ItemCard's photo zone —
// which fell back to a tall grey monogram block — the retail card
// is a compact, text-only tile designed to be imageless).
//
// Shared by the Counter product grid and the Products catalog
// tiles. Presentation only: the surfaces keep their own behaviour
// (counter: click opens the unit dialog; catalog: click selects
// the product) and pass the already-resolved figures in.
//
// Anatomy (top → bottom): a 4px left accent strip in the
// category's fixed colour (lib/retail-card), a top row with the
// category label and the stock dot (plus the in-bill ×N pill on
// the counter), the name in a fixed two-line block so rows align,
// the hero price in the brand accent with a muted "/ unit"
// suffix, an optional muted extra line (catalog: cost · units),
// and a bottom row with the stock pill and the barcode/SKU in
// small muted mono. Out-of-stock / inactive mutes the whole card;
// a product already in the bill gets the green ring.

import { formatPaisa } from "@/lib/money";
import {
  retailCategoryColor,
  retailStockCountText,
  retailStockLabel,
  retailStockState,
  type RetailStockState,
} from "@/lib/retail-card";

const DOT_CLS: Record<RetailStockState, string> = {
  in: "bg-emerald-500",
  low: "bg-amber-500",
  out: "bg-red-500",
};
const PILL_CLS: Record<RetailStockState, string> = {
  in: "bg-emerald-500/15 text-emerald-300",
  low: "bg-amber-500/15 text-amber-300",
  out: "bg-red-500/15 text-red-300",
};

export function RetailProductCard({
  name,
  category,
  pricePaisa,
  priceSuffix,
  fromLabel = false,
  stockQty = null,
  inactive = false,
  activePill = false,
  code,
  extraLine,
  inCartQty = 0,
  markdownPercent = null,
  discountPaisa = 0,
  disabled = false,
  showStockNumber = false,
  onClick,
  ariaLabel,
}: {
  name: string;
  category: string | null;
  /** Hero price in paisa — already resolved by the surface (the
   *  counter passes the cheapest way in; the catalog the retail
   *  price). */
  pricePaisa: number;
  /** Muted suffix after the price, e.g. "/ Piece" or "/ Pack of 6". */
  priceSuffix?: string | null;
  /** Show the tiny "from" label before the price (pack units exist,
   *  so the hero is the cheapest way in — the old card's rule). */
  fromLabel?: boolean;
  /** Stock on hand, or null when the surface has no stock figure
   *  (catalog rows without batches) — then no stock dot/pill is
   *  shown; a figure is never invented. */
  stockQty?: number | null;
  /** Inactive product (catalog): muted card + "Inactive" pill. */
  inactive?: boolean;
  /** Show an "Active" pill when there is no stock pill (catalog). */
  activePill?: boolean;
  /** Barcode, or SKU when there is no barcode — bottom-right mono. */
  code?: string | null;
  /** One extra muted line (catalog only): "Cost Rs X · N units". */
  extraLine?: string | null;
  /** Quantity of this product already in the current bill
   *  (counter): green ring + ×N pill. */
  inCartQty?: number;
  /** Near-expiry markdown percent (167, Phase 1) — the FEFO
   *  batch's effective markdown; shown as an amber pill so the
   *  cashier sees the discount before adding the line. */
  markdownPercent?: number | null;
  /** (owner Dec 6) The item's standing Default-Discount saving on
   *  the hero price — pricePaisa is already net of it; shown as
   *  a pill so the saving is unambiguous. 0/absent = none. */
  discountPaisa?: number;
  disabled?: boolean;
  /** (Dec 8 2026, sell without stock) Counter only: an
   *  out-of-stock tile shows its minus figure ("Out of Stock ·
   *  −5") instead of the bare label, so the shortage is visible
   *  where the sale happens. The catalog leaves it off. */
  showStockNumber?: boolean;
  onClick?: () => void;
  ariaLabel?: string;
}) {
  const state: RetailStockState | null =
    stockQty === null ? null : retailStockState(stockQty);
  const priceText = formatPaisa(pricePaisa);
  const priceParts = priceText.split(" ");
  const inBill = inCartQty > 0;
  const muted = inactive || state === "out";

  /* (Dec 2026, Asan Motion) Tiles fade in on mount only — keyed by
     product id, so typing/filtering never replays tiles already on
     screen; newly matching tiles fade in as the list narrows. */
  const rootCls = `group am-row-in relative flex h-full w-full select-none flex-col overflow-hidden rounded-2xl border bg-panel text-left shadow-md transition-all duration-200 ${
    inBill ? "border-emerald-500/60 ring-2 ring-emerald-500/60" : "border-line"
  } ${
    muted
      ? "opacity-60"
      : onClick
        ? "hover:-translate-y-0.5 brand-hover-border-strong hover:shadow-lg active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/80"
        : ""
  } ${disabled ? "cursor-not-allowed" : onClick ? "cursor-pointer" : ""}`;

  const inner = (
    <>
      {/* Category accent strip (4px, left edge). */}
      <span
        aria-hidden="true"
        className="absolute inset-y-0 left-0 w-1"
        style={{ backgroundColor: retailCategoryColor(category) }}
      />
      <span className="flex flex-1 flex-col py-2.5 pl-4 pr-3">
        {/* Top row: category label · in-bill pill + stock dot. */}
        <span className="flex min-h-2.5 items-center justify-between gap-2">
          {category ? (
            <span className="min-w-0 flex-1 truncate text-[10px] font-bold uppercase leading-none tracking-[0.16em] text-faint">
              {category}
            </span>
          ) : (
            <span className="flex-1" />
          )}
          <span className="flex shrink-0 items-center gap-1.5">
            {inBill && (
              <span className="rounded-full bg-emerald-500 px-2 py-0.5 font-display text-[11px] font-extrabold leading-none text-white shadow">
                ×{inCartQty}
                <span className="sr-only"> in the current bill</span>
              </span>
            )}
            {state !== null && (
              <span
                aria-hidden="true"
                className={`h-2 w-2 rounded-full ${DOT_CLS[state]}`}
              />
            )}
          </span>
        </span>
        {/* Name — fixed two-line block so every card in a row aligns. */}
        <span className="mt-1.5 line-clamp-2 h-10 text-[15px] font-semibold leading-[20px] tracking-tight text-ink">
          {name}
        </span>
        {/* Hero price + unit suffix. The "from" label stacks ABOVE
            the amount (the till card's pattern): inline it would
            squeeze the amount onto two lines at counter-tile width.
            The bottom row is mt-auto, so the extra line never moves
            it — the row of cards still aligns. */}
        <span className="mt-1 flex items-end gap-1.5">
          <span className="flex flex-col">
            {fromLabel && (
              <span className="text-[9px] font-semibold uppercase leading-[11px] tracking-wider text-faint">
                from
              </span>
            )}
            <span className="tnum whitespace-nowrap font-display text-[24px] font-extrabold leading-none tracking-tight text-accent">
              <span className="text-[13px] font-bold">{priceParts[0]}</span>{" "}
              {priceParts.slice(1).join(" ")}
            </span>
          </span>
          {priceSuffix && (
            <span className="truncate pb-0.5 text-[11px] font-medium text-faint">
              {priceSuffix}
            </span>
          )}
        </span>
        {extraLine && (
          <span className="mt-1 block truncate text-[11px] leading-tight text-faint">
            {extraLine}
          </span>
        )}
        {/* Bottom row: stock/status pill · markdown pill · barcode or SKU. */}
        <span className="mt-auto flex items-center justify-between gap-2 pt-2">
          <span className="flex items-center gap-1.5">
            {inactive ? (
              <span className="rounded-full bg-red-500/15 px-2 py-0.5 text-[11px] font-bold text-red-300">
                Inactive
              </span>
            ) : state !== null ? (
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${PILL_CLS[state]}`}
              >
                {showStockNumber && (stockQty as number) < 0
                  ? `Out of Stock · ${retailStockCountText(stockQty as number)}`
                  : retailStockLabel(stockQty as number)}
              </span>
            ) : activePill ? (
              <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-bold text-emerald-300">
                Active
              </span>
            ) : (
              <span />
            )}
            {markdownPercent !== null && markdownPercent > 0 && (
              <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-bold text-amber-300">
                −{markdownPercent}% Markdown
              </span>
            )}
            {discountPaisa > 0 && (
              <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-bold text-emerald-300">
                −{formatPaisa(discountPaisa)} Off
              </span>
            )}
          </span>
          {code ? (
            <span className="truncate font-mono text-[10px] tracking-tight text-faint">
              {code}
            </span>
          ) : (
            <span />
          )}
        </span>
      </span>
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={onClick}
        aria-label={ariaLabel}
        className={rootCls}
      >
        {inner}
      </button>
    );
  }
  return <div className={rootCls}>{inner}</div>;
}
