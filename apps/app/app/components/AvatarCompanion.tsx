"use client";

// AvatarCompanion — "Asan", the AI Avatar (Phase 1, Oct 2026): the
// FACE of the existing AI stack, not a new brain. It renders inside
// AgentWidget (which owns the brief fetch, the Smart Alerts poll and
// the chat panel), and it reacts to signals that already exist:
//
//   - Speech bubbles ride the bell's OWN arrival diff —
//     subscribeFreshNotifications in alerts.tsx, emitted by
//     NotificationCenter for exactly the rows it toasts. There is no
//     second poller and no second alert pipeline here.
//   - The Home greeting reuses the widget's /api/ai/alerts poll: the
//     top Smart Alert's title, read aloud once per session.
//   - Clicking the character opens the SAME AgentChat panel as the
//     old bubble did — since the guide-only conversion (19 Oct
//     2026) that panel guides and answers; it changes nothing.
//
// The character is one inline SVG (no assets, no libraries) with CSS
// transform/opacity loops (globals.css .avatar-*): a gentle bob, a
// blink, and a talking mouth while a bubble is up. Voice
// announcements are OFF/mute by default (owner order, 14 Dec 2026) and
// speak via lib/tts (Piper first, browser fallback) when the voice
// pref is on AND the global notification mute is off; the spoken
// text is the bilingual announcement template for the event
// (lib/voice-announcements.ts), in the device's chosen
// announcement language (English or Urdu). Per-user prefs (voice /
// announcement language / size / hidden) live in localStorage
// keyed by user id — see lib/avatar-prefs.ts. Hidden shows the
// small "🤖 Asan" pill instead, and /account carries the same
// switches.

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  OPEN_BELL_EVENT,
  subscribeFreshNotifications,
  useSoundState,
  type FreshNotification,
} from "./alerts";
import {
  AVATAR_NAME,
  avatarLineForNotification,
  avatarMoodForKind,
  avatarSpeaksForKind,
  type AvatarMood,
} from "@/lib/avatar-lines";
import {
  announcementForNotification,
  announcementSpeaksForKind,
  retailDayCloseAnnouncement,
  retailSaleAnnouncement,
  RETAIL_DAY_CLOSE_COMPLETED_EVENT,
  RETAIL_SALE_COMPLETED_EVENT,
  spokenGreeting,
  testVoiceLine,
  type RetailSaleCompletedDetail,
} from "@/lib/voice-announcements";
import { speakText, stopSpeaking } from "@/lib/tts";
import {
  AVATAR_PREFS_EVENT,
  defaultAvatarPrefs,
  loadAvatarPrefs,
  saveAvatarPrefs,
  type AvatarPrefs,
} from "@/lib/avatar-prefs";

/* --------------------------- the figure ---------------------------- */

/** Asan — a friendly restaurant assistant in the AsanTech green
 *  uniform. Pure SVG; the mood swaps brows/mouth, `talking` animates
 *  the mouth while a bubble is up, and the blink loop runs on the
 *  eyes group (CSS, transform-box: fill-box). */
export function AvatarFigure({
  mood,
  talking = false,
  animate = true,
  className = "",
}: {
  mood: AvatarMood;
  talking?: boolean;
  animate?: boolean;
  className?: string;
}) {
  const alert = mood === "alert";
  const happy = mood === "happy";
  return (
    <svg
      viewBox="0 0 120 128"
      className={`${animate ? "avatar-bob" : ""} ${className}`}
      role="img"
      aria-label={AVATAR_NAME}
    >
      <defs>
        <linearGradient id="asan-uniform" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#34d399" />
          <stop offset="100%" stopColor="#059669" />
        </linearGradient>
      </defs>
      {/* ground shadow */}
      <ellipse cx="60" cy="122" rx="30" ry="4" fill="#000" opacity="0.18" />
      {/* uniform / torso */}
      <path
        d="M28 128 C28 102 40 88 60 88 C80 88 92 102 92 128 Z"
        fill="url(#asan-uniform)"
      />
      {/* shirt collar */}
      <path d="M47 89 L60 105 L73 89 L66 85 L60 95 L54 85 Z" fill="#f8fafc" />
      {/* buttons + ID badge */}
      <circle cx="60" cy="112" r="1.8" fill="#ecfdf5" opacity="0.7" />
      <circle cx="60" cy="120" r="1.8" fill="#ecfdf5" opacity="0.7" />
      <rect x="76" y="103" width="12" height="8" rx="2" fill="#fbbf24" />
      {/* neck + ears */}
      <rect x="52" y="72" width="16" height="17" rx="6" fill="#e0a173" />
      <circle cx="29" cy="56" r="6" fill="#f2c094" />
      <circle cx="91" cy="56" r="6" fill="#f2c094" />
      {/* face */}
      <ellipse cx="60" cy="54" rx="31" ry="30" fill="#f2c094" />
      {/* hair */}
      <path
        d="M29 52 C27 30 42 19 60 19 C78 19 93 30 91 52 C86 39 78 33 60 33 C42 33 34 39 29 52 Z"
        fill="#2f2a26"
      />
      {/* brows */}
      {alert ? (
        <g stroke="#4a3421" strokeWidth="2.6" strokeLinecap="round">
          <path d="M40 43 L56 48" />
          <path d="M80 43 L64 48" />
        </g>
      ) : (
        <g
          stroke="#4a3421"
          strokeWidth="2.6"
          strokeLinecap="round"
          fill="none"
        >
          <path d="M40 47 Q48 44 56 47" />
          <path d="M64 47 Q72 44 80 47" />
        </g>
      )}
      {/* eyes (blink loop) */}
      <g className={animate ? "avatar-eyes" : ""}>
        <ellipse cx="48" cy="56" rx="3.4" ry={alert ? 5.2 : 4.4} fill="#26221f" />
        <ellipse cx="72" cy="56" rx="3.4" ry={alert ? 5.2 : 4.4} fill="#26221f" />
        <circle cx="49.2" cy="54.4" r="1.1" fill="#fff" opacity="0.85" />
        <circle cx="73.2" cy="54.4" r="1.1" fill="#fff" opacity="0.85" />
      </g>
      {/* nose + cheeks */}
      <path
        d="M60 58 Q63 64 60 66"
        stroke="#d99e63"
        strokeWidth="2"
        fill="none"
        strokeLinecap="round"
      />
      <ellipse cx="40" cy="66" rx="5" ry="3" fill="#f59e0b" opacity={happy ? 0.28 : 0.15} />
      <ellipse cx="80" cy="66" rx="5" ry="3" fill="#f59e0b" opacity={happy ? 0.28 : 0.15} />
      {/* mouth — talking wins, then mood */}
      {talking ? (
        <g className={animate ? "avatar-mouth-talk" : ""}>
          <ellipse cx="60" cy="72" rx="5.5" ry="6" fill="#6b4423" />
        </g>
      ) : alert ? (
        <ellipse cx="60" cy="73" rx="4" ry="5" fill="#6b4423" />
      ) : happy ? (
        <path d="M48 67 Q60 83 72 67 Q60 73 48 67 Z" fill="#6b4423" />
      ) : (
        <path
          d="M50 70 Q60 77 70 70"
          stroke="#8a5a2b"
          strokeWidth="2.6"
          fill="none"
          strokeLinecap="round"
        />
      )}
    </svg>
  );
}

/* --------------------------- the companion -------------------------- */

interface Bubble {
  id: number;
  text: string;
  mood: AvatarMood;
  href: string | null;
  isGreeting: boolean;
}

const BUBBLE_TTL_MS = 6_000;

export default function AvatarCompanion({
  showDot,
  greeting,
  chatOpen,
  onPress,
  liftPhoneBars = false,
  liftPhoneHigh = false,
  dropTillDesktop = false,
}: {
  /** Amber alert dot (Smart Alerts active + not yet seen). */
  showDot: boolean;
  /** Home greeting line (widget computes it on "/" only), or null. */
  greeting: string | null;
  chatOpen: boolean;
  /** Avatar tap — the widget toggles the AgentChat panel. */
  onPress: () => void;
  /** Responsive audit D4: on /till and /rider the widget asks for
   *  a phone-width lift (max-sm) so the companion clears the
   *  till's floating bill bar and the rider's Delivered button.
   *  Desktop placement is untouched. */
  liftPhoneBars?: boolean;
  /** Rider only: the higher 8rem lift (the Delivered button is
   *  in-flow; at the page's lowest scroll its top edge rests
   *  ~115px above the viewport bottom on a full board). */
  liftPhoneHigh?: boolean;
  /** Dock the launcher bottom-LEFT (bottom edge at the viewport
   *  edge, left-4) so it overlaps item cards only and never the
   *  right order panel's controls — the panel window no longer
   *  needs shrinking to clear it. Re-audit v2 Pass 1 extended the
   *  Oct 2026 till-only dock to every page: the bottom-right
   *  launcher covered primary content on /waiter, /kds and /till
   *  at phone widths. Phone rule (Pass 1 residual): below sm the
   *  fixed cluster is not rendered at all (max-sm:hidden on the
   *  root below — the component stays mounted so voice
   *  announcements still speak). Moving the dock left only moved
   *  the overlap: at top/mid scroll it still clipped left-edge
   *  text on /waiter, /kds and owner-home, and the shell's bottom
   *  clearance only clears max scroll. On phones Asan is opened
   *  from the in-flow button in AppShell's sticky header, which
   *  can never cover page content. */
  dropTillDesktop?: boolean;
}) {
  const router = useRouter();
  const sound = useSoundState();
  const [userId, setUserId] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<AvatarPrefs>(defaultAvatarPrefs);
  const [bubble, setBubble] = useState<Bubble | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const bubbleSeq = useRef(0);
  const bubbleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const mutedRef = useRef(sound.muted);
  mutedRef.current = sound.muted;
  const greetedForRef = useRef<string | null>(null);
  // A pref changed before /api/me resolved (userId still null) cannot
  // be written yet — remember it is dirty so the first prefs sync
  // flushes it under the resolved id instead of loading stale stored
  // prefs over the user's just-made choice (persistence race, found
  // by the staging battery: hide within ~1s of page load was lost).
  const prefsDirtyRef = useRef(false);
  const prefsSyncedRef = useRef(false);

  // Who is signed in — prefs are per user (role-guide discipline).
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

  // Load + track this user's prefs (the /account card and this menu
  // both write; storage covers other tabs, the custom event this one).
  useEffect(() => {
    if (!userId) return;
    const sync = () => {
      if (!prefsSyncedRef.current) {
        prefsSyncedRef.current = true;
        if (prefsDirtyRef.current) {
          // First sync for this user: persist the choice made before
          // the id was known, do not load over it.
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

  const showBubble = (b: Omit<Bubble, "id">) => {
    const id = ++bubbleSeq.current;
    setBubble({ ...b, id });
    if (bubbleTimer.current) clearTimeout(bubbleTimer.current);
    bubbleTimer.current = setTimeout(() => {
      setBubble((cur) => (cur && cur.id === id ? null : cur));
    }, BUBBLE_TTL_MS);
  };

  // Speech bubbles + SPOKEN ANNOUNCEMENTS for fresh notification
  // rows — the bell's own diff (alerts.tsx fan-out), never a second
  // poller. Latest arrival wins, exactly one bubble at a time. The
  // announcement speaks immediately from the bilingual template
  // (lib/voice-announcements.ts) in this device's announcement
  // language, with the event's real figures — fire-and-forget: a
  // TTS failure can never touch the bell/toast flow that produced
  // the row. Kinds the avatar does not bubble for (not yet in its
  // display set) still get their announcement when they are
  // speakable.
  useEffect(() => {
    const off = subscribeFreshNotifications((n: FreshNotification) => {
      const p = prefsRef.current;
      if (p.voice && !mutedRef.current && announcementSpeaksForKind(n.kind)) {
        const line = announcementForNotification(n, p.announceLang);
        if (line) speakText(line, { lang: p.announceLang });
      }
      if (p.hidden) return;
      if (!avatarSpeaksForKind(n.kind)) return;
      showBubble({
        text: avatarLineForNotification(n.kind, n.title),
        mood: avatarMoodForKind(n.kind),
        href: n.href,
        isGreeting: false,
      });
    });
    return off;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Retail spoken announcements (Dec 8, 2026 — Asan for Cash &
  // Carry). The counter fires RETAIL_SALE_COMPLETED_EVENT with the
  // bill's real figures right after a sale completes, and Shift Close
  // fires RETAIL_DAY_CLOSE_COMPLETED_EVENT — NO notification row
  // (a row per bill would spam the bell). Same voice pref + mute
  // gate as the notification announcements above, same
  // announcement language. A TTS failure can never touch the sale
  // or day-close flow that fired the event.
  useEffect(() => {
    const onSale = (e: Event) => {
      const p = prefsRef.current;
      if (!p.voice || mutedRef.current) return;
      const d = (e as CustomEvent<RetailSaleCompletedDetail>).detail;
      if (!d) return;
      speakText(retailSaleAnnouncement(d, p.announceLang), {
        lang: p.announceLang,
      });
    };
    const onDayClose = () => {
      const p = prefsRef.current;
      if (!p.voice || mutedRef.current) return;
      speakText(retailDayCloseAnnouncement(p.announceLang), {
        lang: p.announceLang,
      });
    };
    window.addEventListener(RETAIL_SALE_COMPLETED_EVENT, onSale);
    window.addEventListener(RETAIL_DAY_CLOSE_COMPLETED_EVENT, onDayClose);
    return () => {
      window.removeEventListener(RETAIL_SALE_COMPLETED_EVENT, onSale);
      window.removeEventListener(RETAIL_DAY_CLOSE_COMPLETED_EVENT, onDayClose);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Home greeting — once per browser session per user, only when the
  // widget hands us a line (Home + Smart Alerts present).
  useEffect(() => {
    if (!greeting || !userId) return;
    if (greetedForRef.current === userId) return;
    greetedForRef.current = userId;
    let greeted = false;
    try {
      greeted =
        window.sessionStorage.getItem(
          `asantech:avatar-greeted:${userId}`,
        ) === "1";
      window.sessionStorage.setItem(
        `asantech:avatar-greeted:${userId}`,
        "1",
      );
    } catch {
      greeted = false;
    }
    if (greeted) return;
    if (prefsRef.current.hidden) return;
    showBubble({
      text: greeting,
      mood: "happy",
      href: null,
      isGreeting: true,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [greeting, userId]);

  // The greeting is spoken too (alert announcements speak from the
  // fan-out callback above, not from bubble state). Language and
  // on/off follow the same prefs as the announcements.
  useEffect(() => {
    if (!bubble || !bubble.isGreeting) return;
    if (!prefs.voice || sound.muted) return;
    speakText(spokenGreeting(prefs.announceLang), {
      lang: prefs.announceLang,
    });
  }, [bubble, prefs.voice, prefs.announceLang, sound.muted]);

  // Muting mid-sentence silences Asan at once.
  useEffect(() => {
    if (sound.muted) stopSpeaking();
  }, [sound.muted]);

  // Menu: close on outside click / Escape (the bell's pattern).
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current?.contains(e.target as Node)) return;
      setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  useEffect(
    () => () => {
      if (bubbleTimer.current) clearTimeout(bubbleTimer.current);
    },
    [],
  );

  const updatePrefs = (next: AvatarPrefs) => {
    prefsDirtyRef.current = true;
    setPrefs(next);
    if (userId) saveAvatarPrefs(userId, next);
  };

  const onBubbleClick = () => {
    const b = bubble;
    stopSpeaking();
    setBubble(null);
    if (bubbleTimer.current) clearTimeout(bubbleTimer.current);
    if (!b) return;
    if (b.href) {
      router.push(b.href);
    } else if (b.isGreeting) {
      onPress();
    } else {
      window.dispatchEvent(new CustomEvent(OPEN_BELL_EVENT));
    }
  };

  // Phone lift (audit D4): bottom-4 → 4.75rem below the sm
  // breakpoint on the screens the widget flagged — enough to clear
  // the till bill bar (bottom-3 + 52px ≈ 64px) with a gap. On the
  // rider screen the lift is 8rem: the in-flow Delivered button's
  // lowest resting position reaches ~115px up the screen on the
  // real board, so 8rem (128px) leaves it fully clear.
  const liftCls =
    (liftPhoneHigh
      ? " max-sm:bottom-[8rem]"
      : liftPhoneBars
        ? " max-sm:bottom-[4.75rem]"
        : "") +
    (dropTillDesktop ? " bottom-0 left-4 right-auto" : "");

  if (prefs.hidden) {
    return (
      <button
        type="button"
        onClick={() => updatePrefs({ ...prefs, hidden: false })}
        aria-label={`Bring ${AVATAR_NAME} back`}
        className={`fixed bottom-4 right-4 z-30 inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-line bg-panel px-3.5 py-2 text-[13px] font-medium text-muted shadow-lg transition brand-hover-border hover:text-ink max-sm:hidden${liftCls}`}
      >
        🤖 {AVATAR_NAME}
      </button>
    );
  }

  const mini = prefs.size === "small";
  const figureCls = mini
    ? "h-[54px] w-[51px]"
    : "h-[54px] w-[51px] sm:h-[76px] sm:w-[72px]";

  return (
    <div
      ref={rootRef}
      className={`fixed bottom-4 right-4 z-30 flex flex-col items-end gap-2 max-sm:hidden${liftCls}${dropTillDesktop ? " items-start" : ""}`}
    >
      {bubble && !chatOpen && (
        <button
          type="button"
          onClick={onBubbleClick}
          className="avatar-bubble-in w-[min(240px,calc(100vw-6rem))] rounded-2xl rounded-br-md border border-line bg-panel/95 p-3 text-left shadow-2xl backdrop-blur-xl transition brand-hover-border"
        >
          <span className="mb-0.5 block text-[11px] font-bold uppercase tracking-wide text-emerald-300">
            {AVATAR_NAME}
          </span>
          <span className="block text-[13px] leading-snug text-ink">
            {bubble.text}
          </span>
        </button>
      )}

      {menuOpen && (
        <div
          role="menu"
          aria-label={`${AVATAR_NAME} settings`}
          className="avatar-bubble-in w-[230px] rounded-2xl border border-line bg-panel/95 p-1.5 shadow-2xl backdrop-blur-xl"
        >
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={prefs.voice}
            onClick={() =>
              updatePrefs({ ...prefs, voice: !prefs.voice })
            }
            className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-left text-sm text-ink transition hover:bg-raised"
          >
            <span>🔊 Voice announcements</span>
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                prefs.voice
                  ? "bg-emerald-500/15 text-emerald-300"
                  : "bg-raised text-faint"
              }`}
            >
              {prefs.voice ? "ON" : "OFF"}
            </span>
          </button>
          <div className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-sm text-ink">
            <span>🗣 Announcement language</span>
            <span
              role="group"
              aria-label="Announcement language"
              className="flex shrink-0 overflow-hidden rounded-full border border-line"
            >
              {(["en", "ur"] as const).map((l) => (
                <button
                  key={l}
                  type="button"
                  aria-pressed={prefs.announceLang === l}
                  onClick={() => updatePrefs({ ...prefs, announceLang: l })}
                  className={`px-2.5 py-1 text-[11px] font-bold transition ${
                    prefs.announceLang === l
                      ? "bg-emerald-500 text-white"
                      : "bg-raised text-faint hover:text-ink"
                  }`}
                >
                  {l === "en" ? "EN" : "اردو"}
                </button>
              ))}
            </span>
          </div>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              if (sound.muted) return;
              speakText(testVoiceLine(prefs.announceLang), {
                lang: prefs.announceLang,
              });
            }}
            className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-left text-sm text-ink transition hover:bg-raised"
          >
            <span>▶ Test voice</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() =>
              updatePrefs({
                ...prefs,
                size: mini ? "normal" : "small",
              })
            }
            className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-left text-sm text-ink transition hover:bg-raised"
          >
            <span>📐 Size</span>
            <span className="rounded-full bg-raised px-2 py-0.5 text-[11px] font-bold text-faint">
              {mini ? "Small" : "Normal"}
            </span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenuOpen(false);
              stopSpeaking();
              setBubble(null);
              updatePrefs({ ...prefs, hidden: true });
            }}
            className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-left text-sm text-ink transition hover:bg-raised"
          >
            <span>🙈 Hide avatar</span>
          </button>
          <p className="px-3 pb-1.5 pt-1 text-[11px] leading-snug text-faint">
            After hiding, bring Asan back from the 🤖 pill below — the
            same settings are on the Account page.
          </p>
        </div>
      )}

      <div className="flex flex-col items-center gap-1">
        <button
          type="button"
          aria-label={`${AVATAR_NAME} — open the AI Assistant`}
          onClick={() => {
            setMenuOpen(false);
            onPress();
          }}
          className="relative flex items-end justify-center rounded-[1.6rem] border border-line bg-panel/90 px-1 pt-1 shadow-2xl backdrop-blur transition brand-hover-border"
        >
          <AvatarFigure
            mood={bubble?.mood ?? "idle"}
            talking={!!bubble && !chatOpen}
            className={figureCls}
          />
          {showDot && (
            <span className="absolute -right-1 -top-1 flex h-3.5 w-3.5">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-400 opacity-60" />
              <span className="relative inline-flex h-3.5 w-3.5 rounded-full border-2 border-white/80 bg-amber-400" />
            </span>
          )}
        </button>
        <button
          type="button"
          aria-label={`${AVATAR_NAME} settings`}
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((v) => !v)}
          className="inline-flex min-h-10 items-center gap-1 rounded-full border border-line bg-panel/90 px-2.5 py-1 text-xs font-semibold text-muted shadow-lg backdrop-blur transition brand-hover-border hover:text-ink"
        >
          {AVATAR_NAME} <span aria-hidden="true">⚙</span>
        </button>
      </div>
    </div>
  );
}
