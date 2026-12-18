"use client";

// AgentWidget — the Action Agent in the corner of every signed-in
// screen. Mounted ONLY by AppShell's non-bare branch, so it can
// never appear on /login, /pin, /platform or /store (those render
// bare). The panel is the same AgentChat conversation as the
// /assistant page — Q&A, clarifying questions and action proposal
// cards with Confirm / Cancel / PIN all work here identically.
//
// z-30 on purpose (same as the install card): every modal in this
// app is z-40/50, so dialogs always cover the widget. If the AI
// feature is off for the tenant (brief 403s) the widget renders
// nothing at all. Since the AI Avatar (Phase 1) the corner face is
// "Asan" (components/AvatarCompanion.tsx): the character carries the
// same alert dot when Smart Alerts are active, speaks speech
// bubbles for fresh notifications (the bell's own diff — no new
// alert pipeline), and a tap still opens this same panel.
import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { apiGet } from "@/lib/client";
import AgentChat from "./AgentChat";
import AvatarCompanion, { AvatarFigure } from "./AvatarCompanion";
import AvatarStage from "./AvatarStage";
import { avatarGreetingLine } from "@/lib/avatar-lines";
import { useAvatarPrefs } from "@/lib/use-avatar-prefs";

// Phone launcher rule (re-audit v2 Pass 1 residual): below sm the
// fixed companion cluster is hidden (AvatarCompanion renders
// max-sm:hidden) — any fixed corner dock covers full-width phone
// content at some scroll position, and the shell's bottom clearance
// only clears max scroll. The assistant stays one tap away on phones
// via the Asan button in AppShell's sticky header, which dispatches
// this event to open this same panel; the /assistant page is the
// other entry point.
export const OPEN_ASAN_CHAT_EVENT = "asantech:open-asan-chat";

interface BriefLite {
  role: string;
  suggestions: string[];
  model_available: boolean;
  business_type?: string | null;
}

export default function AgentWidget() {
  const pathname = usePathname() ?? "/";
  const [brief, setBrief] = useState<BriefLite | null>(null);
  const [open, setOpen] = useState(false);
  const [alertActive, setAlertActive] = useState(false);
  const [topAlertTitle, setTopAlertTitle] = useState<string | null>(null);
  const seenRef = useRef(false);
  const avatarPrefs = useAvatarPrefs();

  // The full page already IS the agent — no bubble on top of it.
  const onAssistantPage = pathname === "/assistant";
  // Responsive audit D4 (owner-approved): at phone widths the
  // companion would sit on the till's floating bill bar and on the
  // rider's primary "Delivered" button — on those two screens the
  // companion (and this panel, by the same amount) lifts above
  // them below the sm breakpoint. Desktop placement is unchanged.
  const liftPhoneBars = pathname === "/till" || pathname === "/rider";
  // The rider's Delivered button is in-flow, not fixed: at the
  // page's lowest scroll its top edge rests ~115px above the
  // viewport bottom on a full board, so the rider companion lifts
  // higher (8rem) than the till's (4.75rem — the fixed bill bar's
  // exact height).
  const liftPhoneHigh = pathname === "/rider";
  // Panel-space fix (Oct 2026), extended by re-audit v2 Pass 1 to
  // EVERY page: the launcher docks bottom-LEFT (viewport edge,
  // left-4) instead of bottom-right, so it overlaps item cards
  // only and never the right order panel's controls — this is what
  // lets the panel window go back to its pre-MEDIUM height (24px
  // band) without re-introducing the audit v2 #14 overlap (Apply /
  // Pay Now sliding under a bottom-right launcher when scrolled).
  // The open chat panel follows the launcher to the left on every
  // page. Pass 1 proved the bottom-right launcher also covered
  // primary content on /waiter (a table card + NOT PAID pill),
  // /kds (the paper-mode card text) and /till at phone widths (a
  // self-order price + the Reject button) — right-aligned primary
  // actions live on the right on every screen, so the dock side is
  // now uniform instead of till-only.
  const dropTillDesktop = true;

  useEffect(() => {
    if (onAssistantPage) return;
    let cancelled = false;
    apiGet<BriefLite>("/api/ai/brief")
      .then((b) => {
        if (!cancelled) setBrief(b);
      })
      .catch(() => {
        if (!cancelled) setBrief(null);
      });
    return () => {
      cancelled = true;
    };
  }, [onAssistantPage]);

  useEffect(() => {
    const openChat = () => setOpen(true);
    window.addEventListener(OPEN_ASAN_CHAT_EVENT, openChat);
    return () => window.removeEventListener(OPEN_ASAN_CHAT_EVENT, openChat);
  }, []);

  useEffect(() => {
    if (!brief || onAssistantPage) return;
    let cancelled = false;
    const check = () => {
      // (speed Dec 18) A hidden tab needs no alert dot — skip the
      // poll; the visibility listener below catches up on return.
      if (document.hidden) return;
      apiGet<{ alerts?: { title?: unknown }[] }>("/api/ai/alerts")
        .then((r) => {
          if (!cancelled) {
            const list = Array.isArray(r.alerts) ? r.alerts : [];
            setAlertActive(list.length > 0);
            const first = list[0]?.title;
            setTopAlertTitle(
              typeof first === "string" && first.trim() ? first : null,
            );
          }
        })
        .catch(() => undefined);
    };
    check();
    // (speed Dec 18) 60s -> 5min: the retail alerts behind this
    // are a full-catalog aggregate (now also cached 5 min
    // server-side), and a low-stock dot does not need minute
    // freshness. Returning to the tab checks at once.
    const id = setInterval(check, 5 * 60_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") check();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [brief, onAssistantPage]);

  if (onAssistantPage || !brief) return null;
  const showDot = alertActive && !seenRef.current && !open;
  // The avatar greets on Home only, with the top Smart Alert's own
  // title — the companion shows it once per session.
  const greeting =
    pathname === "/" && topAlertTitle
      ? avatarGreetingLine(topAlertTitle)
      : null;

  return (
    <>
      {open && (
        <div
          className={`fixed bottom-[8.25rem] right-4 z-30 flex max-h-[min(640px,calc(100dvh-9.5rem))] w-[min(380px,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-2xl${
            liftPhoneHigh
              ? " max-sm:bottom-[15.25rem] max-sm:max-h-[min(640px,calc(100dvh-16.5rem))]"
              : liftPhoneBars
                ? " max-sm:bottom-[12rem] max-sm:max-h-[min(640px,calc(100dvh-13.25rem))]"
                : ""
          }${dropTillDesktop ? " left-4 right-auto" : ""}`}
        >
          {avatarPrefs.style === "3d" && (
            <div className="shrink-0 border-b border-line">
              <AvatarStage heightClass="h-44" />
            </div>
          )}
          <div className="flex items-center gap-2.5 border-b border-line px-4 py-3">
            {avatarPrefs.style !== "3d" && (
              <span className="flex h-9 w-9 items-center justify-center overflow-hidden rounded-lg bg-emerald-500/12 ring-1 ring-inset ring-white/10">
                <AvatarFigure mood="idle" animate={false} className="h-8 w-8" />
              </span>
            )}
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-ink">Asan — AI Assistant</p>
              <p className="truncate text-xs text-faint">
                Ask a question or ask how to do something — I guide
                you step by step, I never change anything.
              </p>
            </div>
            <a
              href="/assistant"
              className="shrink-0 rounded-lg px-2 py-1 text-xs font-medium text-muted transition hover:bg-raised hover:text-ink"
            >
              Full page
            </a>
            <button
              type="button"
              aria-label="Close assistant"
              onClick={() => setOpen(false)}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-faint transition hover:bg-raised hover:text-ink"
            >
              ✕
            </button>
          </div>
          <div className="min-h-0 overflow-y-auto">
            <AgentChat
              role={brief.role}
              suggestions={brief.suggestions}
              businessType={brief.business_type}
              compact
            />
          </div>
        </div>
      )}
      <AvatarCompanion
        showDot={showDot}
        greeting={greeting}
        chatOpen={open}
        liftPhoneBars={liftPhoneBars}
        liftPhoneHigh={liftPhoneHigh}
        dropTillDesktop={dropTillDesktop}
        onPress={() => {
          seenRef.current = true;
          setOpen((o) => !o);
        }}
      />
    </>
  );
}
