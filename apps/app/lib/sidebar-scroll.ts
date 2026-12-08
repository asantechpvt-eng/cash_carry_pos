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
