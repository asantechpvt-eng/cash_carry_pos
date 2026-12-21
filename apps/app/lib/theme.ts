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

export const THEME_STORAGE_KEY = "asantech-theme";

/** Last retail light/dark choice on this device (login screen). */
export const RETAIL_THEME_LAST_KEY = "asantech-theme-retail:last";

export type ThemeMode = "dark" | "light";

export const THEME_INIT_SCRIPT = `try{if(window.localStorage.getItem("${THEME_STORAGE_KEY}")==="light"){document.documentElement.dataset.theme="light";}}catch(e){}`;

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
