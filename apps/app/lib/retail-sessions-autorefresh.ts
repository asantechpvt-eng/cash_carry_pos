// Sessions page auto-refresh (owner Dec 28, 2026) — ONLY the
// Counter History (Sessions) page refreshes itself; no other
// page does. The pure tick decision lives here so the rule is
// testable: a tick runs only when the owner is simply LOOKING
// at the page —
//
//   - the tab must be visible (a hidden tab saves its refresh
//     for when it is seen again),
//   - no popup may be open on the page (a refresh mid-popup
//     could move the figures under the owner's eyes),
//   - the owner must not be typing in a field (focus and the
//     half-typed value are never disturbed).
//
// A skipped tick loses nothing: the next tick lands the data.
// The refresh itself is a silent in-place data swap — no
// spinner, no scroll reset, no screen jump.

export const SESSIONS_AUTO_REFRESH_MS = 20000;

export function shouldAutoRefreshSessions(input: {
  documentHidden: boolean;
  popupOpen: boolean;
  activeElementTag: string | null;
}): boolean {
  if (input.documentHidden) return false;
  if (input.popupOpen) return false;
  const tag = input.activeElementTag;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return false;
  return true;
}
