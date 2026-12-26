// Light / dark mode (owner request, 13 Oct 2026: "dark and light
// mode ke sath"; restored for Cash & Carry 21 Dec 2026: "dark mode
// bhi lagana tha"). The light palette exists only under
// html[data-theme="light"] (token overrides in globals.css), and
// the attribute is set only when the choice is "light".
//
// Two preference scopes:
//   * Platform / restaurant shells: ONE preference per browser
//     (THEME_STORAGE_KEY), dark by default — unchanged behaviour.
//   * Retail (Cash & Carry): the owner-selected Settings theme is
//     the shop theme (light = black text, dark = the same theme's
//     soft dark palette), while light/dark itself is a PER-USER
//     choice on this device (retailThemeStorageKey), light by
//     default. A counter can switch their own screen to dark
//     without changing the owner's theme or anyone else's screen.
//     The last retail choice on the device is mirrored to
//     RETAIL_THEME_LAST_KEY so the login screen opens in the same
//     mode the last user left it in.
//
// No-flash design mirrors lib/sidebar.ts: the root layout inlines
// THEME_INIT_SCRIPT as the first thing in <body>, so the attribute
// is on <html> BEFORE first paint. React never re-renders for
// theme — the toggle flips the attribute + localStorage, CSS and
// the shell's palette observer do the rest.
//
// FLASH FIX (owner Dec 26 2026: "aksar page load par purani dark
// theme ka ak dafa jhatka b ata h"): the old init script read ONLY
// the platform key (THEME_STORAGE_KEY). The retail shell never
// writes that key — its choice lives under the per-user retail key
// (+ the device mirror), and retail's DEFAULT is light. So every
// retail page load painted the default DARK palette first, and the
// light attribute only landed when AppShell's /api/me effect (or
// the login page's branding effect) ran after mount — one visible
// dark jhatka on every load. The script below now resolves the
// RETAIL choice pre-paint, in the same order the app itself does:
//   1. the boot identity's user (lib/boot-identity.ts) → that
//      user's own per-user retail key;
//   2. the device mirror (RETAIL_THEME_LAST_KEY) — the login
//      screen's source, and the fallback when the boot identity
//      was cleared;
//   3. the platform key — restaurant/platform shells only, whose
//      behaviour is byte-identical to before.
// A device with no retail trace at all keeps the platform rule.

export const THEME_STORAGE_KEY = "asantech-theme";

/** Last retail light/dark choice on this device (login screen). */
export const RETAIL_THEME_LAST_KEY = "asantech-theme-retail:last";

export type ThemeMode = "dark" | "light";

/** Boot-identity storage slot (lib/boot-identity.ts BOOT_IDENTITY_KEY)
 *  — duplicated here as a literal because the pre-paint script is a
 *  self-contained string; theme.test.ts pins the two together. */
export const BOOT_IDENTITY_STORAGE_KEY = "asantech.boot-identity.v1";

/** Retail-family business types (lib/business-type.ts
 *  RETAIL_FAMILY_BUSINESS_TYPES) — same duplication reason as
 *  above; pinned by theme.test.ts. */
export const RETAIL_FAMILY_TYPES: readonly string[] = [
  "retail",
  "bakery",
  "department_store",
];

/** The per-user retail storage key for the user recorded in a raw
 *  boot-identity record, or null when the record is missing,
 *  malformed, or not a retail-family tenant. Pure mirror of
 *  retailThemeStorageKey over the parsed record, so the pre-paint
 *  script and its tests share one definition. */
export function retailThemeKeyFromBootIdentity(
  raw: string | null | undefined,
): string | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as {
      businessType?: unknown;
      tenant?: { slug?: unknown } | null;
      user?: { email?: unknown } | null;
    } | null;
    if (!parsed || typeof parsed !== "object") return null;
    if (
      typeof parsed.businessType !== "string" ||
      !RETAIL_FAMILY_TYPES.includes(parsed.businessType)
    ) {
      return null;
    }
    if (!parsed.tenant || !parsed.user) return null;
    const slug =
      typeof parsed.tenant.slug === "string" ? parsed.tenant.slug : null;
    const email =
      typeof parsed.user.email === "string" ? parsed.user.email : null;
    return retailThemeStorageKey(slug, email);
  } catch {
    return null;
  }
}

/** Resolve the mode the pre-paint script must apply, from the raw
 *  storage values the script can read synchronously:
 *    retailStored — the boot-identity user's own per-user value
 *      (undefined = no retail boot identity on this device);
 *    retailLast — the device mirror (null = never written);
 *    platform — the platform key (restaurant/platform shells).
 *  Retail sources win whenever a retail trace exists; retail
 *  resolves light-by-default (resolveRetailTheme). The platform
 *  rule is unchanged: light only on an explicit "light". */
export function resolvePrePaintTheme(input: {
  retailStored?: string | null;
  retailLast?: string | null;
  platform?: string | null;
}): ThemeMode {
  if (input.retailStored !== undefined) {
    return resolveRetailTheme(input.retailStored);
  }
  if (input.retailLast !== undefined && input.retailLast !== null) {
    return resolveRetailTheme(input.retailLast);
  }
  return input.platform === "light" ? "light" : "dark";
}

export const THEME_INIT_SCRIPT = `try{var ls=window.localStorage,mode=null,raw=ls.getItem("${BOOT_IDENTITY_STORAGE_KEY}"),id=null;try{id=raw?JSON.parse(raw):null;}catch(e){}if(id&&${JSON.stringify(RETAIL_FAMILY_TYPES)}.indexOf(id.businessType)>=0&&id.tenant&&id.user){var slug=typeof id.tenant.slug==="string"?id.tenant.slug:"retail",user=typeof id.user.email==="string"?id.user.email:"user",k="asantech-theme-retail:"+slug.trim().toLowerCase()+":"+user.trim().toLowerCase();mode=ls.getItem(k)==="dark"?"dark":"light";}if(mode===null){var last=ls.getItem("${RETAIL_THEME_LAST_KEY}");if(last!==null){mode=last==="dark"?"dark":"light";}}if(mode===null){mode=ls.getItem("${THEME_STORAGE_KEY}")==="light"?"light":"dark";}if(mode==="light"){document.documentElement.dataset.theme="light";}}catch(e){}`;

/** Per-user retail preference key: tenant + username, so the owner
 *  and Counter 1 sharing one PC keep separate light/dark choices. */
export function retailThemeStorageKey(
  tenantSlug: string | null | undefined,
  username: string | null | undefined,
): string {
  const tenant = (tenantSlug ?? "retail").trim().toLowerCase() || "retail";
  const user = (username ?? "user").trim().toLowerCase() || "user";
  return `asantech-theme-retail:${tenant}:${user}`;
}

/** Retail default is light (black text); only an explicit stored
 *  "dark" opens dark. Anything else resolves to light. */
export function resolveRetailTheme(stored: string | null | undefined): ThemeMode {
  return stored === "dark" ? "dark" : "light";
}

/** Current theme as the attribute sees it ("dark" when unset). */
export function currentTheme(): ThemeMode {
  if (typeof document === "undefined") return "dark";
  return document.documentElement.dataset.theme === "light"
    ? "light"
    : "dark";
}

/** Apply a mode to <html> without saving it. */
export function applyTheme(mode: ThemeMode): void {
  if (typeof document === "undefined") return;
  if (mode === "light") {
    document.documentElement.dataset.theme = "light";
  } else {
    delete document.documentElement.dataset.theme;
  }
}

/** Flip the theme (both shells' sun/moon buttons call this).
 *  With a storageKey (retail per-user), the choice is saved under
 *  that key and mirrored as the device's last retail choice;
 *  without one it keeps the original per-browser behaviour. */
export function toggleTheme(storageKey?: string): ThemeMode {
  const next: ThemeMode = currentTheme() === "light" ? "dark" : "light";
  applyTheme(next);
  try {
    window.localStorage.setItem(storageKey ?? THEME_STORAGE_KEY, next);
    if (storageKey) {
      window.localStorage.setItem(RETAIL_THEME_LAST_KEY, next);
    }
  } catch {
    /* private mode etc. — the attribute still applies for this page */
  }
  return next;
}
