// Header Sync dot state (owner Dec 24, 2026): the dot beside
// the header Sync button is green ONLY when the other side is
// actually connected, and red otherwise — the old gold dot on
// "registered once" was a fake signal. Both header surfaces
// (offline desktop via the shell bridge, live web via the sync
// settings API) now report a real `connected` flag computed
// from an actual contact (authenticated device probe / device
// last-seen stamp). Older builds that predate the flag fall
// back to `configured` so the dot still renders; the fallback
// disappears as those builds update.
export function syncDotConnected(
  info:
    | { connected?: boolean | null; configured?: boolean | null }
    | null
    | undefined,
): boolean {
  if (!info) return false;
  if (typeof info.connected === "boolean") return info.connected;
  return info.configured === true;
}
