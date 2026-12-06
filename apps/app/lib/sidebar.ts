// Sidebar collapse (owner request, 12 Oct 2026) — ONE preference
// shared by the tenant AppShell and the platform AdminShell, so the
// product feels like one console: collapse the 248px sidebar to a
// 68px icon rail to give the working area (above all the till) more
// room. Default EXPANDED; the choice persists per browser in
// localStorage.
//
// No-flash design: the root layout inlines SIDEBAR_INIT_SCRIPT as
// the first thing in <body>, so `document.documentElement` carries
// data-sidebar="collapsed" BEFORE first paint. All geometry (rail
// width, main-column offset, label visibility) is driven by CSS
// keyed off that attribute (see globals.css), so React never has to
// re-render to apply the state — navigation, reload and shell
// switches all keep it, and there is nothing to hydrate-mismatch.

export const SIDEBAR_STORAGE_KEY = "asantech.sidebar.collapsed";

export const SIDEBAR_INIT_SCRIPT = `try{if(window.localStorage.getItem("${SIDEBAR_STORAGE_KEY}")==="1"){document.documentElement.dataset.sidebar="collapsed";}}catch(e){}`;

/** Flip the sidebar state (desktop rail only; mobile chrome is
 *  untouched). Called from the toggle button in either shell. */
export function toggleSidebar(): void {
  const collapsed =
    document.documentElement.dataset.sidebar !== "collapsed";
  if (collapsed) {
    document.documentElement.dataset.sidebar = "collapsed";
  } else {
    delete document.documentElement.dataset.sidebar;
  }
  try {
    window.localStorage.setItem(SIDEBAR_STORAGE_KEY, collapsed ? "1" : "0");
  } catch {
    /* private mode etc. — the attribute still applies for this page */
  }
}
