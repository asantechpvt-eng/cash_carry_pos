// Color Scheme builder (owner order, 8 Dec 2026: "Setting
// configuration m ak color scheme wala option b dalo ta k owner light
// mode or dark dono ki color scheme khud b bna sky or buttons ki b
// sath etc") — the retail tenant owner builds the colour scheme
// himself, separately for LIGHT and DARK mode: Primary, Buttons
// (background + text), Accent, Success, Background, Surface, Text.
//
// This module is the one source of truth for the value's shape, its
// presets, its contrast guards and the CSS variables it becomes.
// Storage is tenant_settings.color_scheme (schema 200): a jsonb
// object { light: {...}, dark: {...} } holding any subset of the
// eight #rrggbb fields per mode. NULL = no custom scheme.
//
// How it applies (AppShell is the applier; this module is the pure
// half, like lib/brand-theme.ts):
//   * No scheme saved -> resolveColorSchemeVars returns null ->
//     AppShell falls back to the existing brand_color path
//     (lib/brand-theme.ts), so every tenant renders EXACTLY as
//     before. A scheme can never break the UI: every field falls
//     back to the Alkareem defaults below, and text/button/accent
//     colours are contrast-guarded before they are emitted.
//   * A scheme saved -> the mode's primary drives the full
//     --brand-* derivation (brandThemeVars), and the other fields
//     override the matching existing tokens: buttonBg -> the
//     primary-button gradient + solid fills, buttonText -> the text
//     on those buttons, accent -> --color-accent, success ->
//     --color-success (+ its text step, which the shared Pill uses),
//     background -> --color-app, surface -> --color-panel +
//     --color-raised, text -> --color-ink (+ a derived --color-ink2).
//     Semantic amber/red are NOT fields and never move.
//
// Pure functions only — client-safe, unit-tested
// (lib/color-scheme.test.ts). The settings API validates with
// validateColorSchemeInput; the retail settings UI offers the
// presets and the per-mode pickers.

import {
  brandRgba,
  contrastRatio,
  normalizeBrandColor,
  onAccentColor,
  relativeLuminance,
  shiftLightness,
} from "./brand-color.ts";
import { brandThemeVars } from "./brand-theme.ts";
import type { KeyValueStorage } from "./boot-identity.ts";
import { isRetailFamilyBusinessType } from "./business-type.ts";
import { isAlkareemSlug } from "./tenant-branding.ts";
import { isDemoMode } from "./demo-mode.ts";

/** The eight colours of one mode, in the order the UI shows them. */
export const COLOR_SCHEME_FIELDS = [
  "primary",
  "buttonBg",
  "buttonText",
  "accent",
  "success",
  "background",
  "surface",
  "text",
] as const;

export type ColorSchemeField = (typeof COLOR_SCHEME_FIELDS)[number];

export type ColorSchemeMode = "light" | "dark";

/** One mode's colours — every field optional (absent = the default). */
export type ColorSchemeModeValue = {
  [K in ColorSchemeField]?: string | null;
};

/** The stored shape: either mode may be absent (absent = default). */
export interface ColorSchemeValue {
  light?: ColorSchemeModeValue | null;
  dark?: ColorSchemeModeValue | null;
}

/** A complete scheme: both modes, every field filled. This is what
 *  the settings card edits and what resolveColorSchemeDefaults
 *  returns. */
export type FullColorScheme = Record<
  ColorSchemeMode,
  Record<ColorSchemeField, string>
>;

/**
 * The Alkareem look, field for field — SOFT premium AK (owner
 * order 21 Dec 2026: "colorscheme theek nahi, aankhon mein parta
 * hai, color bohat zyada hai, aisi banao ke aankhon mein colors na
 * paren"). The AK red/gold identity stays, but muted and only in
 * small accents (buttons, active item, icons): a desaturated brick
 * primary on a light neutral warm-grey ground, white surfaces,
 * charcoal ink. No saturated colour fills a large area. It is the
 * "Reset to default" target and the base every preset and every
 * partial save merges onto. Success stays a soft green — Cash+
 * sense only; Cash- keeps its red text + minus.
 * Contrast (WCAG): white on brick button 6.0:1, ink on background
 * 13.3:1, ink on surface 14.9:1, dark ink on dark surface 14.3:1.
 */
export const DEFAULT_COLOR_SCHEME: FullColorScheme = {
  light: {
    primary: "#9c4a44",
    buttonBg: "#9c4a44",
    buttonText: "#ffffff",
    accent: "#8a4038",
    success: "#2e7d5b",
    background: "#f4f1ec",
    surface: "#ffffff",
    text: "#161311",
  },
  dark: {
    primary: "#9c4a44",
    buttonBg: "#9c4a44",
    buttonText: "#ffffff",
    accent: "#c9a86a",
    success: "#3d9970",
    background: "#171615",
    surface: "#201e1c",
    text: "#f2ede8",
  },
};

/** The shared Pill's green text step (ui.tsx) — a soft green
 *  (owner Dec 21 eye-friendly scheme; was bright emerald-300).
 *  Used literally whenever the
 *  success colour is the default, so a default scheme never shifts
 *  a pill; any other success colour gets a guarded text step. */
export const DEFAULT_SUCCESS_TEXT = "#7fbfa3";

/** The dark ink used on a light button (the onAccentColor flip). */
const DARK_BUTTON_INK = "#14231a";

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

function isHex(value: unknown): value is string {
  return typeof value === "string" && HEX_RE.test(value.trim());
}

/**
 * Strict validator for SAVES (the settings API): the value must be
 * an object with only "light"/"dark" keys, each an object with only
 * the eight field keys, each a "#rrggbb" string or null (null =
 * unset, dropped). Returns the normalized scheme, or an error.
 * `null` input means "reset to default" and validates as null.
 */
export function validateColorSchemeInput(
  raw: unknown,
): { scheme: ColorSchemeValue | null } | { error: string } {
  if (raw === null || raw === undefined) return { scheme: null };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "colorScheme must be an object with light/dark modes" };
  }
  const out: ColorSchemeValue = {};
  for (const [modeKey, modeValue] of Object.entries(
    raw as Record<string, unknown>,
  )) {
    if (modeKey !== "light" && modeKey !== "dark") {
      return { error: `colorScheme has unknown mode "${modeKey}"` };
    }
    if (modeValue === null || modeValue === undefined) continue;
    if (typeof modeValue !== "object" || Array.isArray(modeValue)) {
      return { error: `colorScheme.${modeKey} must be an object` };
    }
    const modeOut: ColorSchemeModeValue = {};
    for (const [fieldKey, fieldValue] of Object.entries(
      modeValue as Record<string, unknown>,
    )) {
      if (
        !(COLOR_SCHEME_FIELDS as readonly string[]).includes(fieldKey)
      ) {
        return {
          error: `colorScheme.${modeKey} has unknown field "${fieldKey}"`,
        };
      }
      if (fieldValue === null || fieldValue === undefined) continue;
      if (!isHex(fieldValue)) {
        return {
          error: `colorScheme.${modeKey}.${fieldKey} must be a hex colour like #1FA84A`,
        };
      }
      modeOut[fieldKey as ColorSchemeField] =
        fieldValue.trim().toLowerCase();
    }
    out[modeKey as ColorSchemeMode] = modeOut;
  }
  return { scheme: out };
}

/**
 * Lenient reader for READS (AppShell, the settings card): anything
 * that is not a clean partial scheme resolves to null, so a legacy
 * or junk stored value renders exactly as before. Never throws.
 */
export function parseColorScheme(raw: unknown): ColorSchemeValue | null {
  if (raw === null || raw === undefined) return null;
  const parsed = validateColorSchemeInput(raw);
  if ("error" in parsed) return null;
  return parsed.scheme;
}

/**
 * The full scheme the settings card edits: the stored value merged
 * over the defaults, both modes, every field filled. A tenant with
 * no scheme saved gets exactly DEFAULT_COLOR_SCHEME. Null/unset
 * stored fields are dropped (never override a default with null).
 */
export function resolveColorSchemeDefaults(raw: unknown): FullColorScheme {
  const stored = parseColorScheme(raw);
  return {
    light: mergeMode(DEFAULT_COLOR_SCHEME.light, stored?.light),
    dark: mergeMode(DEFAULT_COLOR_SCHEME.dark, stored?.dark),
  };
}

function mergeMode(
  base: Record<ColorSchemeField, string>,
  override: ColorSchemeModeValue | null | undefined,
): Record<ColorSchemeField, string> {
  const out: Record<ColorSchemeField, string> = { ...base };
  if (!override) return out;
  for (const field of COLOR_SCHEME_FIELDS) {
    const value = override[field];
    if (typeof value === "string") out[field] = value;
  }
  return out;
}

/** Guard: step a colour's lightness away from the surface until it
 *  reads as text at the given contrast (or the range runs out) —
 *  the same shape as brand-color's guardText, which is not exported.
 *  A colour that already reads is returned unchanged. */
function guardTextOnSurface(
  color: string,
  surface: string,
  minContrast: number,
): string {
  if (contrastRatio(color, surface) >= minContrast) return color;
  const dir = relativeLuminance(surface) > 0.5 ? -1 : 1;
  let out = color;
  for (let i = 0; i < 20; i++) {
    out = shiftLightness(out, dir * 0.04);
    if (contrastRatio(out, surface) >= minContrast) break;
    if (out === "#000000" || out === "#ffffff") break;
  }
  return out;
}

/**
 * The full CSS variable map for one mode of a tenant's scheme, or
 * null when there is nothing to theme: the business type must be
 * one AppShell themes (desi_restaurant or retail-family) AND the
 * mode must carry at least one field. A missing mode falls back to
 * the brand-colour path (the caller applies resolveBrandTheme
 * instead), so a light-only scheme never repaints dark mode.
 *
 * `brandColor` is the tenant's saved brand_color (the fallback for
 * the primary when the scheme does not set one) — for cashcarry
 * that is the AK red, so a partial scheme never regresses the Alkareem
 * look.
 */
export function resolveColorSchemeVars(input: {
  businessType: unknown;
  colorScheme: unknown;
  brandColor?: unknown;
  mode: ColorSchemeMode;
  tenantSlug?: unknown;
}): Record<string, string> | null {
  if (
    input.businessType !== "desi_restaurant" &&
    !isRetailFamilyBusinessType(input.businessType)
  ) {
    return null;
  }
  // Alkareem (cashcarry) ALWAYS renders the AK red/gold scheme
  // (owner Dec 16: "active menu green fix, poora software AK
  // red/gold, green sirf Cash+"). With no scheme saved — or a
  // scheme missing this mode — the AK defaults apply instead of
  // falling through to the emerald CSS defaults, which is exactly
  // how the active menu item came back green. A saved custom
  // scheme still wins field by field.
  const isAlkareem = isAlkareemSlug(input.tenantSlug);
  const stored = parseColorScheme(input.colorScheme);
  const modeValue = stored?.[input.mode] ?? {};
  if (Object.keys(modeValue).length === 0 && !isAlkareem) return null;
  const defaults = DEFAULT_COLOR_SCHEME[input.mode];
  const get = (field: ColorSchemeField): string =>
    modeValue[field] ?? defaults[field];
  // The primary: the scheme's own value, else the tenant's saved
  // brand colour, else the scheme default — for cashcarry the brand
  // colour is the AK red, so a partial scheme never regresses the
  // Alkareem look.
  // The pre-16-Dec Alkareem green never repaints the brand again,
  // wherever it still sits (saved scheme, brand colour, cache) —
  // and neither does the saturated 16-Dec AK red (#c1272d): owner
  // Dec 21 found it too much colour on the eyes, so a saved copy
  // of the old default softens to the muted brick automatically.
  const akRemap = (hex: string): string =>
    isAlkareem &&
    ["#1fa84a", "#c1272d"].includes(hex.trim().toLowerCase())
      ? defaults.primary
      : hex;
  const primaryResolved = akRemap(
    modeValue.primary ??
      (typeof input.brandColor === "string" && input.brandColor.trim() !== ""
        ? normalizeBrandColor(input.brandColor)
        : defaults.primary),
  );
  const buttonBg = akRemap(modeValue.buttonBg ?? primaryResolved);
  const surface = get("surface");
  const background = get("background");
  const textDefault = defaults.text;
  const textRaw = get("text");
  const text =
    textRaw === textDefault
      ? textRaw
      : guardTextOnSurface(
          guardTextOnSurface(textRaw, background, 4.5),
          surface,
          4.5,
        );
  const accentDefault = defaults.accent;
  const accentRaw = get("accent");
  const accent =
    accentRaw === accentDefault
      ? accentRaw
      : guardTextOnSurface(accentRaw, surface, 3.0);
  const successRaw = get("success");
  const successText =
    successRaw === defaults.success
      ? // Mode-aware soft green text: deep enough to read on a pale
        // tint in light mode (5.0:1), soft on dark panels.
        input.mode === "light"
        ? "#2e7d5b"
        : DEFAULT_SUCCESS_TEXT
      : guardTextOnSurface(successRaw, surface, 3.0);
  const buttonTextRaw = get("buttonText");
  let buttonText = buttonTextRaw;
  if (buttonTextRaw !== defaults.buttonText) {
    if (contrastRatio(buttonTextRaw, buttonBg) < 4.5) {
      const white = contrastRatio("#ffffff", buttonBg);
      const dark = contrastRatio(DARK_BUTTON_INK, buttonBg);
      buttonText = white >= dark ? "#ffffff" : DARK_BUTTON_INK;
    }
  }
  // The primary drives the whole --brand-* derivation (gradients,
  // chips, glows, sidebar, NET TOTAL band) exactly as a saved
  // brand colour does today.
  const vars: Record<string, string> = {
    ...(brandThemeVars(primaryResolved, input.mode) ?? {}),
  };
  // Buttons: the gradient + solid fills follow buttonBg (derived
  // the same way brandThemeVars derives them from the accent).
  vars["--brand-solid"] = buttonBg;
  vars["--brand-solid-400"] = shiftLightness(buttonBg, 0.12);
  vars["--brand-solid-500"] = buttonBg;
  vars["--brand-solid-600"] = shiftLightness(buttonBg, -0.09);
  vars["--brand-grad-1"] = shiftLightness(buttonBg, 0.05);
  vars["--brand-grad-2"] = buttonBg;
  vars["--brand-grad-3"] = shiftLightness(buttonBg, -0.09);
  vars["--brand-grad-1h"] = shiftLightness(buttonBg, 0.085);
  vars["--brand-grad-2h"] = shiftLightness(buttonBg, 0.035);
  vars["--brand-grad-3h"] = shiftLightness(buttonBg, -0.055);
  vars["--brand-glow-color"] = brandRgba(
    buttonBg,
    input.mode === "light" ? 0.35 : 0.45,
  );
  // Text on primary buttons (.bg-grad-primary reads this var).
  vars["--brand-button-text"] = buttonText;
  // The remaining tokens the scheme owns.
  vars["--color-accent"] = accent;
  vars["--color-success"] = successRaw;
  vars["--color-success-text"] = successText;
  vars["--color-app"] = background;
  vars["--color-panel"] = surface;
  vars["--color-raised"] = surface;
  vars["--color-ink"] = text;
  vars["--color-ink2"] = `color-mix(in oklab, ${text} 88%, ${surface} 12%)`;
    if (input.mode === "dark") {
    // Owner Dec 22, 2026: dark mode text was gray/dull — main text
    // must read WHITE and clear, secondary text clearly readable,
    // never gray-on-dark. The CSS defaults for muted/faint/lines
    // are mint-tinted, so under a saved scheme (e.g. Demo Bakery
    // cocoa) they stayed dull gray-green on brown. Derive every
    // quiet token from the scheme's own text/surface instead:
    // ink2 near-white, muted light, faint still readable, borders
    // and inset in the scheme's family. Light mode untouched.
    vars["--color-ink2"] =
      `color-mix(in oklab, ${text} 90%, ${surface} 10%)`;
    vars["--color-muted"] =
      `color-mix(in oklab, ${text} 78%, ${surface} 22%)`;
    vars["--color-faint"] =
      `color-mix(in oklab, ${text} 64%, ${surface} 36%)`;
    vars["--color-inset"] =
      `color-mix(in oklab, ${background} 72%, ${surface} 28%)`;
    vars["--color-line"] =
      `color-mix(in oklab, ${surface} 82%, ${text} 18%)`;
    vars["--color-line2"] =
      `color-mix(in oklab, ${surface} 74%, ${text} 26%)`;
    vars["--color-line3"] =
      `color-mix(in oklab, ${surface} 64%, ${text} 36%)`;
    vars["--color-shimmer"] =
      `color-mix(in oklab, ${surface} 86%, ${text} 14%)`;
  }
  if (isAlkareem) {
    // Neutral AK surface tokens: the CSS defaults for inset/lines/
    // muted text are mint-green tinted, so without these the
    // borders and quiet text stayed green under the AK brand
    // (owner: green sirf Cash+; Dec 21: colour aankhon mein na pare,
    // so these are near-neutral warm greys, not cream/orange).
    const warm =
      input.mode === "light"
        ? {
            // Neutral warm-grey (Dec 21 soft scheme): hairlines and
            // quiet text carry almost no colour, so panels separate
            // by tone, not by tint. Muted text 5.7:1 on white.
            "--color-inset": "#efeae3",
            "--color-line": "#e3ddd3",
            "--color-line2": "#d5ccbd",
            "--color-line3": "#b8ab97",
            "--color-muted": "#453d37",
            "--color-faint": "#5d534c",
            "--color-shimmer": "#ece5da",
          }
        : {
            "--color-inset": "#1a1817",
            "--color-line": "#332f2c",
            "--color-line2": "#453f3a",
            "--color-line3": "#5c534c",
            "--color-muted": "#b8a99e",
            "--color-faint": "#97887c",
            "--color-shimmer": "#2a2724",
          };
    Object.assign(vars, warm);
  }
  return vars;
}

/** Every variable resolveColorSchemeVars can emit — the applier's
 *  cleanup list, so a scheme that stops applying leaves nothing
 *  behind. */
export const COLOR_SCHEME_VAR_NAMES: readonly string[] = Object.keys(
  resolveColorSchemeVars({
    businessType: "retail",
    colorScheme: DEFAULT_COLOR_SCHEME,
    mode: "dark",
    tenantSlug: "cashcarry",
  }) ?? {},
);

/** Ready themes — full schemes, both modes (owner order 21 Dec
 *  2026: "setting mein themes banao taake apne hisaab se owner
 *  theme select kar sake, atleast 10 themes hon"). Every theme is
 *  soft and eye-friendly: a muted primary used only in small
 *  accents, a light near-neutral tinted ground, white-ish
 *  surfaces and dark readable text. No saturated colour fills a
 *  large area in any theme. Success stays the soft Cash+ green
 *  and Cash- keeps its red text + minus in every theme (the
 *  semantic red is never a theme field). */
export interface ColorSchemePreset {
  id: string;
  label: string;
  scheme: Record<ColorSchemeMode, Record<ColorSchemeField, string>>;
}

interface ThemeTints {
  lightBg: string;
  lightSurface: string;
  lightText: string;
  darkBg: string;
  darkSurface: string;
  darkText: string;
}

function preset(
  id: string,
  label: string,
  primary: string,
  accentLight: string,
  accentDark: string,
  tints: ThemeTints,
): ColorSchemePreset {
  const buttonText = onAccentColor(primary);
  return {
    id,
    label,
    scheme: {
      light: {
        ...DEFAULT_COLOR_SCHEME.light,
        primary,
        buttonBg: primary,
        buttonText,
        accent: accentLight,
        background: tints.lightBg,
        surface: tints.lightSurface,
        text: tints.lightText,
      },
      dark: {
        ...DEFAULT_COLOR_SCHEME.dark,
        primary,
        buttonBg: primary,
        buttonText,
        accent: accentDark,
        background: tints.darkBg,
        surface: tints.darkSurface,
        text: tints.darkText,
      },
    },
  };
}

export const COLOR_SCHEME_PRESETS: ColorSchemePreset[] = [
  {
    id: "alkareem",
    label: isDemoMode() ? "Soft (default)" : "Alkareem Soft (default)",
    scheme: DEFAULT_COLOR_SCHEME,
  },
  preset("royal-blue", "Soft Blue", "#4a6396", "#425a87", "#93a9cc", {
    lightBg: "#eef1f6", lightSurface: "#ffffff", lightText: "#12161d",
    darkBg: "#14181f", darkSurface: "#1d232e", darkText: "#e9edf4",
  }),
  preset("gold", "Soft Gold", "#9a6b3f", "#8a5f36", "#c9a86a", {
    lightBg: "#f6f1e7", lightSurface: "#fffdf8", lightText: "#1a140d",
    darkBg: "#1a1712", darkSurface: "#242019", darkText: "#f3ecdd",
  }),
  preset("teal", "Soft Teal", "#3f7d74", "#356b63", "#8fbdb4", {
    lightBg: "#ecf3f1", lightSurface: "#ffffff", lightText: "#101a18",
    darkBg: "#121a19", darkSurface: "#1b2624", darkText: "#e6f0ed",
  }),
  preset("violet", "Soft Violet", "#6f5b9e", "#62508c", "#b3a6d4", {
    lightBg: "#f1eff6", lightSurface: "#ffffff", lightText: "#16131f",
    darkBg: "#17151f", darkSurface: "#211e2c", darkText: "#edeaf5",
  }),
  preset("crimson", "Soft Crimson", "#9c4a52", "#8a4049", "#c98a92", {
    lightBg: "#f6eeee", lightSurface: "#fffafa", lightText: "#1d1213",
    darkBg: "#1b1516", darkSurface: "#261e1f", darkText: "#f4e9ea",
  }),
  preset("sage", "Soft Sage", "#5d7a52", "#4f6a45", "#a3bd97", {
    lightBg: "#eff3ec", lightSurface: "#ffffff", lightText: "#141a10",
    darkBg: "#151a13", darkSurface: "#1f261c", darkText: "#ebf1e6",
  }),
  preset("slate", "Soft Slate", "#55606e", "#49525f", "#9aa7b5", {
    lightBg: "#eff1f3", lightSurface: "#ffffff", lightText: "#13171b",
    darkBg: "#15181c", darkSurface: "#1f242a", darkText: "#e9edf1",
  }),
  preset("rose", "Soft Rose", "#a05c6e", "#8d4f60", "#cfa0ad", {
    lightBg: "#f7eff1", lightSurface: "#fffafb", lightText: "#1e1215",
    darkBg: "#1c1518", darkSurface: "#281e22", darkText: "#f5e9ec",
  }),
  preset("sand", "Soft Sand", "#8a6d4a", "#785e3e", "#c4a97e", {
    lightBg: "#f5f0e6", lightSurface: "#fffdf7", lightText: "#1a150d",
    darkBg: "#191611", darkSurface: "#23201a", darkText: "#f2ecdf",
  }),
  preset("sky", "Soft Sky", "#446d89", "#3a5f78", "#97bcd4", {
    lightBg: "#edf3f7", lightSurface: "#ffffff", lightText: "#111a20",
    darkBg: "#121a20", darkSurface: "#1b262e", darkText: "#e7f0f5",
  }),
  preset("plum", "Soft Plum", "#7d5570", "#6c4961", "#bd9bb0", {
    lightBg: "#f4eff2", lightSurface: "#fffafd", lightText: "#1a1419",
    darkBg: "#1a1519", darkSurface: "#251e24", darkText: "#f2eaf0",
  }),
];

// ---- On-device cache (offline boot, same pattern as the brand
// colour cache in lib/brand-theme.ts) ------------------------------

/** The shell's own scheme cache slot (one tenant per device
 *  profile): { slug, scheme } so a scheme saved by one tenant can
 *  never paint another tenant's shell. */
export const COLOR_SCHEME_CACHE_KEY = "asantech.color-scheme.v1";

/** Dispatched (window event) after a save/reset so AppShell
 *  re-applies the scheme immediately, without a reload. */
export const COLOR_SCHEME_CHANGED_EVENT = "asantech:color-scheme-changed";

export function loadCachedColorScheme(
  storage: KeyValueStorage,
  slug: string | null,
): ColorSchemeValue | null {
  if (!slug) return null;
  try {
    const raw = storage.get(COLOR_SCHEME_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { slug?: unknown; scheme?: unknown };
    if (parsed.slug !== slug) return null;
    return parseColorScheme(parsed.scheme);
  } catch {
    return null;
  }
}

export function saveCachedColorScheme(
  storage: KeyValueStorage,
  slug: string | null,
  scheme: ColorSchemeValue | null,
): void {
  if (!slug) return;
  try {
    if (scheme === null) {
      storage.remove(COLOR_SCHEME_CACHE_KEY);
      return;
    }
    const parsed = parseColorScheme(scheme);
    if (!parsed) return;
    storage.set(
      COLOR_SCHEME_CACHE_KEY,
      JSON.stringify({ slug, scheme: parsed }),
    );
  } catch {
    /* cache is best-effort — the live fetch remains the truth */
  }
}
