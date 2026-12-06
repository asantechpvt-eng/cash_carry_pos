"use client";

// Consumer hooks for the avatar prefs (Phase 2B; control hook
// added with the guide-only conversion, 19 Oct 2026).
// useAvatarPrefs is READ-ONLY — surfaces that only display
// (AgentWidget, /assistant chrome). useAvatarPrefsControl adds
// writing for the chat panel's own voice bar (voice on/off,
// announcement language, Test voice): the panel is one of Asan's
// settings homes, next to the corner menu and the /account card.
// Both resolve /api/me once, load the stored prefs, and re-read on
// the shared prefs event (same tab) and `storage` (other tabs), so
// flipping a switch anywhere applies everywhere without a reload.
// The control hook carries the same flush-on-first-sync guard as
// the corner menu: a change made before /api/me resolves is
// persisted under the resolved id, never loaded over.

import { useEffect, useRef, useState } from "react";
import {
  AVATAR_PREFS_EVENT,
  defaultAvatarPrefs,
  loadAvatarPrefs,
  saveAvatarPrefs,
  type AvatarPrefs,
} from "./avatar-prefs";

export function useAvatarPrefs(): AvatarPrefs {
  const [userId, setUserId] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<AvatarPrefs>(defaultAvatarPrefs);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled) return;
        const id = typeof d?.user?.id === "string" ? d.user.id : null;
        if (id) setUserId(id);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!userId) return;
    const sync = () => setPrefs(loadAvatarPrefs(userId));
    sync();
    window.addEventListener(AVATAR_PREFS_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(AVATAR_PREFS_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, [userId]);

  return prefs;
}

/** Read + write prefs for the chat panel's voice bar. */
export function useAvatarPrefsControl(): {
  prefs: AvatarPrefs;
  update: (next: AvatarPrefs) => void;
} {
  const [userId, setUserId] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<AvatarPrefs>(defaultAvatarPrefs);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const prefsDirtyRef = useRef(false);
  const prefsSyncedRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled) return;
        const id = typeof d?.user?.id === "string" ? d.user.id : null;
        if (id) setUserId(id);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!userId) return;
    const sync = () => {
      if (!prefsSyncedRef.current) {
        prefsSyncedRef.current = true;
        if (prefsDirtyRef.current) {
          prefsDirtyRef.current = false;
          saveAvatarPrefs(userId, prefsRef.current);
          return;
        }
      }
      setPrefs(loadAvatarPrefs(userId));
    };
    sync();
    window.addEventListener(AVATAR_PREFS_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(AVATAR_PREFS_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, [userId]);

  const update = (next: AvatarPrefs) => {
    prefsDirtyRef.current = true;
    setPrefs(next);
    if (userId) saveAvatarPrefs(userId, next);
  };

  return { prefs, update };
}
