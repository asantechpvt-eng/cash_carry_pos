"use client";

// Unsaved-work probe for the header Logout button (owner order,
// Dec 6 2026: "logout ka button b lgao").
//
// Logout is a hard navigation to /login, so a screen holding work
// that lives only in memory (the retail counter's in-progress bill)
// would lose it silently. A screen registers a probe with
// useUnsavedWorkProbe(() => lines.length > 0); the shell's logout
// handler asks hasUnsavedWork() first and only then shows the
// platform's usual window.confirm. No probe registered (every other
// screen) → logout stays one click, exactly like any other
// navigation today. Held bills, outboxes and PIN verifiers are
// never probed and never touched — they survive logout by design
// (lib/local-session.ts).

import { useEffect, useRef } from "react";

export type UnsavedWorkProbe = () => boolean;

let probe: UnsavedWorkProbe | null = null;

/** Register (or clear, with null) the current screen's probe. */
export function registerUnsavedWorkProbe(p: UnsavedWorkProbe | null): void {
  probe = p;
}

/** True when the current screen reports in-memory work a logout
 *  would drop. A throwing probe reads as "no work" — a broken
 *  probe must never trap the user in the app. */
export function hasUnsavedWork(): boolean {
  if (!probe) return false;
  try {
    return probe() === true;
  } catch {
    return false;
  }
}

/** Register this screen's probe for as long as it is mounted; the
 *  probe always runs the latest render's closure (like
 *  useRetailRefresh). */
export function useUnsavedWorkProbe(p: UnsavedWorkProbe): void {
  const ref = useRef(p);
  ref.current = p;
  useEffect(() => {
    registerUnsavedWorkProbe(() => ref.current());
    return () => registerUnsavedWorkProbe(null);
  }, []);
}
