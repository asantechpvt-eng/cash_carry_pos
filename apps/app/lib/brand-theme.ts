// Brand colour — WHOLE-DASHBOARD theming (owner correction,
// 19 Oct 2026: "pury dashboard ki colorscheme customizable ho").
//
// Schema 045 introduced tenant_settings.brand_color for the Desi
// till (lib/brand-color.ts derives its palette). The owner's
// correction widens the SCOPE, not the palette: when a
// desi_restaurant tenant has a brand colour saved, the whole
// signed-in tenant app follows it — sidebar, top bar, primary
// buttons, the Pay button, selected tabs/pills, stat accents —
// while SEMANTIC colours (success green for paid/positive, amber
// warnings, red danger) keep their meanings untouched.
//
// Mechanism (this module is the pure half; AppShell is the
// applier):
//   * globals.css states every brand surface in terms of --brand-*
//     custom properties whose :root defaults are EXACTLY today's
//     emerald literals — so with no variables set, the app renders
//     pixel-identically to before, for every tenant.
//   * When (and only when) the tenant is a desi_restaurant — or,
//     since 6 Dec 2026, a retail-family tenant — AND a brand
//     colour is saved, AppShell computes the variable map
//     here and sets the properties on <html> (documentElement), so
//     portaled UI (modals) inherits them too. Unset colour → this
//     module returns null → AppShell sets nothing → defaults rule.
//   * The colour reaches AppShell through the same channel the
//     till uses: GET /api/settings/general (desi payloads carry
//     brand_color; other tenants' payloads omit the key), with two
//     on-device fallbacks so the theme survives an OFFLINE boot —
//     the shell's own last-saved cache, then the till's offline
//     snapshot (asantech.till.snapshot.v1 → settings.brand_color).
//
// Palette derivation is lib/brand-color.ts ONLY (brandPalette,
// shiftLightness, brandRgba) — never forked here. Pure functions,
// unit-tested (lib/brand-theme.test.ts).

import {
  brandPalette,
  brandRgba,
  normalizeBrandColor,
  shiftLightness,
  validateBrandColorInput,
} from "./brand-color.ts";
import type { KeyValueStorage } from "./boot-identity.ts";
import { isRetailFamilyBusinessType } from "./business-type.ts";

/** The surfaces brandPalette guards its text step against — the
 *  app's two --color-panel values (globals.css @theme + the light
 *  block), the same surfaces DesiTill uses. */
export const BRAND_DARK_SURFACE = "#14211a";
export const BRAND_LIGHT_SURFACE = "#ffffff";

export type BrandThemeMode = "light" | "dark";

/**
 * The full --brand-* variable map for one tenant colour in one
 * mode, or null when there is nothing to theme: the raw value must
 * be a non-empty string (the column's saved state). A junk string
 * normalizes to the default orange — exactly the till's read
 * behaviour (lib/brand-color normalizeBrandColor), so till and
 * dashboard can never disagree about a legacy value.
 */
export function brandThemeVars(
  rawColor: unknown,
  mode: BrandThemeMode,
): Record<string, string> | null {
  if (typeof rawColor !== "string" || rawColor.trim() === "") return null;
  const accent = normalizeBrandColor(rawColor);
  const palette = brandPalette(
    accent,
    mode === "light" ? BRAND_LIGHT_SURFACE : BRAND_DARK_SURFACE,
  );
  const brighter = (d: number) => shiftLightness(accent, d);
  return {
    // Solid brand fills + the primary gradient (.bg-grad-primary,
    // restated in globals.css against these variables).
    "--brand-solid": accent,
    "--brand-solid-400": shiftLightness(accent, 0.12),
    "--brand-solid-500": accent,
    "--brand-solid-600": palette.deep,
    "--brand-grad-1": brighter(0.05),
    "--brand-grad-2": accent,
    "--brand-grad-3": palette.deep,
    "--brand-grad-1h": brighter(0.085),
    "--brand-grad-2h": brighter(0.035),
    "--brand-grad-3h": brighter(-0.055),
    // The "POS" wordmark gradient (.text-gradient-brand): bright
    // steps on dark panels, deep steps on white.
    "--brand-textgrad-1": mode === "light" ? brighter(-0.1) : brighter(0.16),
    "--brand-textgrad-2": mode === "light" ? brighter(-0.04) : brighter(0.04),
    "--brand-textgrad-3": accent,
    // The Phase-6 accent token itself (prices, links, active
    // icons): the palette's contrast-guarded text step, so a pale
    // or deep brand colour still reads on the mode's panels.
    "--color-accent": palette.text,
    // Primary-action glow colour (the shadow-glow utility takes
    // its colour from --tw-shadow-color; globals.css points that
    // at this variable) — the theme's own alpha per mode
    // (0.45 dark / 0.35 light in globals.css).
    "--brand-glow-color": brandRgba(accent, mode === "light" ? 0.35 : 0.45),
    // Ambient body glows (globals.css body background layers).
    "--brand-glow-a": brandRgba(accent, mode === "light" ? 0.05 : 0.08),
    "--brand-glow-b": brandRgba(accent, mode === "light" ? 0.03 : 0.045),
    "--brand-glow-c": brandRgba(accent, mode === "light" ? 0.02 : 0.04),
    // Sidebar + selected-state shadows.
    "--brand-nav-hover": brandRgba(accent, 0.07),
    "--brand-shadow-25": brandRgba(accent, 0.25),
    "--brand-shadow-30": brandRgba(accent, 0.3),
    "--brand-shadow-40": brandRgba(accent, 0.4),
    "--brand-shadow-hover": brandRgba(accent, 0.4),
    // Shell chrome: collapse toggle, identity avatars.
    "--brand-toggle-border": brandRgba(accent, 0.4),
    "--brand-toggle-ring": brandRgba(accent, 0.6),
    "--brand-avatar-a": brandRgba(brighter(0.08), 0.25),
    "--brand-avatar-b": brandRgba(accent, 0.2),
    "--brand-avatar-text": palette.text,
    "--brand-avatar-ring": brandRgba(accent, 0.28),
    // Form focus + secondary (ghost) button hovers.
    "--brand-focus-border": accent,
    "--brand-ring-soft": brandRgba(accent, 0.3),
    "--brand-ring-strong": brandRgba(accent, 0.7),
    "--brand-ghost-border": brandRgba(accent, 0.25),
    "--brand-hover-border": brandRgba(accent, 0.4),
    "--brand-hover-border-strong": brandRgba(accent, 0.5),
    // Accent chips (Home quick-action icons, on-state toggles).
    "--brand-chip-bg": brandRgba(accent, 0.12),
    "--brand-chip-bg-on": brandRgba(accent, 0.15),
    "--brand-chip-text": palette.text,
    // Section-title bar glow (components/ui.tsx).
    "--brand-bar-glow": brandRgba(accent, 0.55),
    // Retail Classic NET TOTAL band (positive state): border/bg
    // alphas match the emerald literals the band carried
    // (40%/10%); text is the palette's guarded text step.
    "--net-band-border": brandRgba(accent, 0.4),
    "--net-band-bg": brandRgba(accent, 0.1),
    "--net-band-text": palette.text,
  };
}

/** Every variable brandThemeVars can emit — the applier's cleanup
 *  list, so a theme that stops applying leaves nothing behind. */
export const BRAND_THEME_VAR_NAMES: readonly string[] = Object.keys(
  brandThemeVars("#F97316", "dark") ?? {},
);

/**
 * The one gate the whole feature hangs on: theming applies ONLY
 * for a desi_restaurant tenant — and, since the Alkareem branding
 * order (6 Dec 2026), a retail-family tenant — with a saved
 * colour. Any other business type — even hypothetically carrying
 * a value — resolves to null (nothing applied), matching the
 * settings API, which omits brand_color from other payloads. A
 * retail tenant with NO colour saved still resolves to null via
 * brandThemeVars, so unbranded retail tenants render exactly as
 * before.
 */
export function resolveBrandTheme(input: {
  businessType: unknown;
  brandColor: unknown;
  mode: BrandThemeMode;
}): Record<string, string> | null {
  if (
    input.businessType !== "desi_restaurant" &&
    !isRetailFamilyBusinessType(input.businessType)
  ) {
    return null;
  }
  return brandThemeVars(input.brandColor, input.mode);
}

// ---- On-device fallbacks (offline boot) ----------------------------

/** The shell's own brand cache slot (one tenant per device
 *  profile, like the boot identity): { slug, color } so a colour
 *  saved by one tenant can never paint another tenant's shell. */
export const BRAND_CACHE_KEY = "asantech.brand-color.v1";

/** The till's offline snapshot key — MUST match SNAPSHOT_KEY in
 *  app/till/TillApp.tsx (the snapshot is written by the till on
 *  every successful online boot; its settings row is the same
 *  /api/settings/general payload, brand_color included). */
export const TILL_SNAPSHOT_KEY = "asantech.till.snapshot.v1";

function asValidColor(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const v = validateBrandColorInput(raw);
  return "color" in v ? v.color : null;
}

export function loadCachedBrandColor(
  storage: KeyValueStorage,
  slug: string | null,
): string | null {
  if (!slug) return null;
  try {
    const raw = storage.get(BRAND_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { slug?: unknown; color?: unknown };
    if (parsed.slug !== slug) return null;
    return asValidColor(parsed.color);
  } catch {
    return null;
  }
}

export function saveCachedBrandColor(
  storage: KeyValueStorage,
  slug: string | null,
  color: string | null,
): void {
  if (!slug) return;
  try {
    if (color === null) {
      // The tenant reset to default: drop the slot entirely so no
      // stale colour can resurrect on the next offline boot.
      storage.remove(BRAND_CACHE_KEY);
      return;
    }
    const valid = asValidColor(color);
    if (!valid) return;
    storage.set(BRAND_CACHE_KEY, JSON.stringify({ slug, color: valid }));
  } catch {
    /* cache is best-effort — the live fetch remains the truth */
  }
}

/** brand_color from the till's offline snapshot, when one exists. */
export function readTillSnapshotBrandColor(
  storage: KeyValueStorage,
): string | null {
  try {
    const raw = storage.get(TILL_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      settings?: { brand_color?: unknown } | null;
    };
    return asValidColor(parsed.settings?.brand_color);
  } catch {
    return null;
  }
}
