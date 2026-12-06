"use client";

// The ONE item card — Style C, shared by every surface that shows
// menu items (owner: "items k cards design hr jga ak e trha ka
// jasy pos till m h"). The till's tile is the reference design and
// now lives here; the waiter grid and the public storefront render
// the same card face. Behaviour stays surface-specific — each
// surface wires its own onPick (till: config dialog / drag-to-bill,
// waiter: round cart / item modal, storefront: inline configurator
// under the same face) — only the VISUAL card is unified.
//
// THE CARD (Style C): a thin 4px photo inset, then the VIP text
// zone — the item's category as a small-caps muted label, a name +
// price row (price right-aligned: 20px bold with "Rs" at 13px
// semibold on the same baseline; the name is set at 15px inside
// a FIXED three-line block (h-[60px] = 3 × 20px lines, line-clamp-3
// kept) so
// the category line, name block, meta row and bottom accent sit
// at identical heights on every card in a row whether a name
// takes one line or three — responsive audit D2 + the owner's
// alignment amendment (he rejected the ragged 17px wrap: "proper
// hr chez align or perfect ho"; 14px measured as the size where
// even "Chicken Tenders (5 Pcs)" fits its two lines beside the
// price at till width). Two lines became three in Oct 2026
// (waiter names, owner order): a name is NEVER truncated on any
// card — it wraps up to 3 lines, no ellipsis — and the fixed
// block keeps the alignment the owner demanded. The card button is a flex column for the
// same reason: a plain <button> centres its content vertically
// when the grid stretches it past its content height, which
// floated shorter cards' photo + text zones down by up to ~30px
// — flex-col pins every zone to the top. Long names stay fully
// readable on narrow tiles at the smaller size, the price never
// moves or shrinks, and the variant "from" label rides ABOVE the
// price
// instead of beside it so it never eats the name's width. On very
// narrow cards (phone-width tiles, container query on the text
// zone)
// the price drops to its own right-aligned line under the name —
// beside the price a two-line name has no room to be read at
// all), the meta row as soft pills (components/
// TileMeta), and a 2px brand-gradient line on the card's bottom
// edge. Without a photo, a tonal initial panel (tone from the
// item's CATEGORY — lib/tile-tones) fills the photo frame so mixed
// menus look intentional, never broken; a photo that fails to
// load falls back to the tonal panel too.
//
// The PRICE never rides on the photo: only the in-cart ×N badge
// sits on the photo (over light scrims), and the promotions
// campaign ribbon sits at its bottom-left. There is no generic
// "options" chip — its information lives in the text zone's meta
// row: variant code pills, a "+N add-ons" teaser and the per-item
// prep-time chip. Variant items lead with their cheapest way in,
// labelled "from" (the same price resolution the config dialog
// uses — presentation only).

import {
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { formatPaisa } from "@/lib/money";
import { tileToneBackground } from "@/lib/tile-tones";
import { TileMeta } from "./TileMeta";

/** The variant shape every surface's item data can satisfy. */
export interface ItemCardVariant {
  name: string;
  price_paisa: number | null;
  price_delta_paisa: number;
}

/** "From" price: the item's cheapest way in (base price vs the
 *  cheapest variant's resolved price) — one derivation for the
 *  card face and the till's drag ghost. */
export function itemFromPricePaisa(
  pricePaisa: number,
  variants: ItemCardVariant[],
): number {
  if (variants.length === 0) return pricePaisa;
  return Math.min(
    pricePaisa,
    ...variants.map((v) => v.price_paisa ?? pricePaisa + v.price_delta_paisa),
  );
}

// ---------------------------------------------------------------------------
// Photo zone: the aspect-[4/3] frame inside the card's 4px inset,
// carrying the photo (or tonal initial fallback), the in-cart ×N
// badge (top-right), the campaign ribbon (bottom-left) and — for a
// surface whose data marks an item unavailable — the greyed state
// with its "Unavailable" pill in the ribbon's place.
// ---------------------------------------------------------------------------
export function ItemCardPhoto({
  imageUrl,
  name,
  categoryName,
  inCartQty = 0,
  badge,
  unavailable = false,
}: {
  imageUrl: string | null;
  name: string;
  categoryName: string | null;
  inCartQty?: number;
  badge?: string | null;
  unavailable?: boolean;
}) {
  const [imgOk, setImgOk] = useState(true);
  const showPhoto = Boolean(imageUrl) && imgOk;
  return (
    <span className="relative block aspect-[4/3] overflow-hidden rounded-lg">
      {showPhoto ? (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={imageUrl ?? undefined}
            alt=""
            loading="lazy"
            draggable={false}
            onError={() => setImgOk(false)}
            className={`h-full w-full object-cover transition duration-300 group-hover:scale-[1.05] motion-reduce:transform-none motion-reduce:transition-none${
              unavailable ? " saturate-50" : ""
            }`}
          />
          {/* Light scrims keep the ×N badge legible — the photo
              itself stays bright now that no price rides on it. */}
          <span className="absolute inset-x-0 top-0 h-9 bg-gradient-to-b from-black/30 to-transparent" />
          <span className="absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-black/25 to-transparent" />
        </>
      ) : (
        <span
          className={`relative flex h-full w-full items-center justify-center${
            unavailable ? " saturate-50" : ""
          }`}
          style={{ background: tileToneBackground(categoryName) }}
        >
          <span className="font-display text-[56px] font-extrabold leading-none text-white/60 transition duration-300 group-hover:scale-110 motion-reduce:transform-none motion-reduce:transition-none">
            {name.charAt(0).toUpperCase()}
          </span>
          <span className="absolute inset-0 bg-gradient-to-t from-black/30 via-transparent to-white/[0.06]" />
        </span>
      )}
      {inCartQty > 0 && (
        <span className="absolute right-2 top-2 rounded-full bg-[var(--brand-solid-500)] px-2.5 py-1 font-display text-[13px] font-extrabold leading-none text-white shadow-lg brand-sel-shadow-40 ring-1 ring-white/30">
          ×{inCartQty}
          <span className="sr-only"> in the current bill</span>
        </span>
      )}
      {badge ? (
        /* Promotions ribbon: bottom-left of the photo zone — clear
           of the ×N badge (top-right). Absolutely positioned: the
           card's geometry is exactly what it was without a campaign. */
        <span className="absolute bottom-2 left-2 rounded-full bg-emerald-500 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-white shadow-md ring-1 ring-white/30">
          {badge}
        </span>
      ) : unavailable ? (
        <span className="absolute bottom-2 left-2 rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-white/85 shadow-md ring-1 ring-white/25">
          Unavailable
        </span>
      ) : null}
    </span>
  );
}

// ---------------------------------------------------------------------------
// VIP text zone: category small-caps label (single-line at every
// width — nowrap + ellipsis — because a wrapped label would push
// the fixed name block down and break the row alignment), name +
// price on ONE
// row (name left — 15px in a fixed two-line block, so a one-line
// name reserves the same height as a two-line one and the whole
// row of cards aligns; price right, pinned to the
// name's first line by the row's baseline alignment), then the
// shared meta
// row (TileMeta). `metaVariantNames` / `metaAddonCount` are the
// values the meta row displays — a surface whose own controls
// already present variants/add-ons inline (the storefront's
// configurator) passes empty values so the signals are not
// duplicated on the same card; the prep chip still shows wherever
// the data carries a prep time.
// ---------------------------------------------------------------------------
export function ItemCardText({
  name,
  categoryName,
  pricePaisa,
  variants,
  prepMinutes,
  metaVariantNames,
  metaAddonCount,
}: {
  name: string;
  categoryName: string | null;
  pricePaisa: number;
  variants: ItemCardVariant[];
  prepMinutes: number | null;
  metaVariantNames: string[];
  metaAddonCount: number;
}) {
  const hasVariants = variants.length > 0;
  const priceText = formatPaisa(itemFromPricePaisa(pricePaisa, variants));
  const priceParts = priceText.split(" ");
  return (
    <span className="@container block px-2.5 pt-2.5">
      {categoryName && (
        <span className="block truncate whitespace-nowrap text-[10px] font-bold uppercase leading-none tracking-[0.16em] text-faint">
          {categoryName}
        </span>
      )}
      <span className="mt-1 flex items-baseline gap-2 @max-[175px]:flex-col @max-[175px]:items-end @max-[175px]:gap-0.5">
        <span className="min-w-0 flex-1 line-clamp-3 h-[60px] text-[15px] font-semibold leading-[20px] tracking-tight text-ink @max-[175px]:w-full @max-[175px]:flex-none @max-[175px]:self-stretch">
          {name}
        </span>
        <span className="relative flex shrink-0 items-baseline gap-1.5">
          {hasVariants && (
            <span className="absolute bottom-full right-0 mb-0.5 text-[10px] font-semibold uppercase leading-none tracking-wider text-faint @max-[175px]:static @max-[175px]:mb-0 @max-[175px]:text-[11px]">
              from
            </span>
          )}
          <span className="tnum font-display text-[20px] font-bold leading-none tracking-tight text-accent">
            <span className="text-[13px] font-semibold">{priceParts[0]}</span>{" "}
            {priceParts.slice(1).join(" ")}
          </span>
        </span>
      </span>
      <TileMeta
        prepMinutes={prepMinutes}
        variantNames={metaVariantNames}
        addonCount={metaAddonCount}
      />
    </span>
  );
}

/** Signature finish of the VIP text zone: a 2px brand-gradient
 *  line along the card's bottom edge. */
export function ItemCardAccent() {
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] bg-[linear-gradient(90deg,#2fbf71,#1cab52_52%,#159947)]"
    />
  );
}

// ---------------------------------------------------------------------------
// The full card as a tappable tile (till + waiter): photo zone,
// text zone, accent line — in-cart items get the emerald ring.
// The button behaviour is the surface's own (onPick), and the
// till additionally passes its drag-to-bill pointer handlers.
// ---------------------------------------------------------------------------
export function ItemCard({
  name,
  imageUrl,
  categoryName,
  pricePaisa,
  variants,
  prepMinutes,
  addonCount,
  inCartQty = 0,
  badge,
  unavailable = false,
  onPick,
  dragHandlers,
  isDragSource,
}: {
  name: string;
  imageUrl: string | null;
  categoryName: string | null;
  pricePaisa: number;
  variants: ItemCardVariant[];
  /** Schema 032 prep minutes; NULL/absent hides the chip. */
  prepMinutes: number | null;
  /** Active add-ons across the item's groups (the "+N" teaser). */
  addonCount: number;
  /** Quantity of this item in the surface's current bill/round —
      0 (or omitted) renders no badge and no in-cart ring. Only
      pass a figure the surface genuinely tracks. */
  inCartQty?: number;
  /** Promotions campaign ribbon text (till only today). */
  badge?: string | null;
  /** Greyed, non-interactive presentation for an item the
      surface's data marks unavailable. */
  unavailable?: boolean;
  onPick?: () => void;
  dragHandlers?: {
    onPointerDown: (e: ReactPointerEvent<HTMLButtonElement>) => void;
    onContextMenu: (e: ReactMouseEvent) => void;
  };
  isDragSource?: boolean;
}) {
  const inCart = inCartQty > 0;
  return (
    <button
      onClick={onPick}
      onPointerDown={dragHandlers?.onPointerDown}
      onContextMenu={dragHandlers?.onContextMenu}
      onDragStart={(e) => e.preventDefault()}
      disabled={unavailable}
      className={`group relative flex flex-col select-none overflow-hidden rounded-2xl border bg-panel p-1 pb-3 text-left shadow-md transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/80 motion-reduce:transition-none [-webkit-touch-callout:none]${
        isDragSource ? " opacity-60" : ""
      }${
        unavailable
          ? " cursor-not-allowed border-line opacity-70 ring-1 ring-white/[0.04]"
          : ` hover:-translate-y-1 hover:shadow-lg active:scale-[0.98] motion-reduce:hover:translate-y-0 ${
              inCart
                ? "border-emerald-400/60 ring-2 ring-emerald-400/45 hover:border-emerald-400/80 hover:shadow-emerald-500/15"
                : "border-line ring-1 ring-white/[0.04] brand-hover-border-strong hover:shadow-emerald-500/10"
            }`
      }`}
    >
      <ItemCardPhoto
        imageUrl={imageUrl}
        name={name}
        categoryName={categoryName}
        inCartQty={inCartQty}
        badge={badge}
        unavailable={unavailable}
      />
      <ItemCardText
        name={name}
        categoryName={categoryName}
        pricePaisa={pricePaisa}
        variants={variants}
        prepMinutes={prepMinutes}
        metaVariantNames={variants.map((v) => v.name)}
        metaAddonCount={addonCount}
      />
      <ItemCardAccent />
    </button>
  );
}
