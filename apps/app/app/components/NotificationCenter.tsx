"use client";

// NotificationCenter — the top-bar bell of the notification system
// (034). One component owns: the unread badge, the history panel
// (portaled to body — the house lesson: overlays never live inside
// the shell's transformed wrapper), the quick sound mute, and the
// live-arrival path that turns new ROWS into toasts + sounds.
//
// Arrivals: the tenant socket is a doorbell (notification.created
// plus the pre-existing order/ticket events every producer already
// emits); a 30 s poll of GET /api/notifications (60 s on the
// retail counter) is the safety net,
// exactly like every other live screen. Toasts are raised from ROWS
// this client has never seen (first load is the baseline — history
// never toasts) and only for rows younger than 90 s, so a reconnect
// after an hour away updates the badge without a toast storm. The
// row is always in the bell whatever the user's toast/sound prefs.

import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { usePathname, useRouter } from "next/navigation";
import { IconBell, IconBellOff } from "./icons";
import { isRetailFamilyBusinessType } from "@/lib/business-type";
import {
  OPEN_BELL_EVENT,
  emitFreshNotification,
  notify,
  playSound,
  playTestSound,
  setSoundMuted,
  useSoundState,
  type AlertSound,
} from "./alerts";
import { fetchMyIds, useTenantSocket } from "@/lib/useRealtime";
import {
  NOTIFICATION_KIND_META,
  isNotificationKind,
  mergePrefs,
  prefFor,
  soundForKind,
  type NotificationKind,
  type NotificationPrefs,
  type NotificationSound,
} from "@/lib/notification-kinds";

interface NotificationRow {
  id: string;
  kind: string;
  title: string;
  body: string;
  href: string | null;
  payload: Record<string, unknown>;
  read_at: string | null;
  created_at: string;
}

const SOUND_TO_ALERT: Record<NotificationSound, AlertSound> = {
  chime: "new",
  ding: "ready",
  blip: "blip",
  warn: "warn",
};

const DOORBELL_EVENTS = new Set([
  "notification.created",
  "order.created",
  "order.updated",
  "ticket.created",
  "ticket.ready",
]);

function kindMeta(kind: string) {
  return isNotificationKind(kind)
    ? NOTIFICATION_KIND_META[kind as NotificationKind]
    : { icon: "🔔", tone: "neutral" as const };
}

function timeAgo(iso: string): string {
  const secs = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (secs < 60) return "just now";
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}

export default function NotificationCenter({
  businessType,
}: {
  /** Tenant business type (shell passes it) — the empty-state copy
   *  names only the alerts this suite can produce: a retail shop
   *  has no kitchen tickets (owner Dec 5, 2026). */
  businessType?: string | null;
} = {}) {
  const router = useRouter();
  const pathname = usePathname();
  const [rows, setRows] = useState<NotificationRow[]>([]);
  const [unread, setUnread] = useState(0);
  const [prefs, setPrefs] = useState<NotificationPrefs>({
    muted: false,
    kinds: {},
  });
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [tenantId, setTenantId] = useState<string | null>(null);
  const [panelPos, setPanelPos] = useState<{ top: number; right: number }>({
    top: 64,
    right: 16,
  });
  const bellRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const seenRef = useRef<Set<string> | null>(null);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const sound = useSoundState();

  useEffect(() => {
    setMounted(true);
    void fetchMyIds().then((ids) => setTenantId(ids.tenantId));
  }, []);

  const loadInFlightRef = useRef(false);
  const load = useCallback(async (withToasts: boolean) => {
    // Overlap guard + bounded wait (mouse busy circle, owner
    // Dec 23 — permanent hal): the 30 s poll used to fire a raw
    // fetch with no timeout and no in-flight guard, so on a busy
    // local server polls stacked up and every response set fresh
    // state objects — the bell subtree re-rendered every poll
    // even when nothing had changed. One load at a time, 10 s
    // cap, and state only changes when the data actually did.
    if (loadInFlightRef.current) return;
    loadInFlightRef.current = true;
    try {
      const ctl = new AbortController();
      const cap = setTimeout(() => ctl.abort(), 10_000);
      let res: Response;
      try {
        res = await fetch("/api/notifications?limit=30", { signal: ctl.signal });
      } finally {
        clearTimeout(cap);
      }
      if (!res.ok) return;
      const data = (await res.json()) as {
        notifications: NotificationRow[];
        unread: number;
        prefs: unknown;
      };
      const nextPrefs = mergePrefs(data.prefs);
      setPrefs((cur) => (JSON.stringify(cur) === JSON.stringify(nextPrefs) ? cur : nextPrefs));
      setSoundMuted(nextPrefs.muted);
      setUnread(data.unread);
      setRows((cur) =>
        JSON.stringify(cur) === JSON.stringify(data.notifications) ? cur : data.notifications,
      );

      if (seenRef.current === null) {
        // First load = baseline. History is in the bell; none of it
        // toasts.
        seenRef.current = new Set(data.notifications.map((r) => r.id));
        return;
      }
      const seen = seenRef.current;
      const fresh = data.notifications
        .filter((r) => !seen.has(r.id))
        .sort((a, b) => a.created_at.localeCompare(b.created_at));
      for (const r of data.notifications) seen.add(r.id);
      if (!withToasts) return;
      for (const r of fresh) {
        if (r.read_at) continue;
        const ageMs = Date.now() - new Date(r.created_at).getTime();
        if (ageMs > 90_000) continue; // stale catch-up: badge only
        if (!isNotificationKind(r.kind)) continue;
        const pref = prefFor(nextPrefs, r.kind);
        if (pref.toast) {
          const meta = NOTIFICATION_KIND_META[r.kind];
          // The avatar (and any future arrival surface) rides this
          // same diff — see subscribeFreshNotifications in alerts.tsx.
          emitFreshNotification({
            id: r.id,
            kind: r.kind,
            title: r.title,
            body: r.body,
            href: r.href,
          });
          notify({
            key: `notif:${r.id}`,
            icon: meta.icon,
            title: r.title,
            body: r.body || undefined,
            tone: meta.tone,
            href: r.href ?? undefined,
            sound: null,
            ttlMs: 6_000,
          });
        }
        if (pref.sound) {
          playSound(SOUND_TO_ALERT[soundForKind(r.kind)]);
        }
      }
    } catch {
      /* the bell retries on the next poll — never a visible error */
    } finally {
      loadInFlightRef.current = false;
    }
  }, []);

  // Initial load once; the poll below is the safety net.
  useEffect(() => {
    void load(false);
  }, [load]);

  // (speed Dec 18) Poll: 30 s generally, 60 s on the retail
  // counter (the busiest screen, often several counters at once;
  // the socket doorbell still delivers live, and offline a
  // minute-old bell row is fine). A hidden tab skips its poll —
  // the visibility listener below catches up on return.
  const pollMs = pathname === "/retail/counter" ? 60_000 : 30_000;
  useEffect(() => {
    const t = setInterval(() => {
      if (!document.hidden) void load(true);
    }, pollMs);
    return () => clearInterval(t);
  }, [load, pollMs]);

  // Coming back into view: catch up immediately instead of waiting
  // out the poll (a backgrounded tab's timers are throttled, and a
  // fresh row should toast + ring while it is still fresh).
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") void load(true);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load]);

  // Live doorbell: any relevant tenant event refetches the bell.
  // (speed Dec 18) Debounced to at most one refetch per 5 s: a
  // burst of order events used to fire a bell fetch per event on
  // every open screen. The first event still loads at once
  // (350 ms, so a ping that raced its own commit lands after
  // the row exists); events inside the window coalesce into one
  // trailing refetch, so no row is missed, only batched.
  const doorbellTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const doorbellLastRef = useRef(0);
  useEffect(
    () => () => {
      if (doorbellTimerRef.current) clearTimeout(doorbellTimerRef.current);
    },
    [],
  );
  const onEvent = useCallback(
    (event: string) => {
      if (!DOORBELL_EVENTS.has(event)) return;
      if (doorbellTimerRef.current) return; // trailing refetch queued
      const wait = Math.max(350, 5_000 - (Date.now() - doorbellLastRef.current));
      doorbellTimerRef.current = setTimeout(() => {
        doorbellTimerRef.current = null;
        doorbellLastRef.current = Date.now();
        void load(true);
      }, wait);
    },
    [load],
  );
  useTenantSocket(tenantId, onEvent);

  // Close the panel on outside click / Escape.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (panelRef.current?.contains(t) || bellRef.current?.contains(t)) {
        return;
      }
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open ]);

  async function markRead(id?: string) {
    try {
      const res = await fetch("/api/notifications/read", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(id ? { id } : {}),
      });
      if (res.ok) {
        const data = (await res.json()) as { unread: number };
        setUnread(data.unread);
      }
    } catch {
      /* local state below still reflects the intent */
    }
    setRows((prev) =>
      prev.map((r) =>
        id
          ? r.id === id
            ? { ...r, read_at: r.read_at ?? new Date().toISOString() }
            : r
          : { ...r, read_at: r.read_at ?? new Date().toISOString() },
      ),
    );
    if (!id) setUnread(0);
  }

  async function toggleMute() {
    const next: NotificationPrefs = { ...prefs, muted: !prefs.muted };
    setPrefs(next);
    setSoundMuted(next.muted);
    try {
      const res = await fetch("/api/notifications/prefs", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(next),
      });
      if (!res.ok) throw new Error("prefs save failed");
    } catch {
      setPrefs(prefs);
      setSoundMuted(prefs.muted);
    }
  }

  // Other surfaces (the avatar's speech bubble) can ask the bell to
  // open — the panel + its positioning stay owned by this component.
  useEffect(() => {
    const onAsk = () => {
      if (bellRef.current) {
        const rect = bellRef.current.getBoundingClientRect();
        setPanelPos({
          top: rect.bottom + 8,
          right: Math.max(8, window.innerWidth - rect.right),
        });
      }
      void load(false);
      setOpen(true);
    };
    window.addEventListener(OPEN_BELL_EVENT, onAsk);
    return () => window.removeEventListener(OPEN_BELL_EVENT, onAsk);
  }, [load]);

  function togglePanel() {
    if (!open && bellRef.current) {
      const rect = bellRef.current.getBoundingClientRect();
      setPanelPos({
        top: rect.bottom + 8,
        right: Math.max(8, window.innerWidth - rect.right),
      });
      void load(false);
    }
    setOpen((v) => !v);
  }

  const panel =
    open && mounted
      ? createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label="Notifications"
            className="fixed z-[130] flex max-h-[70vh] w-[min(92vw,380px)] flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-2xl"
            style={{ top: panelPos.top, right: panelPos.right }}
          >
            <div className="flex items-center gap-2 border-b border-line px-4 py-3">
              <p className="text-sm font-semibold text-ink">Notifications</p>
              {unread > 0 && (
                <span className="rounded-full bg-red-500/15 px-2 py-0.5 text-[11px] font-bold text-red-300">
                  {unread} new
                </span>
              )}
              <button
                type="button"
                onClick={() => playTestSound()}
                title="Play the alert sound on this device"
                className="ml-auto text-xs font-medium text-sky-300 transition hover:text-sky-200"
              >
                Test sound
              </button>
              <button
                type="button"
                onClick={() => void markRead()}
                disabled={unread === 0}
                className="text-xs font-medium text-emerald-300 transition hover:text-emerald-200 disabled:cursor-default disabled:text-faint"
              >
                Mark all read
              </button>
            </div>
            <div className="overflow-y-auto">
              {rows.length === 0 ? (
                <p className="px-4 py-8 text-center text-sm text-muted">
                  {isRetailFamilyBusinessType(businessType)
                    ? "No notifications yet — new sales, stock and staff alerts will land here."
                    : "No notifications yet — new orders, kitchen tickets and alerts will land here."}
                </p>
              ) : (
                rows.map((r) => {
                  const meta = kindMeta(r.kind);
                  const isUnread = !r.read_at;
                  return (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => {
                        void markRead(r.id);
                        setOpen(false);
                        if (r.href) router.push(r.href);
                      }}
                      className={`flex w-full items-start gap-3 border-b border-line/50 px-4 py-3 text-left transition hover:bg-raised/60 ${
                        isUnread ? "bg-emerald-500/[0.04]" : ""
                      }`}
                    >
                      <span
                        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-base ring-1 ring-inset ${
                          meta.tone === "amber"
                            ? "bg-amber-500/15 text-amber-300 ring-amber-400/25"
                            : meta.tone === "emerald"
                              ? "bg-emerald-500/15 text-emerald-300 ring-emerald-400/25"
                              : meta.tone === "sky"
                                ? "bg-sky-500/15 text-sky-300 ring-sky-400/25"
                                : "bg-raised text-ink2 ring-line2"
                        }`}
                        aria-hidden="true"
                      >
                        {meta.icon}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-baseline gap-2">
                          <span
                            className={`min-w-0 flex-1 truncate text-sm leading-snug text-ink ${
                              isUnread ? "font-semibold" : "font-medium"
                            }`}
                          >
                            {r.title}
                          </span>
                          <span className="shrink-0 text-[11px] text-faint">
                            {timeAgo(r.created_at)}
                          </span>
                        </span>
                        {r.body && (
                          <span className="mt-0.5 block text-[13px] leading-snug text-muted">
                            {r.body}
                          </span>
                        )}
                      </span>
                      {isUnread && (
                        <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-emerald-400" />
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <span className="flex items-center gap-1.5">
      <button
        type="button"
        onClick={() => void toggleMute()}
        title={
          prefs.muted
            ? "Notification sounds are off — tap to turn on"
            : sound.unlocked
              ? "Notification sounds are on — tap to mute"
              : "Notification sounds are on — audio starts after your first tap anywhere"
        }
        aria-label={prefs.muted ? "Turn notification sounds on" : "Mute notification sounds"}
        aria-pressed={prefs.muted}
        className="flex h-10 w-10 items-center justify-center rounded-full border border-line bg-raised/70 text-muted shadow-sm transition brand-hover-border hover:text-ink max-[1100px]:h-11 max-[1100px]:w-11"
      >
        {prefs.muted ? (
          <IconBellOff className="h-[18px] w-[18px]" />
        ) : (
          <IconBell
            className={`h-[18px] w-[18px] ${sound.unlocked ? "text-emerald-300" : ""}`}
          />
        )}
      </button>
      <button
        ref={bellRef}
        type="button"
        onClick={togglePanel}
        title="Notifications"
        aria-label={
          unread > 0 ? `Notifications — ${unread} unread` : "Notifications"
        }
        aria-expanded={open}
        className="relative flex h-10 w-10 items-center justify-center rounded-full border border-line bg-raised/70 text-muted shadow-sm transition brand-hover-border hover:text-ink max-[1100px]:h-11 max-[1100px]:w-11"
      >
        <IconBell className="h-[18px] w-[18px]" />
        {unread > 0 && (
          <span className="absolute -right-1 -top-1 flex h-6 min-w-6 items-center justify-center rounded-full bg-red-500 px-1 text-sm font-bold text-white ring-2 ring-panel min-[1100px]:h-5 min-[1100px]:min-w-5 min-[1100px]:text-xs">
            {unread > 9 ? "9+" : unread}
          </span>
        )}
      </button>
      {panel}
    </span>
  );
}
