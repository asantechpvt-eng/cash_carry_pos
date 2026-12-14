// Avatar per-user preferences (Phase 1; style added Phase 2B;
// announcement language added with the guide-only conversion,
// 19 Oct 2026) — voice on/off, announcement language, figure size,
// hidden and the 2D/3D style, kept in localStorage under one key
// per user (`asantech:avatar:<userId>`), the same per-user
// discipline as the role guides (`asantech:role-guide:<userId>:
// <role>`): one staffer's choice never hides the avatar from the
// next person on the same till. The parse half is pure (and
// unit-tested); the IO half is window-guarded and never throws — a
// corrupt or unavailable store degrades to the defaults.
//
// VOICE DEFAULT — owner order, 14 Dec 2026: voice announcements
// are OFF (mute) by default ("iski voice bydefault mute rkho").
// This supersedes the 19 Oct 2026 default-ON rule. The default
// fills gaps only: a stored explicit choice (voice:true switched
// on by the user, or voice:false) is always respected.

import {
  DEFAULT_ANNOUNCEMENT_LANG,
  type AnnouncementLang,
} from "./voice-announcements.ts";

export type { AnnouncementLang };

export type AvatarSize = "normal" | "small";

/** Chat-face style (Phase 2B): "2d" is the Phase-1 SVG Asan;
 *  "3d" loads the Three.js Asan inside the chat panel / assistant
 *  page only — the corner companion itself always stays 2D so the
 *  till never pays the 3D weight. Default "2d". */
export type AvatarStyle = "2d" | "3d";

export interface AvatarPrefs {
  /** Speak alerts + chat replies aloud (Piper-first, browser
   *  fallback). Default OFF/mute (owner order, 14 Dec 2026). */
  voice: boolean;
  /** Language of the SPOKEN ANNOUNCEMENTS only — "en" or "ur".
   *  Set from Asan's settings (Account → AI Avatar card, or the
   *  corner menu). Chat answers mirror the asker's language
   *  independently of this. Default "en". */
  announceLang: AnnouncementLang;
  size: AvatarSize;
  /** Avatar hidden; a small "🤖 Asan" pill remains to bring it back. */
  hidden: boolean;
  /** 2D or 3D face in the chat panel / assistant page. Default "2d". */
  style: AvatarStyle;
}

export function defaultAvatarPrefs(): AvatarPrefs {
  return {
    voice: false,
    announceLang: DEFAULT_ANNOUNCEMENT_LANG,
    size: "normal",
    hidden: false,
    style: "2d",
  };
}

export function avatarPrefsKey(userId: string): string {
  return `asantech:avatar:${userId}`;
}

/** Window event fired (same-tab) whenever any surface writes the
 *  prefs — the /account card and the corner menu both write, the
 *  mounted companion listens, so a change applies without a reload.
 *  (The cross-tab `storage` event covers other tabs.) */
export const AVATAR_PREFS_EVENT = "asantech:avatar-prefs";

/** Lenient parse of the stored JSON: anything malformed degrades to
 *  defaults field by field rather than breaking the corner. */
export function parseAvatarPrefs(raw: string | null): AvatarPrefs {
  const out = defaultAvatarPrefs();
  if (!raw) return out;
  try {
    const v = JSON.parse(raw) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return out;
    const o = v as Record<string, unknown>;
    if (typeof o.voice === "boolean") out.voice = o.voice;
    // English only (owner Dec 14, 2026): announcement language is
    // always English, even if an older device saved Urdu.
    out.announceLang = "en";
    if (o.size === "normal" || o.size === "small") out.size = o.size;
    if (typeof o.hidden === "boolean") out.hidden = o.hidden;
    if (o.style === "2d" || o.style === "3d") out.style = o.style;
    return out;
  } catch {
    return out;
  }
}

export function loadAvatarPrefs(userId: string): AvatarPrefs {
  try {
    return parseAvatarPrefs(
      window.localStorage.getItem(avatarPrefsKey(userId)),
    );
  } catch {
    return defaultAvatarPrefs();
  }
}

export function saveAvatarPrefs(userId: string, prefs: AvatarPrefs): void {
  try {
    window.localStorage.setItem(
      avatarPrefsKey(userId),
      JSON.stringify(prefs),
    );
  } catch {
    /* storage unavailable — the choice holds for this mount only */
  }
  try {
    window.dispatchEvent(new CustomEvent(AVATAR_PREFS_EVENT));
  } catch {
    /* non-browser context — nothing to notify */
  }
}
