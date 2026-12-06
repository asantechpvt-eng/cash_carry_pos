// Light / dark theme (owner request, 13 Oct 2026: "dark and light
// mode ke sath") — ONE preference per browser, shared by the tenant
// AppShell and the platform AdminShell. DARK IS THE DEFAULT and stays
// pixel-identical to the original design: the light palette exists
// only under html[data-theme="light"] (token overrides in
// globals.css), and the attribute is set only when the stored choice
// is "light".
//
// No-flash design mirrors lib/sidebar.ts: the root layout inlines
// THEME_INIT_SCRIPT as the first thing in <body>, so the attribute is
// on <html> BEFORE first paint. React never re-renders for theme —
// the toggle flips the attribute + localStorage, CSS does the rest.

export const THEME_STORAGE_KEY = "asantech-theme";

export const THEME_INIT_SCRIPT = `try{if(window.localStorage.getItem("${THEME_STORAGE_KEY}")==="light"){document.documentElement.dataset.theme="light";}}catch(e){}`;

/** Current theme as the attribute sees it ("dark" when unset). */
export function currentTheme(): "dark" | "light" {
  if (typeof document === "undefined") return "dark";
  return document.documentElement.dataset.theme === "light"
    ? "light"
    : "dark";
}

/** Flip the theme (both shells' sun/moon buttons call this). */
export function toggleTheme(): void {
  const next = currentTheme() === "light" ? "dark" : "light";
  if (next === "light") {
    document.documentElement.dataset.theme = "light";
  } else {
    delete document.documentElement.dataset.theme;
  }
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, next);
  } catch {
    /* private mode etc. — the attribute still applies for this page */
  }
}
