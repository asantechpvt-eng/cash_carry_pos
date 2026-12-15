"use client";

// Order alerts (design Phase 3, Oct 2026) — "order hotay hi jaha
// jaha alerts ki zrurt hai": one shared toast + sound system for the
// tenant app. Screens raise alerts from the realtime events / data
// diffs they already receive (lib/useRealtime doorbell); this module
// owns the presentation and the sound engine.
//
// Rules the system keeps:
//  - Sounds are WebAudio tones generated in code (no audio files).
//    Browsers only allow audio after a user gesture, so the context
//    unlocks on the first pointer/key press — and RESUMES whenever
//    the tab becomes visible again (a hidden tab's context is
//    suspended by the browser; without the resume an untouched
//    screen went permanently silent — the Oct 2026 report). Repeat
//    rings are collapsed by the anti-spam gate (lib/sound-gate.ts);
//    the bell record is never gated. (The top-bar bell UI
//    itself — badge, history panel, quick mute — lives in
//    components/NotificationCenter.tsx since the notification
//    system (034); this module remains the shared sound + toast
//    engine underneath it.)
//  - A toast never fires for the acting user's own action — callers
//    check the event payload's actorUserId against their own id.
//  - Dedupe by key (45 s) and a capped stack (4) keep a rush hour
//    from turning the corner of the screen into a slot machine.
//  - Every play attempt is logged (window.__asantechAlerts.plays)
//    so the sound path is verifiable, not just audible.

import { useEffect, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { createSoundGate } from "@/lib/sound-gate";


/* ------------------------------ sounds ------------------------------ */

export type AlertSound = "new" | "ready" | "assign" | "blip" | "warn";

const SOUND_KEY = "asantech.alerts.sound";

interface PlayRecord {
  kind: AlertSound;
  at: string;
  result: "played" | "muted" | "locked" | "collapsed";
}

const plays: PlayRecord[] = [];

interface SoundState {
  muted: boolean;
  unlocked: boolean;
}

let soundState: SoundState = {
  muted:
    typeof window !== "undefined" &&
    (() => {
      try {
        return window.localStorage.getItem(SOUND_KEY) === "off";
      } catch {
        return false;
      }
    })(),
  unlocked: false,
};
const soundListeners = new Set<() => void>();
function setSoundState(next: SoundState) {
  soundState = next;
  soundListeners.forEach((l) => l());
}
function subscribeSound(l: () => void) {
  soundListeners.add(l);
  return () => {
    soundListeners.delete(l);
  };
}

let audioCtx: AudioContext | null = null;
function ensureCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!audioCtx) {
    const AC =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AC) return null;
    audioCtx = new AC();
  }
  return audioCtx;
}

/** Try to unlock audio (call from any user gesture — and whenever
 *  the tab becomes visible again: browsers suspend the context
 *  while a tab is hidden or the screen is locked, and a suspended
 *  context that is never resumed is exactly how the alerts went
 *  silent on an untouched kitchen display / owner phone in Oct
 *  2026 while the bell rows kept arriving). The state flag follows
 *  the resume PROMISE, not the synchronous read — resume() settles
 *  a beat after the call, and reading ctx.state immediately used
 *  to leave `unlocked` stuck at false. */
export function unlockAudio(): void {
  const ctx = ensureCtx();
  if (!ctx) return;
  const settle = () => {
    const isUnlocked = ctx.state === "running";
    if (isUnlocked !== soundState.unlocked) {
      setSoundState({ ...soundState, unlocked: isUnlocked });
    }
  };
  if (ctx.state === "suspended") {
    void ctx
      .resume()
      .then(settle)
      .catch(() => {});
  } else {
    settle();
  }
}

function tone(
  ctx: AudioContext,
  freq: number,
  startAt: number,
  dur: number,
  peak = 0.085,
) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.0001, startAt);
  gain.gain.exponentialRampToValueAtTime(peak, startAt + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + dur);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(startAt);
  osc.stop(startAt + dur + 0.05);
}

/* Anti-spam gate (lib/sound-gate.ts): collapses repeat rings of a
 * kind inside 2 s, spaces different kinds 1 s apart, and caps the
 * burst rate — the bell RECORD is never gated, only the ring. */
const soundGate = createSoundGate();

/** Play one of the alert sounds (no-op + logged when muted, gated,
 *  or when the browser has not unlocked audio yet). `force` is for
 *  the explicit Test-sound buttons only: a user pressing Test is
 *  asking to hear the sound right now, so it bypasses the gate and
 *  the mute — the switches stay visible beside the button. */
export function playSound(
  kind: AlertSound,
  opts?: { force?: boolean },
): void {
  const at = new Date().toISOString();
  if (soundState.muted && !opts?.force) {
    plays.push({ kind, at, result: "muted" });
    return;
  }
  if (!opts?.force && !soundGate.shouldPlay(kind, Date.now())) {
    plays.push({ kind, at, result: "collapsed" });
    return;
  }
  const ctx = ensureCtx();
  if (!ctx || ctx.state !== "running") {
    // Suspended (tab was hidden / screen locked / not yet unlocked):
    // kick a resume so the NEXT alert can ring, and log this one as
    // locked — a sound is never faked.
    if (ctx) unlockAudio();
    plays.push({ kind, at, result: "locked" });
    return;
  }
  const t = ctx.currentTime + 0.01;
  if (kind === "new") {
    // Clear two-tone rise — a new order needs the room's attention.
    tone(ctx, 987.77, t, 0.11);
    tone(ctx, 1318.51, t + 0.11, 0.18);
  } else if (kind === "assign") {
    // Two-tone fall — distinct from the new-order rise.
    tone(ctx, 1318.51, t, 0.1);
    tone(ctx, 987.77, t + 0.1, 0.16);
  } else if (kind === "blip") {
    // Soft double blip — informational (rider / reservation / feedback).
    tone(ctx, 880, t, 0.09, 0.06);
    tone(ctx, 1174.66, t + 0.1, 0.12, 0.06);
  } else if (kind === "warn") {
    // Low double tone — a warning must not sound like good news.
    tone(ctx, 233.08, t, 0.16, 0.09);
    tone(ctx, 233.08, t + 0.22, 0.2, 0.09);
  } else {
    // Ready — one soft chime.
    tone(ctx, 1046.5, t, 0.26, 0.07);
  }
  plays.push({ kind, at, result: "played" });
  if (!soundState.unlocked) {
    setSoundState({ ...soundState, unlocked: true });
  }
}

/** Payment-short error sound (owner Dec 15, 2026): cash kam par
 *  popup WITH SOUND — three loud low beeps. Bypasses mute and the
 *  anti-spam gate on purpose (a blocked bill must be heard), and
 *  resumes a suspended context first so the beeps actually play
 *  on the End-key gesture that triggered them. */
export function playPaymentShortSound(): void {
  const ctx = ensureCtx();
  if (!ctx) return;
  const beep = () => {
    const t = ctx.currentTime + 0.01;
    tone(ctx, 233.08, t, 0.16, 0.16);
    tone(ctx, 233.08, t + 0.2, 0.16, 0.16);
    tone(ctx, 185.0, t + 0.4, 0.28, 0.16);
    plays.push({ kind: "warn", at: new Date().toISOString(), result: "played" });
  };
  if (ctx.state === "suspended") {
    void ctx.resume().then(beep).catch(() => {});
  } else {
    beep();
  }
}

/* ------------------------------ toasts ------------------------------ */

export interface Toast {
  id: number;
  icon: string;
  title: string;
  body?: string;
  tone: "amber" | "emerald" | "sky" | "neutral";
  href?: string;
}

export interface NotifyOpts {
  /** Dedupe key — the same key inside 45 s raises nothing twice. */
  key?: string;
  icon: string;
  title: string;
  body?: string;
  tone?: Toast["tone"];
  href?: string;
  sound?: AlertSound | null;
  /** Auto-dismiss delay (default 8 s; notification toasts pass 6 s). */
  ttlMs?: number;
}

let toasts: Toast[] = [];
let toastSeq = 0;
const toastListeners = new Set<() => void>();
const lastFired = new Map<string, number>();
const dismissTimers = new Map<number, ReturnType<typeof setTimeout>>();

function emitToasts(next: Toast[]) {
  toasts = next;
  toastListeners.forEach((l) => l());
}
function subscribeToasts(l: () => void) {
  toastListeners.add(l);
  return () => {
    toastListeners.delete(l);
  };
}

export function dismissToast(id: number) {
  const t = dismissTimers.get(id);
  if (t) clearTimeout(t);
  dismissTimers.delete(id);
  emitToasts(toasts.filter((x) => x.id !== id));
}

/** Raise a toast (+ optional sound). Deduped by key, stack capped. */
export function notify(opts: NotifyOpts): void {
  if (opts.key) {
    const now = Date.now();
    const last = lastFired.get(opts.key);
    if (last && now - last < 45_000) return;
    lastFired.set(opts.key, now);
  }
  if (opts.sound) playSound(opts.sound);
  const id = ++toastSeq;
  const toast: Toast = {
    id,
    icon: opts.icon,
    title: opts.title,
    body: opts.body,
    tone: opts.tone ?? "neutral",
    href: opts.href,
  };
  const next = [...toasts, toast];
  while (next.length > 4) {
    const dropped = next.shift();
    if (dropped) {
      const t = dismissTimers.get(dropped.id);
      if (t) clearTimeout(t);
      dismissTimers.delete(dropped.id);
    }
  }
  emitToasts(next);
  dismissTimers.set(
    id,
    setTimeout(() => dismissToast(id), opts.ttlMs ?? 8_000),
  );
}

/* ----------------- fresh-notification fan-out ---------------------- */

// The bell (NotificationCenter) is the ONE place that diffs
// GET /api/notifications rows against what this client has seen —
// first load is the baseline, only fresh + unread + <90 s rows are
// "arrivals". Other surfaces that react to an arrival (the AI
// avatar's speech bubble) subscribe HERE instead of polling the API
// a second time: the bell emits each arrival exactly once, through
// the same filters it applies to its own toasts.

export interface FreshNotification {
  id: string;
  kind: string;
  title: string;
  body: string;
  href: string | null;
}

const freshListeners = new Set<(n: FreshNotification) => void>();

export function subscribeFreshNotifications(
  cb: (n: FreshNotification) => void,
): () => void {
  freshListeners.add(cb);
  return () => {
    freshListeners.delete(cb);
  };
}

/** Window event other surfaces dispatch to ask the bell to open its
 *  panel (e.g. an avatar bubble click for a row with no href). */
export const OPEN_BELL_EVENT = "asantech:open-bell";

/** Called by NotificationCenter for each row it raises a toast for. */
export function emitFreshNotification(n: FreshNotification): void {
  freshListeners.forEach((cb) => {
    try {
      cb(n);
    } catch {
      /* a listener must never break the bell's own arrival path */
    }
  });
}

/** The explicit Test-sound buttons (/account settings + the bell
 *  panel): unlock on this very gesture, then ring the new-order
 *  chime forced past the gate/mute so the user hears exactly what
 *  an alert sounds like on THIS device. */
export function playTestSound(): void {
  unlockAudio();
  playSound("new", { force: true });
}

/* --------------------- gesture unlock (once) ------------------------ */

let unlockArmed = false;
function armGestureUnlock() {
  if (unlockArmed || typeof window === "undefined") return;
  unlockArmed = true;
  const onGesture = () => unlockAudio();
  window.addEventListener("pointerdown", onGesture, { passive: true });
  window.addEventListener("keydown", onGesture);
  // The Oct 2026 silence: a browser suspends the AudioContext when
  // the tab hides or the device locks; without this, an untouched
  // screen stayed "locked" forever after its first hide. Coming
  // back into view is the moment to resume.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") unlockAudio();
  });
}

/* ------------------------------ UI ---------------------------------- */

const TONE_CHIP: Record<Toast["tone"], string> = {
  amber: "bg-amber-500/15 text-amber-300 ring-amber-400/25",
  emerald: "bg-emerald-500/15 text-emerald-300 ring-emerald-400/25",
  sky: "bg-sky-500/15 text-sky-300 ring-sky-400/25",
  neutral: "bg-raised text-ink2 ring-line2",
};

/** The toast stack — mounted once by the tenant AppShell. */
export function ToastStack() {
  const router = useRouter();
  const list = useSyncExternalStore(
    subscribeToasts,
    () => toasts,
    () => toasts,
  );
  useEffect(() => {
    armGestureUnlock();
  }, []);
  if (list.length === 0) return null;
  return (
    <div className="pointer-events-none fixed right-4 top-[76px] z-[120] flex w-[min(92vw,340px)] flex-col gap-2">
      {list.map((t) => (
        <button
          key={t.id}
          type="button"
          role="status"
          onClick={() => {
            dismissToast(t.id);
            if (t.href) router.push(t.href);
          }}
          className="toast-in pointer-events-auto flex items-start gap-3 rounded-2xl border border-line bg-panel/95 p-3.5 text-left shadow-2xl backdrop-blur-xl transition hover:border-line2"
        >
          <span
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-base ring-1 ring-inset ${TONE_CHIP[t.tone]}`}
            aria-hidden="true"
          >
            {t.icon}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold leading-snug text-ink">
              {t.title}
            </span>
            {t.body && (
              <span className="mt-0.5 block text-[13px] leading-snug text-muted">
                {t.body}
              </span>
            )}
          </span>
          <span className="shrink-0 text-sm leading-none text-faint" aria-hidden="true">
            ×
          </span>
        </button>
      ))}
    </div>
  );
}

/** Set the shared mute state (+ its localStorage mirror). The
 *  NotificationCenter drives this from the user's SERVER prefs (the
 *  bell's quick-mute writes prefs; this keeps every legacy Phase-3
 *  sound on the page honouring the same switch). */
export function setSoundMuted(muted: boolean): void {
  if (soundState.muted !== muted) {
    setSoundState({ ...soundState, muted });
  }
  try {
    window.localStorage.setItem(SOUND_KEY, muted ? "off" : "on");
  } catch {
    /* ignore */
  }
  if (!muted) unlockAudio();
}

/** Subscribe to the shared sound state (mute + unlock). */
export function useSoundState(): SoundState {
  return useSyncExternalStore(
    subscribeSound,
    () => soundState,
    () => soundState,
  );
}

/* Verification handle — lets staging/production probes assert the
   sound path fired (screenshots cannot prove sound). */
if (typeof window !== "undefined") {
  (window as unknown as { __asantechAlerts?: unknown }).__asantechAlerts = {
    plays,
    playSound,
    playTestSound,
    notify,
    soundState: () => soundState,
  };
}
