// Sidebar nav scroll restore (owner order 8 Dec 2026, live repro:
// Movement History se back karke Stock khola to sidebar top par
// chala gaya tha, Stock tab dobara scroll karke dhoondna para).
//
// Why the position is lost: on retail-family pages other than the
// Dashboard the sidebar hides on entry, so the <aside>/<nav>
// unmounts; when it mounts again its scrollTop is 0. The fix saves
// the nav's scrollTop (session-scoped — a fresh tab starts at the
// top) and restores it whenever the nav (re)mounts or its content
// settles, then makes sure the active item is visible.
//
// Storage is best-effort only: every read/write is guarded, so a
// missing or blocked sessionStorage can never break navigation.
// A saved position always wins over scrolling the active item into
// view — on the Dashboard the active item sits at the top, so
// into-view would drag the nav back up and defeat the restore
// (staging drive Dec 8 ~14:42: restored 300, ended at 85).
export const SIDEBAR_NAV_SCROLL_KEY = "asantech.sidebar.navscroll.v1";

/** Saved sidebar nav scrollTop, or 0 when nothing was saved. */
export function readSidebarNavScroll(): number {
  try {
    if (typeof window === "undefined") return 0;
    const raw = window.sessionStorage.getItem(SIDEBAR_NAV_SCROLL_KEY);
    if (raw === null) return 0;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}

/** Persist the sidebar nav scrollTop (0 clears it). Never throws. */
export function writeSidebarNavScroll(value: number): void {
  try {
    if (typeof window === "undefined") return;
    if (!Number.isFinite(value) || value <= 0) {
      window.sessionStorage.removeItem(SIDEBAR_NAV_SCROLL_KEY);
      return;
    }
    window.sessionStorage.setItem(
      SIDEBAR_NAV_SCROLL_KEY,
      String(Math.floor(value)),
    );
  } catch {
    // Storage unavailable — scroll restore is best-effort only.
  }
}

export type RectLike = { top: number; bottom: number };

/** Is `el` fully inside its scroll container's visible area? */
export function isElementVisibleInScrollParent(
  el: RectLike,
  parent: RectLike,
): boolean {
  return el.top >= parent.top && el.bottom <= parent.bottom;
}

/** Clamp a saved scrollTop to what the container can actually show. */
export function clampSidebarNavScroll(
  saved: number,
  scrollHeight: number,
  clientHeight: number,
): number {
  if (!Number.isFinite(saved) || saved <= 0) return 0;
  return Math.min(Math.floor(saved), Math.max(0, scrollHeight - clientHeight));
}

// ------------------------------------------------------------------
// Back-return place (owner order 8 Dec 2026 ~19:52, Prices
// screenshot): "back krny sy usi tab m active rahu ... dashboard
// arrow pr click kru to dashboard k start m pohnch jta hu phr
// scroll krna prta h". Restoring only the saved sidebar scrollTop
// is not enough: when the tab was opened via Find, a dashboard
// card or a direct link, there is no saved position (or Find
// filtering clamped it away), so back landed on the Dashboard
// with the sidebar at the top and the tab he came from far below
// the fold. So the back pill now records WHERE he is coming from;
// on landing, AppShell makes that tab's sidebar item visible
// (and highlighted) and restores the landing page's own content
// scroll. Session-scoped, best-effort, never throws.
// ------------------------------------------------------------------

export const BACK_RETURN_KEY = "asantech.backreturn.v1";
export const PAGE_SCROLL_KEY_PREFIX = "asantech.pagescroll.v1:";

export type BackReturn = { from: string; to: string; at: number };

/** Record a back-pill click: leaving `from`, landing on `to`. */
export function rememberBackReturn(from: string, to: string): void {
  try {
    if (typeof window === "undefined" || !from || !to || from === to) return;
    const value: BackReturn = { from, to, at: Date.now() };
    window.sessionStorage.setItem(BACK_RETURN_KEY, JSON.stringify(value));
  } catch {
    // Storage unavailable — back still navigates, just unrestored.
  }
}

/** The recorded back-return, or null when absent/stale/junk. */
export function readBackReturn(maxAgeMs = 30_000): BackReturn | null {
  try {
    if (typeof window === "undefined") return null;
    const raw = window.sessionStorage.getItem(BACK_RETURN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<BackReturn>;
    if (
      typeof parsed.from !== "string" ||
      typeof parsed.to !== "string" ||
      typeof parsed.at !== "number" ||
      !parsed.from ||
      !parsed.to ||
      Date.now() - parsed.at > maxAgeMs
    ) {
      return null;
    }
    return { from: parsed.from, to: parsed.to, at: parsed.at };
  } catch {
    return null;
  }
}

export function clearBackReturn(): void {
  try {
    if (typeof window === "undefined") return;
    window.sessionStorage.removeItem(BACK_RETURN_KEY);
  } catch {
    // best-effort only
  }
}

/**
 * Which sidebar item represents `pathname`? Exact href wins;
 * otherwise the longest href that is a path prefix
 * (/retail/stock/movement -> /retail/stock). "/" only matches
 * itself. Null when no sidebar item owns the page.
 */
export function matchNavHref(
  pathname: string,
  hrefs: readonly string[],
): string | null {
  if (!pathname) return null;
  let best: string | null = null;
  for (const href of hrefs) {
    if (!href) continue;
    if (href === pathname) return href;
    if (
      href !== "/" &&
      pathname.startsWith(`${href}/`) &&
      (best === null || href.length > best.length)
    ) {
      best = href;
    }
  }
  return best;
}

/** Save a page's window scrollY (0 clears it). Never throws. */
export function writePageScroll(pathname: string, value: number): void {
  try {
    if (typeof window === "undefined" || !pathname) return;
    const key = `${PAGE_SCROLL_KEY_PREFIX}${pathname}`;
    if (!Number.isFinite(value) || value <= 0) {
      window.sessionStorage.removeItem(key);
      return;
    }
    window.sessionStorage.setItem(key, String(Math.floor(value)));
  } catch {
    // best-effort only
  }
}

/** Saved window scrollY for a page, or 0. Never throws. */
export function readPageScroll(pathname: string): number {
  try {
    if (typeof window === "undefined" || !pathname) return 0;
    const raw = window.sessionStorage.getItem(
      `${PAGE_SCROLL_KEY_PREFIX}${pathname}`,
    );
    if (raw === null) return 0;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}
