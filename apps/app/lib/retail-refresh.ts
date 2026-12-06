"use client";

// Soft-refresh bus for the retail header refresh button (owner
// order, Dec 5 2026: "ak refresh ka button b lgao").
//
// The header button (AppShell) dispatches RETAIL_REFRESH_EVENT on
// window. A retail screen that can re-fetch its data in place
// subscribes with useRetailRefresh(load) — the hook marks the
// event handled (preventDefault) and runs the screen's own load,
// so the user keeps their place (scroll, form input, the counter's
// in-progress bill). When NO screen handles the event the header
// falls back to a full page reload, so every screen still ends up
// with fresh data. The counter subscribes with a data-only refetch
// (catalog/settings/holds) that never touches bill state — a
// refresh there can never wipe an in-progress bill.

import { useEffect, useRef } from "react";

export const RETAIL_REFRESH_EVENT = "retail:refresh-data";

/** Ask the current screen to soft-refresh. Returns true when a
 *  screen handled the request (so the caller must not reload). */
export function dispatchRetailRefresh(): boolean {
  const event = new CustomEvent(RETAIL_REFRESH_EVENT, { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

/** Subscribe the current screen to header refresh requests.
 *  `handler` should re-fetch the screen's data in place; it always
 *  runs the latest render's closure (state like the ledger range
 *  or the expense filter stays current). */
export function useRetailRefresh(
  handler: () => void | Promise<void>,
): void {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    const onRefresh = (e: Event) => {
      e.preventDefault();
      void ref.current();
    };
    window.addEventListener(RETAIL_REFRESH_EVENT, onRefresh);
    return () => window.removeEventListener(RETAIL_REFRESH_EVENT, onRefresh);
  }, []);
}
