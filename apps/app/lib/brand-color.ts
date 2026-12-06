// Brand colour (schema 045) — the desi_restaurant tenant owner's
// own accent, chosen to match the restaurant's logo/brand (owner
// order, 19 Oct 2026: "colorscheme customizable ho logo k hisab sy
// — owner khud colorscheme theme set kar sakay"). Stored as
// tenant_settings.brand_color (a bare "#rrggbb" string, NULL = the
// default). Consumers: the Desi till (its --desi-* palette) and —
// since the owner's same-day correction, "pury dashboard ki
// colorscheme customizable ho" — the whole tenant dashboard via
// lib/brand-theme.ts. Restaurant and retail tenants never see the
// setting and their screens never read it.
//
// This module is the one source of truth for the value's shape and
// for every colour derived from it: the settings API validates with
// it, the settings UI offers its presets, and DesiTill turns the
// stored hex into its full accent palette (fill, hover, soft tints,
// ring, and a contrast-guarded text variant) with it. Pure functions
// only — client-safe, unit-tested (lib/brand-color.test.ts).

/** The pre-045 accent: the approved Desi till orange. A tenant that
 *  has never set a brand colour renders EXACTLY this, in both the
 *  light and the dark Desi till. */
export const DEFAULT_BRAND_COLOR = "#F97316";

/** The ink the approved light Desi till pairs with the default
 *  orange for small accent text (Tailwind orange-600, #ea580c). */
export const DEFAULT_BRAND_DEEP = "#ea580c";

/** Preset swatches the settings UI offers (the default first).
 *  Chosen to be plausible restaurant brand colours that survive
 *  both the light till (on white) and the dark till. */
export const BRAND_COLOR_PRESETS: { hex: string; label: string }[] = [
  { hex: "#F97316", label: "KKR Orange (default)" },
  { hex: "#C8102E", label: "Crimson" },
  { hex: "#166534", label: "Deep Green" },
  { hex: "#1D4ED8", label: "Royal Blue" },
  { hex: "#7C3AED", label: "Violet" },
  { hex: "#B45309", label: "Amber Bronze" },
  { hex: "#0F766E", label: "Teal" },
  { hex: "#BE185D", label: "Magenta" },
];

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

/**
 * Strict validator for SAVES (the settings API): the value must be
 * a "#rrggbb" string. Returns the normalized (lowercase) hex, or an
 * error. Mirrors the validateXInput shape of lib/till-panel /
 * lib/home-widgets — `{ color }` on success, `{ error }` on failure.
 */
export function validateBrandColorInput(
  raw: unknown,
): { color: string } | { error: string } {
  if (typeof raw !== "string" || !HEX_RE.test(raw.trim())) {
    return { error: "brandColor must be a hex colour like #F97316" };
  }
  return { color: raw.trim().toLowerCase() };
}

/**
 * Lenient normalizer for READS: anything that is not a clean
 * "#rrggbb" (NULL, a legacy value, junk) resolves to the default
 * orange, so the till can never be broken by a bad stored value.
 */
export function normalizeBrandColor(raw: unknown): string {
  if (typeof raw === "string" && HEX_RE.test(raw.trim())) {
    return raw.trim().toLowerCase();
  }
  return DEFAULT_BRAND_COLOR.toLowerCase();
}

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export function hexToRgb(hex: string): Rgb {
  const n = normalizeBrandColor(hex);
  return {
    r: parseInt(n.slice(1, 3), 16),
    g: parseInt(n.slice(3, 5), 16),
    b: parseInt(n.slice(5, 7), 16),
  };
}

export function rgbToHex({ r, g, b }: Rgb): string {
  const c = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v)))
      .toString(16)
      .padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`;
}

/** An rgba() string for the accent at the given alpha (tints/rings). */
export function brandRgba(hex: string, alpha: number): string {
  const { r, g, b } = hexToRgb(hex);
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${r},${g},${b},${a})`;
}

/** WCAG relative luminance (0 = black, 1 = white). */
export function relativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  const f = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

/** WCAG contrast ratio between two hex colours (1..21). */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

interface Hsl {
  h: number;
  s: number;
  l: number;
}

function hexToHsl(hex: string): Hsl {
  const { r, g, b } = hexToRgb(hex);
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
  else if (max === gn) h = ((bn - rn) / d + 2) * 60;
  else h = ((rn - gn) / d + 4) * 60;
  return { h, s, l };
}

function hslToHex({ h, s, l }: Hsl): string {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let rgb: [number, number, number];
  if (h < 60) rgb = [c, x, 0];
  else if (h < 120) rgb = [x, c, 0];
  else if (h < 180) rgb = [0, c, x];
  else if (h < 240) rgb = [0, x, c];
  else if (h < 300) rgb = [x, 0, c];
  else rgb = [c, 0, x];
  return rgbToHex({
    r: (rgb[0] + m) * 255,
    g: (rgb[1] + m) * 255,
    b: (rgb[2] + m) * 255,
  });
}

/** Shift a colour's HSL lightness by the given points (−1..1). */
export function shiftLightness(hex: string, delta: number): string {
  const hsl = hexToHsl(hex);
  return hslToHex({
    ...hsl,
    l: Math.max(0, Math.min(1, hsl.l + delta)),
  });
}

/**
 * The text colour to put ON an accent-filled surface (Pay Now, the
 * selected category tab): white, unless the accent is so light that
 * white would vanish (a yellow brand colour), in which case the deep
 * navy ink the light till uses for text. Decided by luminance so it
 * flips automatically per colour — never white-on-yellow.
 */
export function onAccentColor(accent: string): string {
  return relativeLuminance(accent) > 0.45 ? "#1e2a4a" : "#ffffff";
}

export interface BrandPalette {
  /** The accent itself — fills (Pay Now, selected tab), prices. */
  accent: string;
  /** Hover/pressed step of the accent (Pay Now hover). */
  hover: string;
  /** The deeper step for small accent TEXT on surfaces (chips,
   *  the "Adjusted" pill, promo labels) — the role #ea580c plays
   *  for the default orange. */
  deep: string;
  /** accent, contrast-guarded for use as TEXT on the given surface
   *  colour: returned unchanged when it already reads (the default
   *  orange always does), darkened/lightened in steps only when a
   *  brand colour would otherwise disappear into the surface. */
  text: string;
  /** Soft tint backgrounds (selected-table tile, chips, table
   *  picker selection) — accent at low alpha. */
  soft: string;
  softer: string;
  /** Focus/selection rings — accent at mid alpha. */
  ring: string;
  /** The colour text takes when it sits ON the accent. */
  onAccent: string;
  /** A lighter step for the top gradient bar's second stop. */
  light: string;
  /** A pale step for the photo-placeholder initial on item cards
   *  (the role orange-300 plays for the default). */
  faint: string;
}

const MIN_TEXT_CONTRAST = 3.0;

/** Guard: step a colour's lightness away from the surface until it
 *  reads as text (or the lightness range runs out). */
function guardText(accent: string, surface: string): string {
  if (contrastRatio(accent, surface) >= MIN_TEXT_CONTRAST) return accent;
  // Darken on a light surface, lighten on a dark one.
  const dir = relativeLuminance(surface) > 0.5 ? -1 : 1;
  let out = accent;
  for (let i = 0; i < 20; i++) {
    out = shiftLightness(out, dir * 0.04);
    if (contrastRatio(out, surface) >= MIN_TEXT_CONTRAST) break;
    const l = hexToHsl(out).l;
    if (l <= 0.02 || l >= 0.98) break;
  }
  return out;
}

/**
 * Derive the Desi till's full accent palette from the tenant's brand
 * colour for one rendering mode. `surface` is the mode's panel
 * colour (white in light, the app dark panel in dark) — the text
 * guard measures against it.
 *
 * With the default orange in light mode every value reduces to the
 * approved pre-045 literals (#F97316 fills, #ea580c deep text and
 * Pay Now hover, orange tints/rings) — the light look is unchanged
 * by construction.
 */
export function brandPalette(rawColor: unknown, surface: string): BrandPalette {
  const accent = normalizeBrandColor(rawColor);
  const isDefault = accent === DEFAULT_BRAND_COLOR.toLowerCase();
  const deep = isDefault ? DEFAULT_BRAND_DEEP : shiftLightness(accent, -0.09);
  const hover = deep;
  // The default orange IS the approved look in both modes (2.8:1 on
  // white for the large bold prices it colours, ~5.9:1 on the dark
  // panel) — it is never guard-shifted. Only a tenant-chosen colour
  // is guarded, from its deep step.
  const text = isDefault ? accent : guardText(deep, surface);
  return {
    accent,
    hover,
    deep,
    text,
    soft: brandRgba(accent, 0.1),
    softer: brandRgba(accent, 0.05),
    ring: brandRgba(accent, 0.4),
    onAccent: onAccentColor(accent),
    light: shiftLightness(accent, 0.1),
    faint: shiftLightness(accent, 0.22),
  };
}
