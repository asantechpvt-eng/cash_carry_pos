// Photo-less menu tile tones (Design Phase 4 "Signature").
//
// Before Phase 4 the fallback tile hashed the item NAME into the full
// HSL wheel — a new restaurant with no photos got a rainbow grid
// (candy purple, olive, maroon, pink…) that fought the emerald brand.
// Now the fallback is a curated family of six DEEP, desaturated tones
// (emerald, teal, slate, bronze, plum-grey, charcoal-olive — all one
// muted family, saturation ≤ 34%, lightness 16–29%), and the tone is
// chosen BY CATEGORY: every Burgers item reads one tone, every Drink
// another, so a photo-less menu looks organised, never confetti.
// The mapping is a plain deterministic hash of the category name —
// stable across renders, servers and sessions, no state involved.

export interface TileTone {
  from: string;
  to: string;
}

export const TILE_TONES: TileTone[] = [
  { from: "hsl(158 30% 29%)", to: "hsl(161 34% 18%)" }, // deep emerald
  { from: "hsl(186 28% 26%)", to: "hsl(189 32% 16%)" }, // deep teal
  { from: "hsl(215 20% 29%)", to: "hsl(217 24% 18%)" }, // slate
  { from: "hsl(29 30% 28%)", to: "hsl(27 34% 17%)" }, // warm bronze
  { from: "hsl(266 13% 29%)", to: "hsl(268 15% 19%)" }, // muted plum-grey
  { from: "hsl(82 15% 26%)", to: "hsl(84 17% 16%)" }, // charcoal-olive
];

/** The tone for a category name (null/empty → the brand emerald tone). */
export function tileTone(categoryName: string | null | undefined): TileTone {
  const s = (categoryName ?? "").trim().toLowerCase();
  if (!s) return TILE_TONES[0];
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return TILE_TONES[h % TILE_TONES.length];
}

/** Ready-to-use CSS background for a photo-less tile block. */
export function tileToneBackground(categoryName: string | null | undefined): string {
  const t = tileTone(categoryName);
  return `linear-gradient(135deg, ${t.from} 0%, ${t.to} 100%)`;
}
